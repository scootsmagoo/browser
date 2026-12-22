import type { Store } from './store.ts';

/** A made-up year of browsing for `npm run demo`, in a profile of its own. */
export function seedDemo(store: Store) {
  if (store.one('select 1 from sites')) return;
  const day = 864e5, now = Date.now();
  const sites: [string, number, number, number, boolean?][] = [ // site, visits, first seen, last seen (days ago), kept
    ['wikipedia.org', 210, 360, 0], ['github.com', 340, 358, 0, true], ['developer.mozilla.org', 96, 330, 3], ['news.ycombinator.com', 180, 320, 1],
    ['kottke.org', 14, 300, 160], ['openstreetmap.org', 31, 290, 12], ['archive.org', 44, 270, 6, true], ['atlasobscura.com', 9, 240, 95],
    ['threejs.org', 52, 235, 70], ['bandcamp.com', 27, 210, 24, true], ['gutenberg.org', 7, 180, 140], ['allrecipes.com', 5, 150, 118],
    ['nasa.gov', 11, 120, 33], ['lobste.rs', 23, 90, 9], ['electronjs.org', 17, 14, 0], ['sqlite.org', 6, 8, 2],
  ];
  for (const [site, visits, first, last, kept] of sites) {
    store.run('insert into sites(site, visits, dwell, first_at, last_at, kept) values(?,?,?,?,?,?)', site, visits, visits * 40_000, now - first * day, now - last * day, kept ? 1 : 0);
    store.run('insert into visits(url, title, site, at, n) values(?,?,?,?,?)', `https://${site}/`, site, site, now - last * day, visits);
  }
  const wiki = 'https://en.wikipedia.org/wiki/';
  store.run('insert into windows values(1, ?)', '{}');
  let pos = 0;
  const tab = (data: object) => store.run('insert into tabs(win, pos, data) values(1, ?, ?)', pos++, JSON.stringify(data));
  const page = (url: string, title: string) => ({ url, title });
  tab({ entries: [page('https://github.com/', 'GitHub')], index: 0, pinned: true });
  for (const [url, title] of [['https://news.ycombinator.com/', 'Hacker News'], ['https://kottke.org/', 'kottke.org'], ['https://www.electronjs.org/docs/latest/api/session', 'session | Electron']]) tab({ entries: [page(url, title)], index: 0 });
  const t = store.addTrail('Kudzu in the United States'), grow = (parent: number | null, path: string, title: string) => store.addNode(t, parent, wiki + path, title);
  const a = grow(null, 'Kudzu', 'Kudzu'), b = grow(a, 'Kudzu_in_the_United_States', 'Kudzu in the United States');
  const soil = grow(b, 'Soil_Conservation_Service', 'Natural Resources Conservation Service'), dust = grow(soil, 'Dust_Bowl', 'Dust Bowl');
  const bug = grow(b, 'Megacopta_cribraria', 'Megacopta cribraria'), goat = grow(b, 'Conservation_grazing', 'Conservation grazing'), goats = grow(goat, 'Goat', 'Goat');
  for (const way of [[a, b, soil, dust], [a, b, bug], [a, b, goat, goats]]) tab({ entries: way.map(id => page(store.node(id)!.url, store.node(id)!.title)), index: way.length - 1, trail: t, way });
  tab({ inner: 'start' });
  const folder = store.addBookmark(1, 'Reading', null);
  for (const [parent, title, url] of [[1, 'Wikipedia', 'https://www.wikipedia.org/'], [1, 'MDN', 'https://developer.mozilla.org/'], [folder, 'Atlas Obscura', 'https://www.atlasobscura.com/'], [folder, 'Project Gutenberg', 'https://www.gutenberg.org/']] as const) store.addBookmark(parent, title, url);
}
