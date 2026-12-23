import { chmodSync, existsSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import type { WebContents } from 'electron';
import type { Kudzu } from './kudzu.ts';
import { Store } from './store.ts';

const FULL = [8, 10, 13], DAMAGED = [11, 26]; // SQLite's numbers: cannot be written, disk trouble, full; malformed, not a database
const code = (e: unknown) => ((e as { errcode?: number })?.errcode ?? 0) & 0xff;
export const isFull = (e: unknown) => FULL.includes(code(e));
export const isDamaged = (e: unknown) => DAMAGED.includes(code(e));
const mark = (file: string) => file + '.mend', aside = (file: string) => file + '.damaged';
const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;

/** Kudzu's file. One that cannot be read is put aside, and what can still be read of it goes into a new one. */
export function openStore(file: string): { store: Store; mended: boolean } {
  if (existsSync(aside(file)) && Date.now() - statSync(aside(file)).mtimeMs > 14 * 864e5) rmSync(aside(file), { force: true });
  let store: Store | null = null;
  if (!existsSync(mark(file))) try {
    store = new Store(file);
    // What the start needs. The rest shows itself when it is used, and is mended at the start after.
    for (const t of ['settings', 'windows', 'tabs', 'sites', 'bookmarks']) if (store.one<Record<string, string>>(`pragma quick_check(${t})`)?.quick_check !== 'ok') throw Object.assign(new Error(`${t} is damaged`), { errcode: 11 });
    return { store, mended: false };
  } catch (e) { if (store?.db.isOpen) store.db.close(); if (!isDamaged(e)) throw e; console.error('the file is damaged:', (e as Error).message); }
  for (const end of ['', '-wal']) { rmSync(aside(file) + end, { force: true }); if (existsSync(file + end)) renameSync(file + end, aside(file) + end); }
  rmSync(file + '-shm', { force: true });
  store = new Store(file);
  chmodSync(file, 0o600);
  const all = salvage(aside(file), store);
  rmSync(mark(file), { force: true });
  if (all) forgetDamaged(file);
  // The settings are read as it opens.
  store.db.close();
  return { store: new Store(file), mended: true };
}
export function forgetDamaged(file: string) { for (const end of ['', '-wal', '-shm']) rmSync(aside(file) + end, { force: true }); }

/** Every row that can still be read. True: nothing was missing. */
function salvage(from: string, store: Store): boolean {
  let old: DatabaseSync, tables: { name: string; sql: string }[], whole = true;
  try {
    old = new DatabaseSync(from);
    tables = old.prepare("select name, sql from sqlite_master where type='table' and name not like 'sqlite\\_%' escape '\\' and name not like 'pages\\_fts%' escape '\\'").all() as typeof tables;
  } catch (e) { console.error('nothing in it can be read:', (e as Error).message); return false; }
  const { db } = store, columns = (d: DatabaseSync, t: string) => (d.prepare(`pragma table_info(${quote(t)})`).all() as { name: string }[]).map(c => c.name);
  db.exec('pragma foreign_keys = off');
  store.tx(() => {
    for (const { name, sql } of tables) try {
      if (!columns(db, name).length) db.exec(sql);
      const both = columns(db, name), had = columns(old, name).filter(c => both.includes(c)), list = had.map(quote).join(', ');
      const put = db.prepare(`insert or replace into ${quote(name)}(${list}) values(${had.map(() => '?').join(', ')})`);
      let last = -Infinity;
      const read = (order: string, until: number) => { for (const r of old.prepare(`select rowid as "the row", ${list} from ${quote(name)} not indexed order by rowid ${order}`).iterate() as Iterable<Record<string, SQLInputValue>>) {
        const at = Number(r['the row']);
        if (at <= until) return;
        put.run(...had.map(c => r[c])); if (order === 'asc') last = at;
      } };
      try { read('asc', -Infinity); } catch { whole = false; try { read('desc', last); } catch { /* the gap is reached from the other side too */ } }
    } catch (e) { whole = false; console.error(`${name} could not be read:`, (e as Error).message); }
    db.exec(`delete from nodes where trail not in (select id from trails); update nodes set parent = null where parent not in (select id from nodes);
      update bookmarks set parent = 2 where id > 2 and parent not in (select id from bookmarks)`);
  });
  db.exec('pragma foreign_keys = on');
  old.close();
  return whole;
}

/** Tell of trouble with the file, once, and remember to mend it. */
export function watchStore(k: Kudzu) {
  const file = k.store.db.location()!, told = new Set<string>();
  k.store.trouble = e => {
    const what = isDamaged(e) ? 'damaged' : 'full';
    if (told.has(what)) return;
    told.add(what);
    console.error('the file:', (e as Error).message);
    if (what === 'damaged') try { writeFileSync(mark(file), ''); } catch { /* found again at the next start */ }
    setTimeout(() => void k.front?.askFor(what === 'damaged'
      ? { title: "Kudzu's own file is damaged", text: 'Your history, bookmarks and passwords are in it. At its next start Kudzu puts what can still be read into a new one. Quit and start again soon.', ok: 'OK', fields: [] }
      : { title: 'Kudzu cannot write to the disk', text: 'It is full, or cannot be written to. You can go on browsing, but until there is room, history and open tabs are not written down.', ok: 'OK', fields: [] }), 1500); // what set it off may still be opening a tab, which closes what is over the page
  };
}
export const tellMended = (k: Kudzu) => k.front?.askFor({ title: "Kudzu's own file was damaged", text: existsSync(aside(k.store.db.location()!)) ? 'What could still be read is in a new one, but some of your history, bookmarks or passwords may be missing. The old file is kept beside it for two weeks, as kudzu.db.damaged.' : 'Everything in it could still be read, and is in a new one.', ok: 'OK', fields: [] });

/** The interface is a page as well, and can go down like one. It comes back by itself. */
export function keepUp(wc: WebContents) {
  let last = 0;
  wc.on('render-process-gone', (_e, why) => {
    if (why.reason === 'clean-exit') return;
    const soon = Date.now() - last < 10_000;
    last = Date.now();
    console.error('the interface went down:', why.reason);
    setTimeout(() => { if (!wc.isDestroyed()) wc.reload(); }, soon ? 3000 : 0);
  });
}
