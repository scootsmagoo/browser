import { app, dialog, shell, type BaseWindow, type DownloadItem, type Session } from 'electron';
import { existsSync, mkdirSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';
import type { Store } from './store.ts';
import type { DownloadInfo } from '../shared/types.ts';

type Row = Omit<DownloadInfo, 'name' | 'exists' | 'speed'>;

export class Downloads {
  store: Store;
  changed: () => void;
  windowFor: (wcId: number | undefined) => BaseWindow | null;
  #live = new Map<number, { item: DownloadItem; row: Row; secret: boolean }>();
  #secret: Row[] = []; // from private windows: never written down
  #askNext = new Set<string>(); #nextSecret = -1;
  /** A page load, or a page's doing, turned out to be a download. */
  started: (wcId: number) => void = () => {};

  constructor(store: Store, windowFor: Downloads['windowFor'], changed: () => void) {
    this.store = store; this.windowFor = windowFor; this.changed = changed;
    store.run("update downloads set state='failed' where state in ('going', 'paused')"); // cut off by the last quit
  }
  folder() { return this.store.settings.downloads || app.getPath('downloads'); }
  /** The next download of this address asks where to go, whatever the setting ("Save link as"). */
  askFor(url: string) { this.#askNext.add(url); }
  /** Where in the folder the next download of an address goes: what an extension called it. */
  nameNext = new Map<string, string>();

  watch(session: Session, secret: boolean) {
    session.on('will-download', (_e, item, wc) => {
      if (wc && !wc.isDestroyed()) this.started(wc.id);
      const first = item.getURLChain()[0] ?? item.getURL(), own = secret ? '' : this.nameNext.get(first) ?? ''; if (own) this.nameNext.delete(first);
      const folder = join(this.folder(), dirname(own)), url = item.getURL(), name = basename(own || item.getFilename()) || 'download';
      try { mkdirSync(folder, { recursive: true }); } catch { /* then saving fails and says so */ }
      let path = join(folder, name);
      for (let i = 1; existsSync(path) || [...this.#live.values()].some(l => l.row.path === path); i++) path = join(folder, `${basename(name, extname(name))} (${i})${extname(name)}`);
      const row: Row = { id: 0, url: url.slice(0, 2000), path, got: 0, size: item.getTotalBytes(), state: 'going', at: Date.now() };
      if (this.#askNext.delete(url) || this.store.settings.askDownloads) {
        const chosen = dialog.showSaveDialogSync(this.windowFor(wc?.id) ?? undefined!, { defaultPath: path });
        if (!chosen) { item.cancel(); return; }
        row.path = chosen;
      }
      item.setSavePath(row.path);
      if (secret) { row.id = this.#nextSecret--; this.#secret.push(row); }
      else row.id = this.store.run('insert into downloads(url, path, got, size, state, at) values(?,?,?,?,?,?)', row.url, row.path, 0, row.size, row.state, row.at);
      this.#live.set(row.id, { item, row, secret });
      const save = () => {
        row.got = item.getReceivedBytes(); row.size = item.getTotalBytes();
        if (!secret) this.store.run('update downloads set got=?, size=?, state=? where id=?', row.got, row.size, row.state, row.id);
        this.changed();
      };
      item.on('updated', (_e, state) => { row.state = state === 'interrupted' ? 'failed' : item.isPaused() ? 'paused' : 'going'; save(); });
      item.once('done', (_e, state) => { row.state = state === 'completed' ? 'done' : state === 'cancelled' ? 'cancelled' : 'failed'; save(); this.#live.delete(row.id); this.changed(); });
      this.changed();
    });
  }
  #info(r: Row): DownloadInfo {
    return { ...r, name: basename(r.path), exists: r.state !== 'done' || existsSync(r.path), speed: this.#live.get(r.id)?.item.getCurrentBytesPerSecond() ?? 0 };
  }
  list(secret: boolean, limit = 200) {
    return [...(secret ? this.#secret : []), ...this.store.all<Row>('select * from downloads order by at desc limit ?', limit)].map(r => this.#info(this.#live.get(r.id)?.row ?? r));
  }
  /** What the toolbar shows: running ones, and those that ended in the last minute. */
  recent(secret: boolean) {
    return this.list(secret, 12).filter(d => d.state === 'going' || d.state === 'paused' || Date.now() - d.at < 6e4).slice(0, 6);
  }
  running() { return this.#live.size; }
  async act(id: number, what: string): Promise<string | void> {
    const live = this.#live.get(id), row = live?.row ?? this.#secret.find(r => r.id === id) ?? this.store.one<Row>('select * from downloads where id=?', id);
    if (!row) return;
    if (what === 'pause') live?.item.pause();
    if (what === 'resume') live?.item.resume();
    if (what === 'cancel') live?.item.cancel();
    if (what === 'open' && row.state === 'done') await shell.openPath(row.path);
    if (what === 'show') shell.showItemInFolder(row.path);
    if (what === 'remove') { live?.item.cancel(); this.store.run('delete from downloads where id=?', id); this.#secret = this.#secret.filter(r => r.id !== id); }
    if (what === 'retry') return row.url;
    if (live && (what === 'pause' || what === 'resume')) row.state = live.item.isPaused() ? 'paused' : 'going';
    this.changed();
  }
  clear() { this.store.run("delete from downloads where state not in ('going', 'paused')"); this.changed(); }
  forgetSecret() { this.#secret = []; }
}
