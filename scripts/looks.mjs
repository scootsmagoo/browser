// Every screen of the interface with a made-up profile, off screen: node scripts/looks.mjs <folder> [light|dark|private] [width] [full|empty] [names,only]
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { start, wait, web } from '../test/harness.mjs';

const [out = 'shots', theme = 'light', width = '1440', data = 'full', only = ''] = process.argv.slice(2), height = { 1000: 700, 1440: 900, 2200: 1300 }[width] ?? 900, want = only.split(',').filter(Boolean);
mkdirSync(out, { recursive: true });
const icon = (bg, letter) => ({ headers: { 'content-type': 'image/svg+xml' }, html: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="32" height="32"><rect width="32" height="32" rx="7" fill="${bg}"/><text x="16" y="23" font-family="sans-serif" font-weight="700" font-size="19" text-anchor="middle" fill="#fff">${letter}</text></svg>` });
const text = '<p>Kudzu was planted along railway cuttings to hold the red clay in place. It grows about a foot a day in July and climbs whatever does not move away from it.</p><p>Goats eat it. So do the makers of jelly, who use the flowers, and the makers of baskets, who use the vine.</p>';
const page = (title, body = text) => `<!doctype html><title>${title}</title><link rel=icon href=/icon.svg><style>body{font:17px/1.6 Georgia,serif;margin:44px auto;max-width:640px;color:#222}h1{font-size:32px;line-height:1.2}</style><h1>${title}</h1>${body}`;
const w = await web({ 'field-notes/icon.svg': icon('#3d7038', 'F'), 'post/icon.svg': icon('#b3432b', 'P'), 'maps/icon.svg': icon('#1f6480', 'M'), 'field-notes/': page('Field notes on vines'), 'post/': page('Inbox'), 'maps/': page('Railway cuttings of Georgia, their gradients, their goats and what grows on them') });
const k = await start(undefined, { args: [`--ozone-override-screen-size=${width},${height}`] });
const shot = async name => {
  if (want.length && !want.some(x => name.startsWith(x))) return;
  await wait(320); const png = await k.run(async () => { // the page and the interface are drawn apart; here they are laid over each other
    const win = globalThis.kudzu.front, one = async wc => (await wc.capturePage()).toPNG().toString('base64'), v = win.active?.view, page = v && !win.active.inner && !win.active.error ? { png: await one(v.webContents), ...v.getBounds() } : null;
    const { width, height } = win.ui.getBounds(), ui = await one(win.ui.webContents), top = !!win.overlay;
    return win.ui.webContents.executeJavaScript(`(async () => { const c = new OffscreenCanvas(${width}, ${height}), x = c.getContext('2d'), put = async (d, ...at) => x.drawImage(await createImageBitmap(new Blob([Uint8Array.from(atob(d), c => c.charCodeAt(0))])), ...at);
      const ui = ${JSON.stringify(ui)}, page = ${JSON.stringify(page)}; ${top ? '' : 'await put(ui, 0, 0);'} if (page) await put(page.png, page.x, page.y); ${top ? 'await put(ui, 0, 0);' : ''}
      const b = new Uint8Array(await (await c.convertToBlob()).arrayBuffer()); let s = ''; for (let i = 0; i < b.length; i += 9000) s += String.fromCharCode(...b.subarray(i, i + 9000)); return btoa(s); })()`);
  });
  writeFileSync(join(out, `${name}-${theme}-${width}-${data}.png`), Buffer.from(png, 'base64'));
};
const over = async name => { await k.act('overlay', name); await wait(120); };
try {
  await k.run((_e, [W, H]) => globalThis.kudzu.front.base.setBounds({ x: 0, y: 0, width: W, height: H }), [+width, height]);
  await k.act('set', 'theme', theme === 'dark' ? 'dark' : 'light');
  if (data === 'empty') { await shot('first'); await k.act('inner', 'welcome'); await wait(300); await shot('welcome'); }
  if (data === 'full') await k.run((_e, at) => {
    const { store, vault } = globalThis.kudzu, day = 864e5, now = Date.now(), names = 'wikipedia.org github.com kottke.org openstreetmap.org archive.org atlasobscura.com threejs.org bandcamp.com gutenberg.org allrecipes.com nasa.gov lobste.rs sqlite.org ajc.com weather.gov georgiaencyclopedia.org itsmarta.com theguardian.com nytimes.com bbc.co.uk stackoverflow.com youtube.com reddit.com etsy.com ups.com'.split(' ');
    names.forEach((site, i) => { store.run('insert into sites(site, visits, dwell, first_at, last_at, kept) values(?,?,?,?,?,?)', site, 300 >> (i % 8), 1e6, now - (300 - i) * day, now - (i * i % 90) * day, i % 6 === 1 ? 1 : 0);
      for (let n = 0; n < 4; n++) store.run('insert into visits(url, title, site, at, n) values(?,?,?,?,?)', `https://${site}/${n ? ['about/the-people', 'articles/2026/12/a-long-title-in-the-address', 'search?q=goats'][n - 1] : ''}`, n ? `${['About', 'A long headline that goes on for a while, as headlines on news sites will do when nobody stops them, and then some', 'Results for goats'][n - 1]} | ${site}` : site[0].toUpperCase() + site.slice(1), site, now - (i % 5) * day - n * 4e6 - i * 3e5, 300 >> (i % 8)); });
    const f = store.addBookmark(1, 'Reading', null); store.addBookmark(f, 'Atlas Obscura', 'https://www.atlasobscura.com/');
    for (const [t, u] of [['Wikipedia', 'https://www.wikipedia.org/'], ['Railway cuttings', at], ['The longest bookmark name in the county, and it is a big county', 'https://www.georgiaencyclopedia.org/articles/geography-environment/kudzu/']]) store.addBookmark(1, t, u);
    for (const o of ['https://github.com', 'https://www.ajc.com', 'https://accounts.bandcamp.com']) vault.save(o, 'robin@example.com', 'x');
    [['done', 'soil-survey-of-fulton-county-1958-with-maps.pdf'], ['failed', 'goats.zip'], ['cancelled', 'jelly.mp4']].forEach(([st, n], i) => store.run('insert into downloads(url, path, got, size, state, at) values(?,?,?,?,?,?)', `https://archive.org/download/${n}`, `/nowhere/${n}`, 5e6 * i, 2e7, st, now - i * 7e6));
    for (const [o, s, wh, a] of [['https://openstreetmap.org', 'openstreetmap.org', 'geolocation', 1], ['https://www.nytimes.com', 'nytimes.com', 'notifications', 0]]) store.run('insert into permissions values(?,?,?,?)', o, s, wh, a);
  }, w.at('maps'));
  if (data === 'full') { await k.go(w.at('post')); await k.go(w.at('maps'), true); await k.go(w.at('field-notes'), true); await k.act('move', (await k.state()).tabs[0].id, null, null, true); await k.act('set', 'bookmarksBar', true); }
  if (theme === 'private') { await k.run((_e, [W, H]) => { const win = globalThis.kudzu.openWindow({ private: true }); win.base.setBounds({ x: 0, y: 0, width: W, height: H }); }, [+width, height]); await wait(700); }
  if (theme === 'private') { await shot('new-tab'); await k.go(w.at('field-notes')); }
  if (data === 'full') { await shot('page'); await over('omni'); await shot('omni'); await k.key('g'); await wait(150); await shot('typing'); await over(null);
    await over('omni'); await k.type('12*7+3'); await wait(200); await shot('sum'); await over(null); await over('site'); await shot('site'); await over('shield'); await shot('shield'); await over(null);
    if (theme !== 'private') { await k.act('star'); await wait(100); await shot('star'); await over(null); } await over('search'); await shot('search'); await k.type('mu'); await wait(250); await shot('search-typed'); await over('tabs'); await shot('tabs'); await over(null); }
  if (data === 'full') { await over('omni'); await k.type('w kudzu'); await wait(200); await shot('keyword'); await over(null); await k.run(async (_e, at) => { const { face } = globalThis.kudzu, w = globalThis.kudzu.front; face.later('https://kottke.org/26/12/goats', 'A short history of goats on hillsides', w); face.later(at, 'Railway cuttings', w); }, w.at('maps')); }
  for (const p of ['history', 'bookmarks', 'downloads', 'passwords', 'extensions', 'settings']) { await k.act('inner', p); await wait(250); await shot(p); }
  await k.ui('document.querySelector(".page").scrollTop = 99999'); await shot('settings-end');
  for (const p of ['sites', 'shortcuts', 'reading', 'tasks']) { await k.act('inner', p); await wait(700); if (p === 'sites') await k.ui('document.querySelector(".site summary")?.click()'); await shot(p); }
  if (theme !== 'private') { await k.act('new'); await wait(1300); await shot('new-tab'); await k.act('set', 'newTab', 'plain'); await k.act('new'); await wait(500); await shot('new-plain'); }
  await over('clear'); await shot('clear'); await over(null);
  await k.act('visit', 'http://localhost:9/'); await k.until('the error', () => globalThis.kudzu.front.state().current.error); await shot('error');
} finally { await k.end(); w.stop(); }
