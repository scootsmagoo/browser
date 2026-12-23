import { app, session, type Session, type WebPreferences } from 'electron';
import { basename, isAbsolute } from 'node:path';
import { statSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { Kudzu } from './kudzu.ts';

/** A file given to Kudzu by another program or on the command line, as an address. Pages have no way here. */
export function fileUrl(arg: string): string | null {
  try { const path = /^file:\/\//i.test(arg) ? fileURLToPath(arg) : isAbsolute(arg) ? arg : null; return path && statSync(path).isFile() ? pathToFileURL(path).href : null; } catch { return null; }
}
export function openFile(k: Kudzu, url: string) { k.normal.add({ saved: { entries: [{ url, title: basename(fileURLToPath(url)) }], index: 0 } }); }

let files: Session | null = null;
const folder = (url: string) => new URL('.', url).href;
/** Files have a session of their own: no cookies, no extensions, no permissions. A page among them may show and run what lies beside it or below, but not fetch it, so that one that was sent to you cannot go through your home folder. */
export function filePrefs(k: Kudzu): WebPreferences {
  if (!files) {
    files = session.fromPartition('files');
    files.setUserAgent(app.userAgentFallback);
    files.setPermissionRequestHandler((_wc, what, done) => done(what === 'fullscreen'));
    files.setPermissionCheckHandler((_wc, what) => what === 'fullscreen');
    const going = new Map<number, string>(); // what a page of the new address loads can come before word that the address is there
    files.webRequest.onBeforeRequest((d, done) => {
      const id = d.webContentsId ?? -1;
      if (d.resourceType === 'mainFrame') { going.set(id, d.url); return done({}); }
      if (!d.url.startsWith('file:')) return done({});
      const pages = [k.byContents.get(id)?.wc?.mainFrame.url, going.get(id)];
      done({ cancel: !['image', 'stylesheet', 'script', 'font', 'media'].includes(d.resourceType) || !pages.some(p => p?.startsWith('file:') && d.url.startsWith(folder(p))) });
    });
  }
  return { session: files, sandbox: true, contextIsolation: true, nodeIntegration: false, plugins: true, spellcheck: k.store.settings.spellcheck, autoplayPolicy: 'document-user-activation-required', safeDialogs: true };
}
