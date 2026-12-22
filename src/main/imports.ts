import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { BAR, OTHER, type Store } from './store.ts';
import { siteOf } from '../shared/site.ts';

const config = process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config');
const BROWSERS: [string, string][] = [
  ['Chrome', 'google-chrome'], ['Chromium', 'chromium'], ['Brave', 'BraveSoftware/Brave-Browser'], ['Edge', 'microsoft-edge'], ['Vivaldi', 'vivaldi'], ['Helium', 'net.imput.helium'],
];
/** Chromium browsers on this computer that have something to bring over. */
export function browsers() {
  return BROWSERS.flatMap(([name, dir]) => ['Default', 'Profile 1', 'Profile 2', 'Profile 3']
    .filter(p => existsSync(join(config, dir, p, 'Bookmarks')) || existsSync(join(config, dir, p, 'History')))
    .map(p => ({ name: p === 'Default' ? name : `${name} (${p})`, path: join(config, dir, p) })));
}

interface ChromeNode { type: 'folder' | 'url'; name: string; url?: string; children?: ChromeNode[] }
export function importBookmarks(store: Store, roots: Record<string, ChromeNode>) {
  let count = 0;
  const known = new Set(store.all<{ k: string }>("select parent || ' ' || coalesce(url, title) k from bookmarks where parent is not null").map(r => r.k));
  const take = (list: ChromeNode[], parent: number) => {
    for (const n of list) {
      if (n.type === 'url' && n.url && /^(https?|file):/.test(n.url)) {
        if (known.has(`${parent} ${n.url}`)) continue;
        store.addBookmark(parent, n.name || n.url, n.url); count++;
      } else if (n.type === 'folder' && n.children?.length) {
        const had = store.one<{ id: number }>('select id from bookmarks where parent=? and title=? and url is null', parent, n.name);
        take(n.children, had?.id ?? store.addBookmark(parent, n.name, null));
      }
    }
  };
  store.tx(() => { take(roots.bookmark_bar?.children ?? [], BAR); take(roots.other?.children ?? [], OTHER); take(roots.synced?.children ?? [], OTHER); });
  return count;
}
export function importFrom(store: Store, profile: string) {
  let bookmarks = 0, visits = 0;
  if (existsSync(join(profile, 'Bookmarks'))) bookmarks = importBookmarks(store, JSON.parse(readFileSync(join(profile, 'Bookmarks'), 'utf8')).roots);
  if (existsSync(join(profile, 'History'))) {
    const dir = mkdtempSync(join(tmpdir(), 'kudzu-import-')); // the other browser keeps its file locked while it runs
    try {
      copyFileSync(join(profile, 'History'), join(dir, 'h'));
      const db = new DatabaseSync(join(dir, 'h'), { readOnly: true });
      const rows = db.prepare(`select url, title, visit_count n, cast(last_visit_time / 1000 - 11644473600000 as int) at from urls
        where hidden = 0 and url like 'http%' and last_visit_time > 0 order by last_visit_time desc limit 20000`).all() as { url: string; title: string; n: number; at: number }[];
      db.close();
      const had = new Set(store.all<{ url: string }>('select distinct url from visits').map(r => r.url));
      store.tx(() => {
        for (const r of rows) {
          const site = siteOf(r.url);
          if (!site || had.has(r.url)) continue;
          store.run('insert into visits(url, title, site, at, n) values(?,?,?,?,?)', r.url, r.title, site, r.at, Math.max(1, r.n));
          store.run(`insert into sites(site, visits, first_at, last_at) values(?,?,?,?) on conflict(site) do update set
            visits = visits + excluded.visits, first_at = min(first_at, excluded.first_at), last_at = max(last_at, excluded.last_at)`, site, Math.max(1, r.n), r.at, r.at);
          visits++;
        }
      });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
  return { bookmarks, visits };
}

/** The bookmarks file every browser can write and read ("Netscape" HTML). */
export function parseBookmarksHtml(html: string): Record<string, ChromeNode> {
  const unesc = (s: string) => s.replace(/&(#x?[\da-f]+|\w+);/gi, (m, e) => e[0] === '#' ? String.fromCodePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : +e.slice(1)) : ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" } as Record<string, string>)[e] ?? m);
  const bar: ChromeNode = { type: 'folder', name: '', children: [] }, other: ChromeNode = { type: 'folder', name: '', children: [] };
  const stack: ChromeNode[] = [other];
  let folder: ChromeNode | null = null;
  for (const m of html.matchAll(/<h3([^>]*)>([^]*?)<\/h3>|<a\s([^>]*)>([^]*?)<\/a>|<(dl)\b|<\/(dl)>/gi)) {
    const top = stack.at(-1)!;
    if (m[2] !== undefined) {
      folder = /personal_toolbar_folder="true"/i.test(m[1]) ? bar : { type: 'folder', name: unesc(m[2]), children: [] };
      if (folder !== bar) top.children!.push(folder);
    } else if (m[4] !== undefined) {
      const url = /href="([^"]*)"/i.exec(m[3])?.[1];
      if (url) top.children!.push({ type: 'url', name: unesc(m[4]), url: unesc(url) });
    } else if (m[5]) { if (folder) stack.push(folder); else stack.push(top); folder = null; }
    else if (stack.length > 1) stack.pop();
  }
  return { bookmark_bar: bar, other };
}
export function bookmarksHtml(store: Store) {
  const esc = (s: string) => s.replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`), all = store.bookmarks();
  const list = (parent: number, pad: string): string => `${pad}<DL><p>\n${all.filter(b => b.parent === parent).map(b => b.url
    ? `${pad}    <DT><A HREF="${esc(b.url)}">${esc(b.title)}</A>\n` : `${pad}    <DT><H3>${esc(b.title)}</H3>\n${list(b.id, pad + '    ')}`).join('')}${pad}</DL><p>\n`;
  return `<!DOCTYPE NETSCAPE-Bookmark-file-1>\n<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">\n<TITLE>Bookmarks</TITLE>\n<H1>Bookmarks</H1>\n<DL><p>\n    <DT><H3 PERSONAL_TOOLBAR_FOLDER="true">Bookmarks bar</H3>\n${list(BAR, '    ')}${list(OTHER, '    ').replace(/^\s*<DL><p>\n|\s*<\/DL><p>\n$/g, '')}</DL><p>\n`;
}
