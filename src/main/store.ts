import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import type { NodeInfo, SiteInfo } from '../shared/types.ts';

export interface SiteRow { site: string; visits: number; dwell: number; first_at: number; last_at: number; jar: string | null; remember: number | null; shield: number }
export interface PageRow { id: number; url: string; site: string; title: string; at: number; seen_at: number; hash: string; text: string }
export interface LoginRow { id: number; origin: string; username: string; secret: Uint8Array; used_at: number | null }

/** Everything Kudzu knows, in one SQLite file. */
export class Store {
  db: DatabaseSync;
  constructor(file: string) {
    this.db = new DatabaseSync(file);
    this.db.exec(`
      pragma journal_mode = wal; pragma foreign_keys = on; pragma secure_delete = on;
      create table if not exists trails(id integer primary key, title text not null default '', opened_at int not null, closed_at int, tracked int not null default 0);
      create table if not exists nodes(id integer primary key, trail int not null references trails on delete cascade,
        parent int references nodes on delete set null, url text not null, title text not null default '', site text not null,
        at int not null, dwell int not null default 0);
      create index if not exists nodes_trail on nodes(trail);
      create index if not exists nodes_site on nodes(site);
      create table if not exists leaves(id integer primary key, trail int not null references trails on delete cascade,
        node int references nodes on delete set null, used_at int not null);
      create table if not exists sites(site text primary key, visits int not null default 0, dwell int not null default 0,
        first_at int not null, last_at int not null, jar text, remember int, shield int not null default 1);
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
    if (!this.one(`select 1 from pragma_table_info('trails') where name='tracked'`)) { // made before trails were something you turn on
      this.db.exec(`alter table trails add column tracked int not null default 0;
        update trails set tracked=1 where (select count(*) from leaves where trail=trails.id) > 1`);
    }
  }
  all<T>(sql: string, ...args: SQLInputValue[]) { return this.db.prepare(sql).all(...args) as T[]; }
  one<T>(sql: string, ...args: SQLInputValue[]) { return this.db.prepare(sql).get(...args) as T | undefined; }
  run(sql: string, ...args: SQLInputValue[]) { return Number(this.db.prepare(sql).run(...args).lastInsertRowid); }

  // Trails: a trail is a vine, its nodes the pages, its leaves the ends that are still open.
  addTrail(tracked = false) { return this.run('insert into trails(opened_at, tracked) values(?,?)', Date.now(), tracked ? 1 : 0); }
  tracked(trail: number) { return !!this.one<{ tracked: number }>('select tracked from trails where id=?', trail)?.tracked; }
  nodes(trail: number) { return this.all<NodeInfo>('select id, parent, url, title, site, at, dwell from nodes where trail=? order by id', trail); }
  node(id: number) { return this.one<NodeInfo & { trail: number }>('select id, trail, parent, url, title, site, at, dwell from nodes where id=?', id); }
  addNode(trail: number, parent: number | null, url: string, site: string) {
    return this.run('insert into nodes(trail, parent, url, site, at) values(?,?,?,?,?)', trail, parent, url, site, Date.now());
  }

  // Sites
  site(site: string) { return this.one<SiteRow>('select * from sites where site=?', site); }
  touchSite(site: string) {
    const now = Date.now();
    this.run(`insert into sites(site, first_at, last_at) values(?,?,?) on conflict(site) do nothing`, site, now, now);
  }
  visit(site: string) {
    this.touchSite(site);
    this.run('update sites set visits = visits + 1, last_at = ? where site = ?', Date.now(), site);
  }
  sites(): SiteInfo[] {
    return this.all<SiteRow>('select * from sites where visits > 0 order by first_at').map(s =>
      ({ site: s.site, visits: s.visits, dwell: s.dwell, first: s.first_at, last: s.last_at, kept: !!s.jar }));
  }
  /** Pages are remembered by default, except on sites that know who you are. */
  remembers(site: string) { const s = this.site(site); return s?.remember == null ? !s?.jar : !!s.remember; }

  // The archive
  lastPage(url: string) { return this.one<PageRow>('select * from pages where url=? order by at desc limit 1', url); }
  search(query: string, limit = 8) {
    const words = query.match(/[\p{L}\p{N}]+/gu);
    if (!words) return [];
    // Quoted words so that nothing typed is read as FTS syntax; the last one may still be half typed.
    const terms = words.map((w, i) => `"${w}"${i === words.length - 1 ? '*' : ''}`);
    const find = (match: string) => this.all<{ id: number; url: string; title: string; at: number; bit: string }>(
      `select p.id, p.url, p.title, p.at, snippet(pages_fts, 1, char(2), char(3), ' … ', 18) bit
       from pages_fts join pages p on p.id = pages_fts.rowid
       where pages_fts match ? and p.id = (select max(id) from pages q where q.url = p.url)
       order by bm25(pages_fts, 6.0, 1.0) limit ?`, match, limit);
    // You remember roughly what it said, not its exact words: when no page has them all, the ones with most of them.
    const all = find(terms.join(' '));
    return all.length || terms.length < 2 ? all : find(terms.filter((_, i) => words[i].length > 2).join(' OR ') || terms[0]);
  }
}
