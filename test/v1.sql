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
