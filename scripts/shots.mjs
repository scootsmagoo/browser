// Pictures of the interface with a made-up profile, drawn off screen: node scripts/shots.mjs [folder] [light|dark]
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { start, wait, web } from '../test/harness.mjs';

const out = process.argv[2] ?? 'shots', theme = process.argv[3] ?? 'light';
mkdirSync(out, { recursive: true });
const icon = (bg, letter) => ({ headers: { 'content-type': 'image/svg+xml' }, html: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="32" height="32"><rect width="32" height="32" rx="7" fill="${bg}"/><text x="16" y="23" font-family="sans-serif" font-weight="700" font-size="19" text-anchor="middle" fill="#fff">${letter}</text></svg>` });
const page = (title, body) => `<!doctype html><title>${title}</title><link rel=icon href=/icon.svg><style>body{font:17px/1.6 Georgia,serif;margin:44px auto;max-width:640px;color:#222}h1{font-size:32px;line-height:1.2}a{color:#1c5f86;display:inline-block;margin-right:14px}input{font:inherit;display:block;margin:8px 0;padding:6px}</style><h1>${title}</h1>${body}`;
const text = '<p>Kudzu was planted along railway cuttings to hold the red clay in place. It grows about a foot a day in July and climbs whatever does not move away from it.</p><p>Goats eat it. So do the makers of jelly, who use the flowers, and the makers of baskets, who use the vine.</p>';
const w = await web({
  'field-notes/icon.svg': icon('#3d7038', 'F'), 'post/icon.svg': icon('#b3432b', 'P'), 'maps/icon.svg': icon('#1f6480', 'M'), 'wiki/icon.svg': icon('#555', 'W'), 'shop/icon.svg': icon('#84348a', 'S'), 'news/icon.svg': icon('#c07a12', 'N'),
  'field-notes/': page('Field notes on vines', text + '<a id=a href="/goats">Goats</a>'), 'field-notes/goats': page('Conservation grazing', text + '<a id=a href="/jelly">Jelly</a>'), 'field-notes/jelly': page('Kudzu blossom jelly', text), 'field-notes/clay': page('What red clay is made of', text),
  'post/': page('Inbox', text), 'maps/': page('Railway cuttings of Georgia', text), 'wiki/': page('Pueraria montana', text), 'news/': page('Morning paper', text), 'news/goats': page('City hires forty goats', text), 'shop/': page('Sign in', '<form action=/in method=post><input id=u name=user value=robin><input id=p type=password><button id=go style="font:inherit;padding:8px 18px">Sign in</button></form>'), 'shop/in': page('Basket shop', text),
});
const k = await start(undefined, { args: ['--ozone-override-screen-size=1280,800'] });
const shot = async name => { await wait(260); const png = await k.run(async () => { // the page and the interface are drawn apart; here they are laid over each other
  const win = globalThis.kudzu.front, one = async wc => (await wc.capturePage()).toPNG().toString('base64'), v = win.active?.view, page = v && !win.active.inner && !win.active.error ? { png: await one(v.webContents), ...v.getBounds() } : null;
  const { width, height } = win.ui.getBounds(), ui = await one(win.ui.webContents), top = !!win.overlay;
  return win.ui.webContents.executeJavaScript(`(async () => { const c = new OffscreenCanvas(${width}, ${height}), x = c.getContext('2d'), put = async (d, ...at) => x.drawImage(await createImageBitmap(new Blob([Uint8Array.from(atob(d), c => c.charCodeAt(0))])), ...at);
    const ui = ${JSON.stringify(ui)}, page = ${JSON.stringify(page)}; ${top ? '' : 'await put(ui, 0, 0);'} if (page) await put(page.png, page.x, page.y); ${top ? 'await put(ui, 0, 0);' : ''}
    const b = new Uint8Array(await (await c.convertToBlob()).arrayBuffer()); let s = ''; for (let i = 0; i < b.length; i += 9000) s += String.fromCharCode(...b.subarray(i, i + 9000)); return btoa(s); })()`);
}); writeFileSync(join(out, `${name}-${theme}.png`), Buffer.from(png, 'base64')); console.log(name); };
const go = (site, path = '/', elsewhere = true) => k.go(w.at(site, path), elsewhere), S = () => k.state();
try {
  await k.act('set', 'theme', theme);
  await go('post', '/', false); await go('news'); await go('news', '/goats'); await go('maps'); await go('wiki'); await go('shop', '/in').catch(() => {});
  let t = (await S()).tabs; await k.act('move', t[0].id, null, null, true); await k.act('move', t[3].id, null, null, true);
  t = (await S()).tabs; await k.act('group', t[2].id, -1); await k.act('group', t[3].id, 1); await k.run(() => { globalThis.kudzu.front.groups[0].name = 'Goats'; });
  await k.act('set', 'bookmarksBar', true); for (const [s, p] of [['field-notes', '/'], ['maps', '/'], ['wiki', '/']]) await k.run((_e, [t, u]) => globalThis.kudzu.store.addBookmark(1, t, u), [s === 'wiki' ? 'Pueraria montana' : s === 'maps' ? 'Railway cuttings' : 'Field notes', w.at(s, p)]);
  await go('field-notes'); await shot('page');
  await k.act('overlay', 'omni'); await wait(150); await k.key('g'); await k.key('o'); await k.key('a'); await wait(200); await shot('typing'); await k.act('overlay', null);
  await k.act('overlay', 'site'); await shot('site'); await k.act('overlay', null);
  await k.act('track'); await k.click('#a'); await k.at(w.at('field-notes', '/goats')); await k.click('#a', { button: 'middle' }); await k.act('back'); await k.at(w.at('field-notes', '/')); await go('field-notes', '/clay', false); await shot('trail');
  await go('shop'); await k.page('p.value = "x1!"'); await k.click('#go'); await k.at(w.at('shop', '/in')); await shot('offer'); await k.act('offer', true);
  for (const p of ['history', 'bookmarks', 'settings', 'passwords', 'extensions']) { await k.act('inner', p); await wait(200); await shot(p); }
  await k.act('new'); await wait(500); await shot('new-tab');
  await k.act('overlay', 'clear'); await shot('clear'); await k.act('overlay', null);
  await k.act('visit', 'http://localhost:9/'); await k.until('the error', () => globalThis.kudzu.front.state().current.error); await shot('error');
  if (theme === 'dark') { await k.run(() => { globalThis.kudzu.openWindow({ private: true }); }); await wait(600); await shot('private'); await go('news', '/', false); await shot('private-page'); }
} finally { await k.end(); w.stop(); }
