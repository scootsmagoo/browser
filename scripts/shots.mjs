// Pictures of Kudzu, taken off screen: node scripts/shots.mjs [scene...]  ->  shots/*.png
import { mkdirSync, writeFileSync } from 'node:fs';
import { start, wait, web } from '../test/harness.mjs';
mkdirSync('shots', { recursive: true });

async function shoot(k, name) {
  await wait(700);
  // The interface and the page are separate surfaces; a hidden canvas in the interface lays one over the other.
  const s = await k.run(async () => {
    const b = globalThis.browser, pane = b.current.pane, [, , w, h] = Object.values(b.ui.getBounds());
    const png = async v => 'data:image/png;base64,' + (await v.webContents.capturePage()).toPNG().toString('base64');
    return { w, h, ui: await png(b.ui), page: pane && !b.current.error ? await png(pane.view) : null, at: pane?.view.getBounds(), over: !!b.overlay };
  });
  const out = await k.ui(`(async () => { const s = ${JSON.stringify(s)}; const cv = new OffscreenCanvas(s.w, s.h), c = cv.getContext('2d');
    const put = async (src, x, y, w, h) => { const i = new Image(); i.src = src; await i.decode(); c.drawImage(i, x, y, w, h); };
    const ui = () => put(s.ui, 0, 0, s.w, s.h), page = () => s.page && put(s.page, s.at.x, s.at.y, s.at.width, s.at.height);
    if (s.over) { await page(); await ui(); } else { await ui(); await page(); }
    const b = new Uint8Array(await (await cv.convertToBlob()).arrayBuffer()); let t = ''; for (let i = 0; i < b.length; i += 32768) t += String.fromCharCode(...b.subarray(i, i + 32768)); return btoa(t); })()`);
  writeFileSync(`shots/${name}.png`, Buffer.from(out, 'base64'));
  console.log('shots/' + name + '.png');
}
const theme = (k, t) => k.run(({ nativeTheme }, t) => { nativeTheme.themeSource = t; }, t);
const hour = (k, h) => k.ui(`Date.prototype.getHours = () => ${Math.floor(h)}; Date.prototype.getMinutes = () => ${(h % 1) * 60}; dispatchEvent(new Event('resize'))`);

const scenes = {
  async garden() {
    const k = await start(undefined, { args: ['--demo'] });
    await k.act('plant'); await theme(k, 'light'); await wait(1200);
    for (const [name, h] of [['noon', 13], ['dusk', 18.6]]) { await hour(k, h); await shoot(k, 'garden-' + name); }
    await theme(k, 'dark'); await hour(k, 22); await shoot(k, 'garden-night');
    await k.end();
  },
  async empty() { const k = await start(); await theme(k, 'light'); await hour(k, 9); await shoot(k, 'empty'); await k.end(); },
  async web() { // the live web, with the real filter lists
    const w = await web({ '/': `<title>Tracked</title><h1>Tracked</h1>${['www.google-analytics.com/analytics.js', 'securepubads.g.doubleclick.net/tag/js/gpt.js', 'connect.facebook.net/en_US/fbevents.js', 'cdn.jsdelivr.net/npm/lodash@4/lodash.min.js'].map(u => `<script src="https://${u}"></script>`).join('')}` });
    const k = await start(undefined, { args: ['--demo'], env: { KUDZU_NO_SHIELD: '' } });
    await theme(k, 'light');
    await k.until('the filter lists', () => !!globalThis.browser.shield.engine, null, 20000);
    await k.act('open', 'https://en.wikipedia.org/wiki/Kudzu', true);
    await k.until('wikipedia', () => { const c = globalThis.browser.state().current; return c.title.startsWith('Kudzu') && !c.loading; }, null, 20000);
    await k.until('it to be remembered', () => globalThis.browser.state().current.remembered);
    await shoot(k, 'wikipedia');
    await k.act('track'); await shoot(k, 'trail');
    await k.act('overlay', 'jar'); await shoot(k, 'jar'); await k.act('overlay', null);
    await k.go(w.at('paper'), true); await wait(500);
    console.log('ledger', JSON.stringify((await k.state()).current.ledger.map(r => [r.site, r.requests, r.blocked])));
    await k.act('overlay', 'ledger'); await shoot(k, 'ledger');
    await k.act('overlay', null); await k.act('overlay', 'palette'); await wait(200);
    await k.ui(`(() => { const f = document.querySelector('.palette input'); f.value = 'goats eat kudzu'; f.dispatchEvent(new Event('input')); })()`);
    await shoot(k, 'palette');
    await theme(k, 'dark'); await shoot(k, 'palette-dark');
    console.log('ua', await k.page('navigator.userAgent'));
    await k.end(); w.stop();
  },
  async login() {
    const w = await web({ '/': '<title>Sign in</title><form method=post action=/in><input name=user autocomplete=username value=murphy><input name=pass type=password value=hunter2><button id=go style="width:80px;height:30px">Go</button></form>', '/in': '<title>Your account</title><body style="font:16px sans-serif;padding:40px"><h1>Welcome back</h1>' });
    const k = await start(); await theme(k, 'light');
    await k.go(w.at('potteryshop'), true); await k.click('#go'); await k.at(w.at('potteryshop', '/in')); await shoot(k, 'offer');
    await k.act('offer', true); await k.act('overlay', 'vault'); await wait(200); await shoot(k, 'vault');
    await k.end(); w.stop();
  },
};
const names = process.argv.slice(2);
const results = await Promise.allSettled((names.length ? names : Object.keys(scenes)).map(n => scenes[n]().catch(e => { throw new Error(n + ': ' + e.message); })));
for (const r of results) if (r.status === 'rejected') { console.error(r.reason.message.slice(0, 900)); process.exitCode = 1; }
process.exit();
