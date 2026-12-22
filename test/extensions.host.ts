// The smallest browser that extensions can live in: windows of tabs and one kept session. For the tests of src/main/extensions.ts only.
import { app, BaseWindow, session, WebContentsView, type WebContents } from 'electron';
import { join } from 'node:path';
import { Extensions, popupView, type ExtensionHost } from '../src/main/extensions.ts';

app.userAgentFallback = app.userAgentFallback.replace(/ (Electron|kudzu\S*)\/\S+/gi, '');
app.enableSandbox(); // even under --no-sandbox, where workers would get no preload
void app.whenReady().then(async () => {
  const ses = session.fromPartition('persist:main'), dir = join(app.getPath('userData'), 'extensions');
  type Tab = { contents: WebContents; view: WebContentsView; window: BaseWindow; active: boolean; pinned: boolean; opener?: WebContents };
  const tabs: Tab[] = [], popups: { id: string; view: WebContentsView; window: BaseWindow }[] = [], asked: { message: string; detail: string }[] = [];
  const kit = { tabs, popups, asked, yes: true, changes: 0, log: [] as string[] };
  const window = () => new BaseWindow({ width: 1000, height: 700 });
  const select = (wc: WebContents) => { const t = tabs.find(t => t.contents === wc)!; for (const o of tabs) if (o.window === t.window) { o.active = o === t; o.view.setVisible(o === t); } t.window.contentView.addChildView(t.view); ext.tabSelected(wc); };
  const host: ExtensionHost = {
    tabs: () => tabs,
    windowOf: wc => tabs.find(t => t.contents === wc)?.window ?? popups.find(p => p.view.webContents === wc)?.window ?? null,
    async openTab({ url, active = true, window: w = tabs[0]!.window, index, pinned = false, opener }) {
      const view = new WebContentsView({ webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegrationInSubFrames: !process.env.KIT_MAIN_FRAMES_ONLY } });
      const wc = view.webContents, t = { contents: wc, view, window: w, active: false, pinned, opener };
      if (index === undefined) tabs.push(t); else tabs.splice(index, 0, t);
      w.contentView.addChildView(view); view.setBounds({ x: 0, y: 0, width: 1000, height: 700 });
      wc.once('destroyed', () => { tabs.splice(tabs.indexOf(t), 1); });
      wc.on('console-message', d => kit.log.push(`${wc.getURL().slice(0, 60)}: ${d.message}`));
      wc.setWindowOpenHandler(({ url }) => { void host.openTab({ url, opener: wc }); return { action: 'deny' }; });
      ext.tabAdded(wc);
      if (active || !tabs.some(o => o.window === w && o.active)) select(wc);
      if (url) void wc.loadURL(url).catch(() => {});
      return wc;
    },
    selectTab: select,
    closeTab: wc => { const t = tabs.find(t => t.contents === wc)!; t.window.contentView.removeChildView(t.view); wc.close(); const next = tabs.find(o => o !== t && o.window === t.window); if (t.active && next) select(next.contents); },
    moveTab: (wc, { index, window: w }) => { const t = tabs.splice(tabs.findIndex(t => t.contents === wc), 1)[0]!; if (w) t.window = w; tabs.splice(index < 0 ? tabs.length : index, 0, t); ext.tabsMoved(); },
    pinTab: (wc, on) => { tabs.find(t => t.contents === wc)!.pinned = on; ext.tabsMoved(); },
    async openWindow({ url }) { const w = window(); await host.openTab({ url, window: w }); return w; },
    closeWindow: w => { for (const t of tabs.filter(t => t.window === w)) t.contents.close(); w.close(); },
    showPopup({ id, url, window: w }) {
      for (const p of popups.splice(0)) p.view.webContents.close();
      const p = { id, window: w, view: popupView({ session: ses, url, host, onSize: s => p.view.setBounds({ x: 500, y: 40, ...s }), onClose: () => { w.contentView.removeChildView(p.view); if (popups.includes(p)) popups.splice(popups.indexOf(p), 1); } }) };
      p.view.webContents.on('console-message', d => kit.log.push(`popup: ${d.message}`));
      popups.push(p); w.contentView.addChildView(p.view); p.view.setBounds({ x: 500, y: 40, width: 25, height: 25 }); p.view.webContents.focus();
    },
    confirm: async o => { asked.push(o); return kit.yes; },
    changed: () => { kit.changes++; },
    searchUrl: text => 'http://search.localhost/?q=' + encodeURIComponent(text),
  };
  const ext = new Extensions({ session: ses, dir, host, preload: join(import.meta.dirname, 'preload') });
  ses.serviceWorkers.on('console-message', (_e, m) => kit.log.push(`worker ${m.sourceUrl.slice(19, 51)}: ${m.message}`));
  const w = window();
  await host.openTab({ window: w, url: 'about:blank' });
  await ext.load();
  app.on('window-all-closed', () => {});
  Object.assign(globalThis, { ext, host, kit, ses, BaseWindow });
});
