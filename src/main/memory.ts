import { ipcMain, type WebContents } from 'electron';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { PageRow, Store } from './store.ts';
import type { Tab } from './tab.ts';
import { isWeb } from '../shared/site.ts';
import { passageDiff } from '../shared/diff.ts';

/** The page as one file. Not through `savePage`, which first cuts off whatever the page is still fetching: an answer being written, the next part of a video. */
async function snapshot(wc: WebContents): Promise<string> {
  const mine = !wc.debugger.isAttached();
  if (mine) wc.debugger.attach();
  try { return (await wc.debugger.sendCommand('Page.captureSnapshot', { format: 'mhtml' })).data; } finally { if (mine && !wc.isDestroyed() && wc.debugger.isAttached()) wc.debugger.detach(); }
}

const bare = (url: string) => url.replace(/#.*$/, '');

/** Pages you have read: their text for search, and a copy that opens without the network. */
export class Memory {
  store: Store; dir: string; folderUrl: string;
  constructor(store: Store, userData: string) { this.store = store; this.dir = join(userData, 'archive'); this.folderUrl = pathToFileURL(this.dir + '/').href; }
  file(id: number) { return join(this.dir, `${id}.mhtml`); }
  page(id: number) { return this.store.one<PageRow>('select * from pages where id=?', id); }
  last(url: string) { return this.store.lastPage(bare(url)); }
  hasCopy(id: number) { return existsSync(this.file(id)); }
  async remove(id: number) { await rm(this.file(id), { force: true }); this.store.run('delete from pages where id=?', id); }

  async #extract(tab: Tab): Promise<{ url: string; text: string; hash: string } | null> {
    const wc = tab.wc, url = tab.url;
    if (!wc || tab.win.private || tab.copy || !isWeb(url) || !this.store.remembers(tab.site)) return null;
    const reply = 'extracted-' + randomUUID();
    const got = await new Promise<{ text: string; hasPassword: boolean } | null>(done => {
      const give = setTimeout(() => { ipcMain.removeAllListeners(reply); done(null); }, 5000);
      ipcMain.once(reply, (e, r) => { clearTimeout(give); done(e.sender === wc ? r : null); });
      wc.send('extract', reply);
    });
    // A page asking for a password is not something to keep a copy of. And it may have moved on while we asked.
    if (!got || got.hasPassword || got.text.length < 80 || tab.wc !== wc || tab.url !== url) return null;
    return { url: bare(url), text: got.text, hash: createHash('sha256').update(got.text).digest('hex') };
  }
  async compare(tab: Tab) {
    const old = this.last(tab.url);
    if (!old || Date.now() - old.seen_at < (process.env.KUDZU_TEST ? 0 : 10 * 60_000)) return;
    const now = await this.#extract(tab);
    if (!now || now.hash === old.hash) return;
    const diff = passageDiff(old.text, now.text);
    if (diff.added.length || diff.removed.length) { tab.changes = { since: old.seen_at, added: diff.added.slice(0, 60), removed: diff.removed.slice(0, 60) }; tab.win.push(); }
  }
  async remember(tab: Tab) {
    const got = await this.#extract(tab), wc = tab.wc;
    if (!got || !wc) return null;
    const last = this.store.lastPage(got.url), now = Date.now();
    if (last?.hash === got.hash) { this.store.run('update pages set seen_at=? where id=?', now, last.id); tab.win.push(); return last.id; }
    const id = this.store.run('insert into pages(url, site, title, at, seen_at, hash, text) values(?,?,?,?,?,?,?)', got.url, tab.site, tab.title || got.url, now, now, got.hash, got.text);
    tab.win.push();
    try {
      await mkdir(this.dir, { recursive: true });
      const copy = await snapshot(wc);
      if (copy.length <= 40e6) await writeFile(this.file(id), copy);
    } catch { /* the text is kept even when the copy fails */ }
    return id;
  }
}
