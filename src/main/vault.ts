import { safeStorage } from 'electron';
import { createCipheriv, createDecipheriv, randomBytes, scrypt } from 'node:crypto';
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import type { Store, LoginRow } from './store.ts';
import { parseCsv, readLogins, type CsvLogin } from '../shared/csv.ts';
import { siteOf } from '../shared/site.ts';
import type { Address, Card, CardInfo, LoginInfo, PasskeyInfo } from '../shared/types.ts';

export interface Login { id: number; origin: string; username: string; password: string; note: string }
export interface Passkey { credential: string; rp: string; user: string; display: string; handle: string; key: string; count: number }
type Secret = { id: number; secret: Uint8Array };
interface Lock { salt: string; key: string }

const INNER = '\x01'; // a secret that is also under the passphrase starts with this
const derive = (word: string, salt: Buffer) => new Promise<Buffer>((done, fail) => scrypt(word.normalize('NFC'), salt, 32, { N: 2 ** 17, r: 8, p: 1, maxmem: 2 ** 28 }, (e, k) => e ? fail(e) : done(k)));
function shut(key: Buffer, text: string) {
  const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', key, iv), body = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64');
}
function open(key: Buffer, text: string) {
  const b = Buffer.from(text, 'base64'), d = createDecipheriv('aes-256-gcm', key, b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
}

/**
 * Saved logins, passkeys, cards and addresses. Every password, note, passkey and card number is encrypted with a key held by the system
 * keyring, and, once there is a passphrase, with a key that only the passphrase opens. Addresses are not: they are as private as the history.
 */
export class Vault {
  store: Store;
  allowPlain: boolean;
  /** Settled once the keyring has answered, which may take as long as its owner takes to unlock it. */
  ready: Promise<void>;
  #why: string | null = null;
  #lock: Lock | null; #key: Buffer | null = null; #shutting: NodeJS.Timeout | null = null; #wrong = 0;
  /** Told when the passphrase starts or stops being needed. */
  changed = () => {};

  constructor(store: Store, allowPlain: boolean) {
    this.store = store; this.allowPlain = allowPlain;
    if (allowPlain) safeStorage.setUsePlainTextEncryption(true); // the tests have no keyring
    const has = (table: string, column: string) => !!store.one(`select 1 from pragma_table_info('${table}') where name=?`, column);
    store.tx(() => {
      if (!has('logins', 'note')) store.db.exec('alter table logins add column note blob');
      if (!has('logins', 'changed_at')) store.db.exec('alter table logins add column changed_at int; update logins set changed_at = created_at');
      store.db.exec(`create table if not exists never(origin text primary key, at int not null);
        create table if not exists passkeys(id integer primary key, credential text not null unique, rp text not null, user text not null, display text not null, handle text not null,
          secret blob not null, count int not null, created_at int not null, used_at int);
        create table if not exists cards(id integer primary key, label text not null, name text not null, month int not null, year int not null, secret blob not null, created_at int not null, used_at int);
        create table if not exists addresses(id integer primary key, data text not null, created_at int not null, used_at int)`);
    });
    const row = store.one<{ value: string }>("select value from settings where key='vaultLock'");
    this.#lock = row ? JSON.parse(row.value) : null;
    this.ready = safeStorage.isAsyncEncryptionAvailable().then(yes => {
      this.#why = !yes ? 'The system keyring is not available, so passwords cannot be stored safely.'
        : process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text' && !allowPlain ? 'No system keyring was found. Kudzu will not store passwords without one.' : null;
    }, e => { this.#why = `The system keyring did not answer: ${e.message}`; }).then(() => { if (this.#why) this.changed(); });
  }

  /** Why passwords cannot be saved here, or null when they can. */
  locked(): string | null { return this.#why; }

  // Secrets -------------------------------------------------------------------------------------------------------------
  async #seal(text: string, key = this.#lock ? this.#key : null): Promise<Buffer> {
    await this.ready;
    if (this.#why) throw new Error(this.#why);
    if (this.#lock && !key) throw new Error('The passwords are locked.');
    return safeStorage.encryptStringAsync(key ? INNER + shut(key, text) : text);
  }
  async #unseal(secret: Uint8Array, key = this.#key): Promise<string> {
    await this.ready;
    const { result } = await safeStorage.decryptStringAsync(Buffer.from(secret));
    if (!result.startsWith(INNER)) return result;
    if (!key) throw new Error('The passwords are locked.');
    return open(key, result.slice(1));
  }

  // The passphrase --------------------------------------------------------------------------------------------------------
  get hasPassphrase() { return !!this.#lock; }
  /** Whether the passphrase has to be given before anything can be read. */
  get shut() { return !!this.#lock && !this.#key; }
  async unlock(word: string): Promise<boolean> {
    if (!this.#lock) return true;
    const lock = this.#lock;
    if (this.#wrong > 2) await new Promise(r => setTimeout(r, Math.min(8000, 500 * 2 ** (this.#wrong - 3))));
    try {
      const key = await derive(word, Buffer.from(lock.salt, 'base64'));
      const { result } = await safeStorage.decryptStringAsync(Buffer.from(lock.key, 'base64'));
      this.#key = Buffer.from(open(key, result), 'base64'); this.#wrong = 0;
    } catch { this.#wrong++; return false; }
    this.touch(); this.changed();
    return true;
  }
  /** It was used: the time until it locks itself starts again. */
  touch() {
    if (this.#shutting) clearTimeout(this.#shutting);
    this.#shutting = this.#key ? setTimeout(() => this.relock(), this.store.settings.vaultMinutes * 60_000) : null;
  }
  relock() {
    if (this.#changing) { this.#changing = 'lock'; return; } // once it is done
    if (!this.#key) return;
    if (this.#shutting) clearTimeout(this.#shutting);
    this.#shutting = null; this.#key.fill(0); this.#key = null;
    this.changed();
  }
  /** Writers one after another: what one has sealed with a key is written before another changes the key. */
  #alone<T>(fn: () => Promise<T>): Promise<T> { const now = this.#last.then(fn); this.#last = now.catch(() => {}); return now; }
  #last: Promise<unknown> = Promise.resolve(); #changing: '' | 'yes' | 'lock' = '';
  /** Set, change (the vault is open) or take away the passphrase. */
  passphrase(word: string | null) {
    return this.#alone(async () => {
      this.#changing = 'yes';
      try { await this.#rekey(word); } finally { const lock = this.#changing as string === 'lock'; this.#changing = ''; if (lock) this.relock(); }
    });
  }
  async #rekey(word: string | null) {
    if (this.shut) throw new Error('The passwords are locked.');
    const old = this.#key, had = !!this.#lock, key = had && word ? old! : randomBytes(32);
    let lock: Lock | null = null;
    if (word) { const salt = randomBytes(16); lock = { salt: salt.toString('base64'), key: (await safeStorage.encryptStringAsync(shut(await derive(word, salt), key.toString('base64')))).toString('base64') }; }
    const redone: [string, Buffer, number, Uint8Array][] = [];
    if (had !== !!word) for (const [table, column] of [['logins', 'secret'], ['logins', 'note'], ['passkeys', 'secret'], ['cards', 'secret']]) for (const r of this.store.all<Secret>(`select id, ${column} secret from ${table} where ${column} is not null`)) {
      const text = await this.#unseal(r.secret).catch(() => null); // one that cannot be read stays as it is
      if (text === null && had) throw new Error('Not everything could be read just now, so the passphrase stays.'); // without the key it never could be again
      if (text !== null) redone.push([`update ${table} set ${column}=? where id=? and ${column}=?`, await safeStorage.encryptStringAsync(word ? INNER + shut(key, text) : text), r.id, r.secret]);
    }
    this.store.tx(() => {
      for (const [sql, ...values] of redone) this.store.run(sql, ...values);
      if (lock) this.store.run("insert or replace into settings values('vaultLock', ?)", JSON.stringify(lock)); else this.store.run("delete from settings where key='vaultLock'");
    });
    this.#lock = lock; this.#key = word ? key : null;
    if (word && !had) this.#dropCopies();
    this.touch(); this.changed();
  }
  /** What was written before there was a passphrase opens without it: it goes from the log, and from the copy an upgrade left. */
  #dropCopies() {
    this.store.db.exec('pragma wal_checkpoint(truncate)');
    const file = this.store.db.location() + '.before-upgrade';
    if (existsSync(file)) try { const db = new DatabaseSync(file); db.exec('pragma secure_delete = on; delete from logins; vacuum'); db.close(); } catch (e) { console.error('the copy from before the upgrade still holds logins:', (e as Error).message); }
  }

  // Logins --------------------------------------------------------------------------------------------------------------
  list(): LoginInfo[] {
    return this.store.all<LoginInfo>('select id, origin, username, used_at as used, coalesce(changed_at, created_at) as changed, note is not null as noted from logins order by origin, username');
  }
  forOrigin(origin: string) {
    return this.store.all<{ id: number; username: string }>('select id, username from logins where origin=? order by used_at desc', origin);
  }
  /** Those saved for other hosts of the same site. One saved over https is not for a page without it. */
  forSite(origin: string) {
    const site = siteOf(origin);
    return site ? this.list().filter(l => l.origin !== origin && siteOf(l.origin) === site && (origin.startsWith('https:') || l.origin.startsWith('http:'))).sort((a, b) => (b.used ?? 0) - (a.used ?? 0)) : [];
  }
  async get(id: number): Promise<Login | undefined> {
    const row = this.store.one<LoginRow & { note: Uint8Array | null }>('select * from logins where id=?', id);
    if (!row) return;
    const password = await this.#unseal(row.secret), note = row.note ? await this.#unseal(row.note) : '';
    this.touch();
    return { id: row.id, origin: row.origin, username: row.username, password, note };
  }
  async match(origin: string, username: string) {
    const row = this.store.one<{ id: number }>('select id from logins where origin=? and username=?', origin, username);
    return row && this.get(row.id);
  }
  /** Add a login, or give the one with this name its new password. */
  save(origin: string, username: string, password: string, note?: string): Promise<number> { return this.#alone(() => this.#save(origin, username, password, note)); }
  async #save(origin: string, username: string, password: string, note?: string): Promise<number> {
    const secret = await this.#seal(password), noted = note ? await this.#seal(note) : null, now = Date.now();
    this.store.run(`insert into logins(origin, username, secret, note, created_at, changed_at) values(?,?,?,?,?,?)
      on conflict(origin, username) do update set secret = excluded.secret, note = coalesce(excluded.note, note), changed_at = excluded.changed_at`, origin, username, secret, noted, now, now);
    this.touch();
    return this.store.one<{ id: number }>('select id from logins where origin=? and username=?', origin, username)!.id;
  }
  edit(id: number, to: { origin: string; username: string; password: string; note: string }) { return this.#alone(() => this.#edit(id, to)); }
  async #edit(id: number, to: { origin: string; username: string; password: string; note: string }) {
    const was = await this.get(id);
    if (!was) return;
    if (this.store.one('select 1 from logins where origin=? and username=? and id<>?', to.origin, to.username, id)) throw new Error('There is another login with that name for this site.');
    const secret = await this.#seal(to.password), note = to.note ? await this.#seal(to.note) : null;
    this.store.run('update logins set origin=?, username=?, secret=?, note=?, changed_at = case when ? then ? else changed_at end where id=?', to.origin, to.username, secret, note, was.password !== to.password ? 1 : 0, Date.now(), id);
  }
  rename(id: number, username: string) { this.store.run('update or ignore logins set username=? where id=?', username, id); }
  used(id: number) { this.store.run('update logins set used_at=? where id=?', Date.now(), id); }
  remove(id: number) { this.store.run('delete from logins where id=?', id); }

  never(origin: string) { return !!this.store.one('select 1 from never where origin=?', origin); }
  nevers() { return this.store.all<{ origin: string }>('select origin from never order by origin').map(r => r.origin); }
  setNever(origin: string, on: boolean) { if (on) this.store.run('insert or ignore into never values(?,?)', origin, Date.now()); else this.store.run('delete from never where origin=?', origin); }

  // Coming and going ------------------------------------------------------------------------------------------------------
  /** Sort what a file holds into what is new, what is here already, and what is here with another password. */
  async compare(rows: CsvLogin[]) {
    const fresh: CsvLogin[] = [], other: CsvLogin[] = [];
    let same = 0;
    for (const r of rows) {
      const had = await this.match(r.origin, r.username);
      if (!had) fresh.push(r); else if (had.password === r.password) same++; else other.push(r);
    }
    return { fresh, other, same };
  }
  take(rows: CsvLogin[]) { return this.#alone(() => this.#take(rows)); }
  async #take(rows: CsvLogin[]) {
    const sealed: [CsvLogin, Buffer, Buffer | null][] = [];
    for (const r of rows) sealed.push([r, await this.#seal(r.password), r.note ? await this.#seal(r.note) : null]);
    this.store.tx(() => { for (const [r, secret, note] of sealed) this.store.run(`insert into logins(origin, username, secret, note, created_at, changed_at, used_at) values(?,?,?,?,?,?,?)
      on conflict(origin, username) do update set secret = excluded.secret, note = coalesce(excluded.note, note), changed_at = excluded.changed_at`, r.origin, r.username, secret, note, Date.now(), r.changed ?? Date.now(), r.used); });
  }
  /** A CSV file as other browsers and password managers write it. Returns the origins that came in. */
  async importCsv(text: string): Promise<string[]> { const { rows } = readLogins(parseCsv(text)); await this.take(rows); return rows.map(r => r.origin); }
  async all() { const out: Login[] = []; for (const { id } of this.list()) { const l = await this.get(id).catch(() => undefined); if (l) out.push(l); } return out; }

  // Passkeys --------------------------------------------------------------------------------------------------------------
  passkeys(rp?: string): PasskeyInfo[] {
    return this.store.all<PasskeyInfo>(`select id, credential, rp, user, display, created_at created, used_at used from passkeys ${rp === undefined ? '' : 'where rp=?'} order by rp, used_at desc, user`, ...(rp === undefined ? [] : [rp]));
  }
  async passkey(id: number): Promise<Passkey | undefined> {
    const row = this.store.one<{ credential: string; rp: string; user: string; display: string; handle: string; secret: Uint8Array; count: number }>('select * from passkeys where id=?', id);
    if (!row) return;
    const key = await this.#unseal(row.secret);
    this.touch();
    return { credential: row.credential, rp: row.rp, user: row.user, display: row.display, handle: row.handle, key, count: row.count };
  }
  /** One for each account of a site: a new one takes the place of the old, as on a security key. */
  addPasskey(p: Passkey) { return this.#alone(() => this.#addPasskey(p)); }
  async #addPasskey(p: Passkey) {
    const secret = await this.#seal(p.key);
    this.store.tx(() => {
      this.store.run('delete from passkeys where rp=? and handle=?', p.rp, p.handle);
      this.store.run('insert into passkeys(credential, rp, user, display, handle, secret, count, created_at) values(?,?,?,?,?,?,?,?)', p.credential, p.rp, p.user, p.display, p.handle, secret, p.count, Date.now());
    });
  }
  passkeyUsed(credential: string, count: number, when: number | null) { this.store.run('update passkeys set count=max(count, ?), used_at=coalesce(?, used_at) where credential=?', count, when, credential); }
  removePasskey(id: number) { this.store.run('delete from passkeys where id=?', id); }

  // Cards and addresses -----------------------------------------------------------------------------------------------------
  cards() { return this.store.all<CardInfo>('select id, label, name, month, year from cards order by used_at desc, id'); }
  async card(id: number): Promise<Card | undefined> {
    const row = this.store.one<CardInfo & { secret: Uint8Array }>('select * from cards where id=?', id);
    if (!row) return;
    const number = await this.#unseal(row.secret);
    this.touch();
    return { id, name: row.name, month: row.month, year: row.year, number };
  }
  saveCard(c: Omit<Card, 'id'>, label: string, id?: number) { return this.#alone(() => this.#saveCard(c, label, id)); }
  async #saveCard(c: Omit<Card, 'id'>, label: string, id?: number) {
    const secret = await this.#seal(c.number);
    if (id) this.store.run('update cards set label=?, name=?, month=?, year=?, secret=? where id=?', label, c.name, c.month, c.year, secret, id);
    else this.store.run('insert into cards(label, name, month, year, secret, created_at) values(?,?,?,?,?,?)', label, c.name, c.month, c.year, secret, Date.now());
  }
  addresses() { return this.store.all<{ id: number; data: string }>('select id, data from addresses order by used_at desc, id').map(r => ({ ...JSON.parse(r.data) as Address, id: r.id })); }
  saveAddress(a: Address, id?: number) {
    if (id) this.store.run('update addresses set data=? where id=?', JSON.stringify(a), id); else this.store.run('insert into addresses(data, created_at) values(?,?)', JSON.stringify(a), Date.now());
  }
  touched(table: 'cards' | 'addresses', id: number) { this.store.run(`update ${table} set used_at=? where id=?`, Date.now(), id); }
  drop(table: 'cards' | 'addresses', id: number) { this.store.run(`delete from ${table} where id=?`, id); }
}
