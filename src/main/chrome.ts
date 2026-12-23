import { app, dialog, ipcMain } from 'electron';
import type { Kudzu } from './kudzu.ts';
import { hostName, isWeb, takesHints } from '../shared/site.ts';

const MAJOR = process.versions.chrome.split('.')[0];
/** Chrome has long told sites its first number only. The full one marks a browser that is something else. */
export const userAgent = () => app.userAgentFallback.replace(/ (Electron|Kudzu|kudzu)\/\S+/g, '').replace(/Chrome\/[\d.]+/, `Chrome/${MAJOR}.0.0.0`);
/** The system's languages as Chrome asks for them: each once, a region's own language after it. */
export function languages() {
  const out: string[] = [];
  const list = app.getPreferredSystemLanguages().filter(l => /^[a-z]{2,3}(-[a-z0-9]+)*$/i.test(l));
  list.forEach((l, i) => { const base = l.split('-')[0]; if (!out.includes(l)) out.push(l); if (list[i + 1]?.split('-')[0] !== base && !out.includes(base)) out.push(base); });
  return out.join(',') || 'en-US,en';
}
/** Linux names a language several ways ("en_US.UTF-8", "en_US", "en"), and Electron tells pages all of them. */
export function settleLanguage() {
  const { env } = process, all = (env.LANGUAGE || env.LC_ALL || env.LC_MESSAGES || env.LANG || '').split(':').map(l => l.replace(/[.@].*/, '')).filter(l => /^[a-z]{2,3}(_[A-Z]{2})?$/.test(l));
  const once = [...new Set(all)].filter(l => l.includes('_') || !all.some(o => o.startsWith(l + '_')));
  if (process.platform === 'linux' && once.length) env.LANGUAGE = once.join(':');
}
/** The browser's name as Chromium writes it in its hints, the made-up name in it included: the same as its pages' own requests carry. */
export function brands(major = +MAJOR) {
  const odd = ' (:-./);=?_', made = `"Not${odd[major % 11]}A${odd[(major + 1) % 11]}Brand";v="${['8', '99', '24'][major % 3]}"`, real = `"Chromium";v="${major}"`;
  return (major % 2 ? [real, made] : [made, real]).join(', ');
}
export const HINTS = { 'sec-ch-ua': brands(), 'sec-ch-ua-mobile': '?0', 'sec-ch-ua-platform': process.platform === 'win32' ? '"Windows"' : process.platform === 'darwin' ? '"macOS"' : '"Linux"' };
/** Electron leaves these out when a page is gone to, though its pages' requests have them. Sites that check for robots notice. */
export const navigationHints = (url: string) => takesHints(url) ? HINTS : {};

/** What was decided about a permission, for pages: Electron itself knows only yes and no, and a page that hears no does not ask. */
export function answerPages(k: Kudzu) {
  ipcMain.on('decided', (e, what: unknown) => {
    const tab = k.byContents.get(e.sender.id), origin = e.senderFrame?.origin;
    const yes = tab && !tab.copy && origin && isWeb(origin) && typeof what === 'string' ? k.sites.allowed(origin, what, tab.win.private) : false;
    e.returnValue = yes === undefined ? 'prompt' : yes ? 'granted' : 'denied';
  });
  ipcMain.handle('let-change', e => { const tab = k.byContents.get(e.sender.id), origin = e.senderFrame?.origin; return !!tab && !tab.copy && !!origin && isWeb(origin) && k.sites.letChange(tab, origin); });
  // Left to itself Electron hands over the first certificate there is, and with it your name.
  app.on('select-client-certificate', (e, wc, url, list, done) => {
    e.preventDefault();
    const tab = k.byContents.get(wc?.id ?? -1), names = list.slice(0, 8), answer = done as (cert?: Electron.Certificate) => void;
    if (!tab || tab.copy) return answer();
    void dialog.showMessageBox(tab.win.base, { message: `Show ${hostName(url)} who you are?`, detail: 'It asks for a certificate from this computer. It has your name in it, or a name you were given.', buttons: ['No', ...names.map(c => `${c.subjectName} (from ${c.issuerName})`)], defaultId: 0, cancelId: 0 })
      .then(({ response }) => answer(names[response - 1]), () => answer());
  });
}
