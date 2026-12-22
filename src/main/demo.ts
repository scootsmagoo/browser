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
  for (const [site, visits, first, last, kept] of sites)
    store.run('insert into sites(site, visits, dwell, first_at, last_at, jar) values(?,?,?,?,?,?)', site, visits, visits * 40_000, now - first * day, now - last * day, kept ? 'jar-' + '0'.repeat(16 - 4) + String(visits).padStart(4, '0') : null);
  const grow = (trail: number, parent: number | null, url: string, title: string) => {
    const id = store.addNode(trail, parent, url, new URL(url).hostname.split('.').slice(-2).join('.'));
    store.run('update nodes set title=? where id=?', title, id);
    return id;
  };
  const leaf = (trail: number, node: number, ago: number) => store.run('insert into leaves(trail, node, used_at) values(?,?,?)', trail, node, now - ago);
  const wiki = 'https://en.wikipedia.org/wiki/';
  let t = store.addTrail(true);
  store.run('update trails set title=? where id=?', 'Kudzu in the United States', t);
  let a = grow(t, null, wiki + 'Kudzu', 'Kudzu'), b = grow(t, a, wiki + 'Kudzu_in_the_United_States', 'Kudzu in the United States');
  const soil = grow(t, b, wiki + 'Soil_Conservation_Service', 'Natural Resources Conservation Service'), dust = grow(t, soil, wiki + 'Dust_Bowl', 'Dust Bowl');
  const bug = grow(t, b, wiki + 'Megacopta_cribraria', 'Megacopta cribraria'), goat = grow(t, b, wiki + 'Conservation_grazing', 'Conservation grazing');
  const goats = grow(t, goat, wiki + 'Goat', 'Goat');
  leaf(t, dust, 5e6); leaf(t, bug, 4e6); leaf(t, goats, 3e6);
  for (const [url, title, ago] of [['https://news.ycombinator.com/', 'Hacker News', 9e6], ['https://kottke.org/', 'kottke.org', 8e6], ['https://github.com/', 'GitHub', 7e6]] as const) {
    t = store.addTrail();
    leaf(t, grow(t, null, url, title), ago);
  }
  t = store.addTrail();
  a = grow(t, null, 'https://www.electronjs.org/docs/latest/api/web-contents-view', 'WebContentsView | Electron');
  b = grow(t, a, 'https://www.electronjs.org/docs/latest/api/session', 'session | Electron');
  leaf(t, b, 2e6);
}
