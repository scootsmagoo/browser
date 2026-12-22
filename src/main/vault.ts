import { safeStorage } from 'electron';
import type { Store, LoginRow } from './store.ts';
import type { LoginInfo } from '../shared/types.ts';

/** Saved logins, each password encrypted with a key held by the system keyring. */
export class Vault {
  store: Store;
  allowPlain: boolean;
  constructor(store: Store, allowPlain: boolean) { this.store = store; this.allowPlain = allowPlain;
    if (allowPlain) safeStorage.setUsePlainTextEncryption(true); // the tests have no keyring
  }

  /** Why passwords cannot be saved here, or null when they can. */
  locked(): string | null {
    if (!safeStorage.isEncryptionAvailable()) return 'The system keyring is not available, so passwords cannot be stored safely.';
    if (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text' && !this.allowPlain)
      return 'No system keyring was found. Kudzu will not store passwords without one.';
    return null;
  }
  list(): LoginInfo[] {
    return this.store.all<LoginInfo>('select id, origin, username, used_at as used from logins order by origin, username');
  }
  forOrigin(origin: string) {
    return this.store.all<{ id: number; username: string }>('select id, username from logins where origin=? order by used_at desc', origin);
  }
  get(id: number) {
    const row = this.store.one<LoginRow>('select * from logins where id=?', id);
    return row && { id: row.id, origin: row.origin, username: row.username, password: safeStorage.decryptString(Buffer.from(row.secret)) };
  }
  match(origin: string, username: string) {
    const row = this.store.one<LoginRow>('select * from logins where origin=? and username=?', origin, username);
    return row && this.get(row.id);
  }
  save(origin: string, username: string, password: string) {
    const why = this.locked();
    if (why) throw new Error(why);
    this.store.run(`insert into logins(origin, username, secret, created_at) values(?,?,?,?)
      on conflict(origin, username) do update set secret = excluded.secret`, origin, username, safeStorage.encryptString(password), Date.now());
  }
  used(id: number) { this.store.run('update logins set used_at=? where id=?', Date.now(), id); }
  remove(id: number) { this.store.run('delete from logins where id=?', id); }

  /** The CSV that Chrome, Brave and Edge export: name,url,username,password,note. */
  importCsv(text: string): string[] {
    const rows = parseCsv(text);
    const head = rows.shift()?.map(h => h.trim().toLowerCase()) ?? [];
    const [u, n, p] = ['url', 'username', 'password'].map(k => head.indexOf(k));
    if (u < 0 || n < 0 || p < 0) throw new Error('That file has no url, username and password columns.');
    const origins: string[] = [];
    this.store.db.exec('begin');
    try {
      for (const r of rows) {
        if (!r[p] || !/^https?:/.test(r[u] ?? '') || !URL.canParse(r[u])) continue; // android:// entries and blanks
        const origin = new URL(r[u]).origin;
        this.save(origin, r[n] ?? '', r[p]);
        origins.push(origin);
      }
      this.store.db.exec('commit');
    } catch (e) { this.store.db.exec('rollback'); throw e; }
    return origins;
  }
}

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = '', quoted = false;
  const src = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (src[i + 1] === '"') { cell += '"'; i++; }
      else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some(Boolean)) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell);
  if (row.some(Boolean)) rows.push(row);
  return rows;
}
