import { chmodSync, existsSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite';
import { isDamaged, isFull } from './steady.ts';
import { DEFAULTS, type Settings } from '../shared/settings.ts';
import { siteOf } from '../shared/site.ts';
import type { BookmarkInfo, NodeInfo, SiteInfo, VisitInfo } from '../shared/types.ts';

export interface SiteRow { site: string; visits: number; dwell: number; first_at: number; last_at: number; kept: number; remember: number | null; shield: number }
export interface PageRow { id: number; url: string; site: string; title: string; at: number; seen_at: number; hash: string; text: string }
export interface LoginRow { id: number; origin: string; username: string; secret: Uint8Array; used_at: number | null }
export const BAR = 1, OTHER = 2; // the two bookmark folders that are always there

/** Everything Kudzu knows, in one SQLite file. */
export class Store {
  db: DatabaseSync;
  settings: Settings;

  constructor(file: string) {
    this.db = new DatabaseSync(file);
    const has = (table: string, column: string) => !!this.one(`select 1 from pragma_table_info('${table}') where name=?`, column);
    const old = has('leaves', 'id');
    if (old && !existsSync(file + '.before-upgrade')) { this.db.prepare('vacuum into ?').run(file + '.before-upgrade'); chmodSync(file + '.before-upgrade', 0o600); }
    this.db.exec(`
      pragma journal_mode = wal; pragma synchronous = normal; pragma foreign_keys = on; pragma secure_delete = on;
      create table if not exists trails(id integer primary key, title text not null default '', opened_at int not null, closed_at int, tracked int not null default 1);
      create table if not exists nodes(id integer primary key, trail int not null references trails on delete cascade,
        parent int references nodes on delete set null, url text not null, title text not null default '', site text not null,
        at int not null, dwell int not null default 0);
      create index if not exists nodes_trail on nodes(trail);
      create table if not exists visits(id integer primary key, url text not null, title text not null default '', site text not null,
        at int not null, dwell int not null default 0, n int not null default 1);
      create index if not exists visits_at on visits(at); create index if not exists visits_url on visits(url); create index if not exists visits_site on visits(site);
      create table if not exists sites(site text primary key, visits int not null default 0, dwell int not null default 0,
        first_at int not null, last_at int not null, kept int not null default 0, remember int, shield int not null default 1);
      create table if not exists origins(origin text primary key, site text not null);
      create table if not exists permissions(origin text not null, site text not null, what text not null, allow int not null, primary key(origin, what));
      create table if not exists icons(origin text primary key, data text not null, at int not null);
      create table if not exists bookmarks(id integer primary key, parent int references bookmarks on delete cascade, pos real not null, title text not null, url text, at int not null);
      create index if not exists bookmarks_url on bookmarks(url);
      insert or ignore into bookmarks values(1, null, 1, 'Bookmarks bar', null, 0), (2, null, 2, 'Other bookmarks', null, 0);
      create table if not exists downloads(id integer primary key, url text not null, path text not null, got int not null, size int not null, state text not null, at int not null);
      create table if not exists settings(key text primary key, value text not null);
      create table if not exists windows(id integer primary key, data text not null);
      create table if not exists tabs(id integer primary key, win int not null, pos int not null, data text not null);
      create table if not exists pages(id integer primary key, url text not null, site text not null, title text not null,
        at int not null, seen_at int not null, hash text not null, text text not null);
      create index if not exists pages_url on pages(url, at);
      create virtual table if not exists pages_fts using fts5(title, text, content='pages', content_rowid='id', tokenize='porter unicode61');
      create trigger if not exists pages_ai after insert on pages begin
        insert into pages_fts(rowid, title, text) values (new.id, new.title, new.text); end;
      create trigger if not exists pages_ad after delete on pages begin
        insert into pages_fts(pages_fts, rowid, title, text) values ('delete', old.id, old.title, old.text); end;
      create table if not exists logins(id integer primary key, origin text not null, username text not null, secret blob not null,
        created_at int not null, used_at int, unique(origin, username));
    `);
    if (old) this.#upgrade(has);
    this.settings = { ...DEFAULTS };
    for (const { key, value } of this.all<{ key: string; value: string }>('select key, value from settings'))
      if (key in DEFAULTS) (this.settings as Record<string, unknown>)[key] = JSON.parse(value);
  }
  /** From the first versions, where each tab was a tree of pages and each site had a session of its own. */
  #upgrade(has: (t: string, c: string) => boolean) {
    this.tx(() => {
      if (!has('sites', 'kept')) this.db.exec('alter table sites add column kept int not null default 0');
      if (!has('trails', 'tracked')) this.db.exec('alter table trails add column tracked int not null default 0; update trails set tracked=1 where (select count(*) from leaves where trail=trails.id) > 1');
      // Written down with the rest: the cookies in these sessions are still to be moved, and nothing else says whose they were.
      this.run("insert or replace into settings values('oldJars', ?)", JSON.stringify(this.all('select site, jar from sites where jar is not null')));
      this.db.exec(`update sites set kept=1 where jar is not null; alter table sites drop column jar;
        insert into visits(url, title, site, at, dwell) select url, title, site, at, dwell from nodes where url like 'http%' order by at`);
      this.run('insert or replace into windows values(1, ?)', '{}');
      let pos = 0;
      for (const leaf of this.all<{ trail: number; node: number | null }>('select trail, node from leaves order by trail, id')) {
        const way: NodeInfo[] = [];
        for (let n = leaf.node === null ? undefined : this.node(leaf.node); n; n = n.parent ? this.node(n.parent) : undefined) if (n.url.startsWith('http')) way.unshift(n);
        if (!way.length) continue;
        const tracked = this.one<{ tracked: number }>('select tracked from trails where id=?', leaf.trail)!.tracked;
        this.run('insert into tabs(win, pos, data) values(1, ?, ?)', pos++, JSON.stringify({ entries: way.map(n => ({ url: n.url, title: n.title })), index: way.length - 1,
          ...(tracked ? { trail: leaf.trail, way: way.map(n => n.id) } : {}) }));
      }
      this.db.exec('delete from trails where not tracked; drop table leaves');
    });
  }
  tx<T>(fn: () => T): T {
    if (this.db.isTransaction) return fn(); // part of the one that is going
    this.db.exec('begin');
    try { const r = fn(); if (this.db.isTransaction) this.db.exec('commit'); return r; } catch (e) { this.#marks = null; if (this.db.isTransaction) this.db.exec('rollback'); if (isDamaged(e) || isFull(e)) this.trouble(e); throw e; }
  }
  #ready = new Map<string, StatementSync>(); #marks: BookmarkInfo[] | null = null;
  /** Made ready once: the same few are asked for all day. */
  #prepare(sql: string) {
    let q = this.#ready.get(sql);
    if (!q) { if (this.#ready.size > 300) this.#ready.clear(); this.#ready.set(sql, q = this.db.prepare(sql)); }
    return q;
  }
  /** Called when the file cannot be read or written. */
  trouble: (e: unknown) => void = () => {};
  #try<T>(sql: string, fn: (q: StatementSync) => T): T {
    try { return fn(this.#prepare(sql)); } catch (e) { if (isDamaged(e) || isFull(e)) this.trouble(e); throw e; }
  }
  all<T>(sql: string, ...args: SQLInputValue[]) { return this.#try(sql, q => q.all(...args)) as T[]; }
  one<T>(sql: string, ...args: SQLInputValue[]) { return this.#try(sql, q => q.get(...args)) as T | undefined; }
  run(sql: string, ...args: SQLInputValue[]) {
    if (/\b(bookmarks|icons)\b/.test(sql)) this.#marks = null;
    // What is only noted along the way must not keep a page from opening when the disk is full. What was asked for has to fail.
    try { return Number(this.#try(sql, q => q.run(...args)).lastInsertRowid); } catch (e) { if (isFull(e) && NOTED.test(sql)) return 0; throw e; }
  }
  set<K extends keyof Settings>(key: K, value: Settings[K]) {
    if (!(key in DEFAULTS) || typeof value !== typeof DEFAULTS[key]) return;
    this.settings[key] = value;
    this.run('insert or replace into settings values(?,?)', key, JSON.stringify(value));
  }

  // Trails
  addTrail(title = '') { return this.run('insert into trails(opened_at, title, tracked) values(?,?,1)', Date.now(), title); }
  nodes(trail: number) { return this.all<NodeInfo>('select id, parent, url, title, site, at, dwell from nodes where trail=? order by id', trail); }
  node(id: number) { return this.one<NodeInfo & { trail: number }>('select id, trail, parent, url, title, site, at, dwell from nodes where id=?', id); }
  addNode(trail: number, parent: number | null, url: string, title = '') {
    return this.run('insert into nodes(trail, parent, url, title, site, at) values(?,?,?,?,?,?)', trail, parent || null, url, title, siteOf(url), Date.now());
  }

  // History
  visited: (url: string) => void = () => {};
  visit(url: string, site: string, title = '') {
    this.touchSite(site);
    this.run('update sites set visits = visits + 1, last_at = ? where site = ?', Date.now(), site);
    const id = this.run('insert into visits(url, site, title, at) values(?,?,?,?)', url, site, title, Date.now());
    this.visited(url);
    return id;
  }
  history(query: string, before: number, limit: number): VisitInfo[] {
    return this.all<VisitInfo>(`select id, url, title, site, at, ${ICON('visits.url')} icon from visits where at < ? and instr(lower(title || ' ' || url), ?) order by at desc limit ?`, before, query.trim().toLowerCase(), limit);
  }

  // Sites
  site(site: string) { return this.one<SiteRow>('select * from sites where site=?', site); }
  touchSite(site: string) {
    const now = Date.now();
    this.run('insert into sites(site, first_at, last_at) values(?,?,?) on conflict(site) do nothing', site, now, now);
  }
  kept(site: string) { return !!this.site(site)?.kept; }
  sites(): SiteInfo[] {
    return this.all<SiteRow>('select * from sites where visits > 0 order by first_at').map(s =>
      ({ site: s.site, visits: s.visits, dwell: s.dwell, first: s.first_at, last: s.last_at, kept: !!s.kept }));
  }
  /** Pages are remembered by default, except on sites that know who you are. */
  remembers(site: string) { const s = this.site(site); return s?.remember == null ? this.settings.remember && !s?.kept : !!s.remember; }

  // Bookmarks
  bookmarks() { return this.#marks ??= this.all<BookmarkInfo>(`select id, parent, title, url, ${ICON('bookmarks.url')} icon from bookmarks where parent is not null order by parent, pos`); }
  addBookmark(parent: number, title: string, url: string | null, at = Date.now()) {
    return this.run('insert into bookmarks(parent, pos, title, url, at) values(?, (select coalesce(max(pos), 0) + 1 from bookmarks where parent=?), ?, ?, ?)', parent, parent, title, url, at);
  }

  // The archive
  lastPage(url: string) { return this.one<PageRow>('select * from pages where url=? order by at desc limit 1', url); }
  search(query: string, limit = 8) {
    const words = query.match(/[\p{L}\p{N}]+/gu);
    if (!words) return [];
    // Quoted words so that nothing typed is read as FTS syntax; the last one may still be half typed.
    const terms = words.map((w, i) => `"${w}"${i === words.length - 1 ? '*' : ''}`);
    // The best few first, and only for those the work of finding out whether there is a newer copy, and which words to show.
    const best = (match: string, few: number) => this.all<{ id: number; url: string; title: string; at: number; bit: string }>(
      `select p.id, p.url, p.title, p.at, (select snippet(pages_fts, 1, char(2), char(3), ' … ', 18) from pages_fts where pages_fts match ?1 and rowid = p.id) bit
       from (select rowid id, bm25(pages_fts, 6.0, 1.0) worth from pages_fts where pages_fts match ?1 order by worth limit ?3) m join pages p on p.id = m.id
       where p.id = (select max(id) from pages q where q.url = p.url) order by m.worth limit ?2`, match, limit, few);
    const find = (match: string) => { const got = best(match, limit * 8); return got.length < limit ? best(match, -1) : got; };
    // You remember roughly what it said, not its exact words: when no page has them all, the ones with most of them.
    const all = find(terms.join(' '));
    return all.length || terms.length < 2 ? all : find(terms.filter((_, i) => words[i].length > 2).join(' OR ') || terms[0]);
  }
}
/** The icon kept for the origin of a url column. */
const ICON = (url: string) => `(select data from icons where origin = substr(${url}, 1, instr(substr(${url}, 9) || '/', '/') + 7))`;
const NOTED = /^\s*((insert (or \w+ )?into|update) (visits|nodes|sites|origins|permissions|icons|downloads)|delete from (windows|tabs))\b/;
