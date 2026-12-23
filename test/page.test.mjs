import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkBytes, qr } from '../src/shared/qr.ts';
import { start, wait, web } from './harness.mjs';

let k, w, pdf;
before(async () => {
  w = await web({
    'light/': '<!doctype html><title>Light</title><style>body{margin:0;background:#fff;color:#111}</style><p>words', 'dark/': '<!doctype html><meta name=color-scheme content="light dark"><title>Dark</title><style>body{margin:0;background:#fff}@media (prefers-color-scheme:dark){body{background:#203040}}</style><p>words',
    'long/': '<!doctype html><title>Long: a "page"/x</title><style>body{margin:0}div{height:700px}#top{position:fixed;top:0;left:0;right:0;height:40px;background:#f00}#stick{position:sticky;top:0;height:30px;background:#ff0}#tall{height:100vh;background:#0ff}</style><header id=top></header><div style="background:#00f"></div><p id=stick style="margin:0"></p><section id=tall></section><div style="background:#0f0"></div><div style="background:#f0f"></div><div style="background:#123456"></div>',
    'print/': `<!doctype html><title>Leaflet</title>${[1, 2, 3].map(i => `<h1 style="break-before:page">Chapter ${i}</h1><p style="font-size:60px;margin:0"><a href="/next">onward and onward</a>`).join('')}`, 'print/next': '<title>next</title>next',
    'print/leaflet.pdf': () => ({ headers: { 'content-type': 'application/pdf' }, html: pdf }),
  });
  k = await start();
});
after(async () => { await k?.end(); w?.stop(); });
/** The colours down a column of a picture, as [first row, colour]. */
const column = (png, x = 5) => k.run(({ nativeImage }, [png, x]) => {
  const im = nativeImage.createFromBuffer(Buffer.from(png, 'base64')), { width, height } = im.getSize(), b = im.toBitmap(), out = [];
  for (let y = 0; y < height; y++) { const i = (y * width + x) * 4, c = [b[i + 2], b[i + 1], b[i]].map(v => v.toString(16).padStart(2, '0')).join(''); if (out.at(-1)?.[1] !== c) out.push([y, c]); }
  return { width, height, out };
}, [png, x]);
const shown = async () => { await wait(300); const png = await k.run(async () => (await globalThis.kudzu.front.active.wc.capturePage()).toPNG().toString('base64')); return (await column(png)).out[0][1]; };

test('QR codes: check bytes, format and version as the standard has them, and the codes a reader has read', () => {
  assert.deepEqual([...checkBytes(Uint8Array.of(32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236, 17, 236, 17), 10)], [196, 35, 39, 119, 235, 215, 231, 226, 93, 23]);
  const bits = (q, spots) => spots.map(([x, y]) => +q[y][x]).join(''), format = [[0, 8], [1, 8], [2, 8], [3, 8], [4, 8], [5, 8], [7, 8], [8, 8], [8, 7], [8, 5], [8, 4], [8, 3], [8, 2], [8, 1], [8, 0]];
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7].map(m => bits(qr('kudzu', m), format)), ['101010000010010', '101000100100101', '101111001111100', '101101101001011', '100010111111001', '100000011001110', '100111110010111', '100101010100000'], 'level M, each mask');
  const seven = qr('k'.repeat(120)), spots = []; for (let i = 17; i >= 0; i--) spots.push([Math.floor(i / 3), seven.length - 11 + i % 3]);
  assert.equal(seven.length, 45); assert.equal(bits(seven, spots), '000111110010010100');
  // One of each size, filled to the last byte. ZBar read every one of these back.
  const holds = [14, 26, 42, 62, 84, 106, 122, 152, 180, 213, 251, 287, 331, 362, 412, 450, 504, 560, 624, 666, 711, 779, 857, 911, 997, 1059, 1125, 1190, 1264, 1370, 1452, 1538, 1628, 1722, 1809, 1911, 1989, 2099, 2213, 2331];
  const all = holds.map(n => qr(('https://a.example/' + 'Kudzu climbs 0123 '.repeat(200)).slice(0, n)));
  assert.deepEqual(all.map(q => q.length), holds.map((_, i) => i * 4 + 21));
  assert.equal(createHash('sha256').update(all.map(q => q.map(r => r.map(Number).join('')).join('\n')).join('\n\n')).digest('hex'), '2d7368c62521689b7ee4ac604087cd21c8384f73fd7596ec85891fc9261877fc');
  assert.equal(qr('x'.repeat(2953)).length, 177); assert.equal(qr('x'.repeat(2954)), null);
});
test('light pages are darkened where that is wanted, and dark themes are left as they are', async () => {
  await k.go(w.at('light')); assert.equal(await shown(), 'ffffff');
  await k.act('page:dark', true); const dark = await shown(); assert.ok(parseInt(dark.slice(0, 2), 16) < 60, dark);
  await k.act('reload'); await wait(300); await k.at(w.at('light')); assert.equal(await shown(), dark);
  await k.go(w.at('dark')); assert.equal(await shown(), 'ffffff', 'another site is not');
  await k.run(() => globalThis.kudzu.set('darkPages', true)); assert.equal(await shown(), '203040', 'its own dark theme');
  await k.go(w.at('light')); await k.act('page:dark', false); assert.equal(await shown(), 'ffffff', 'one site set apart');
  assert.deepEqual(await k.run(() => globalThis.kudzu.store.all('select * from page_choices').map(r => ({ ...r }))), [{ site: 'light.localhost', dark: 0 }]);
  await k.run(() => globalThis.kudzu.set('darkPages', false));
});
test('the whole page is one picture, with what stays put on it only once', async () => {
  await k.go(w.at('long')); await k.page('scrollTo(0, 333); document.getElementById("top").style.color = "blue"; 0');
  const view = await k.page('innerHeight'), before = await k.page('document.documentElement.outerHTML'); // which holds every style attribute
  await k.act('page:picture', 'whole');
  assert.equal((await k.state()).overlay, 'picture');
  await k.run((_e, d) => globalThis.kudzu.set('downloads', d), join(k.profile, 'out'));
  const path = await k.act('page:savePicture'), got = await column(readFileSync(path).toString('base64'));
  assert.equal(path, join(k.profile, 'out', 'Long a page x.png'));
  const y = [700, 730, 730 + view, 1430 + view, 2130 + view];
  assert.deepEqual(got.out, [[0, 'ff0000'], [40, '0000ff'], [y[0], 'ffff00'], [y[1], '00ffff'], [y[2], '00ff00'], [y[3], 'ff00ff'], [y[4], '123456']]);
  assert.equal(got.height, 2830 + view); assert.equal(got.width, await k.page('document.documentElement.clientWidth'));
  assert.equal(await k.page('scrollY'), 333); assert.equal(await k.page('document.documentElement.outerHTML'), before, 'the page is as it was');
  assert.equal(await k.act('page:savePicture'), join(k.profile, 'out', 'Long a page x (1).png'), 'nothing is written over');
  assert.equal(await k.act('page:copyPicture'), true);
  await k.act('overlay', null); assert.equal(await k.act('page:shot'), null, 'and let go when it is closed');
  await k.act('page:picture', 'area', { x: 10, y: 60, width: 200, height: 100 }); const s = await k.act('page:shot'); assert.deepEqual([s.width, s.height], [200, 100]); await k.act('overlay', null);
  assert.equal(await k.act('page:picture', 'area', { x: 1e9, y: 'x', width: -5, height: 5 }), null);
});
test('zoom goes by steps, for the site, and is there after a restart', async () => {
  await k.go(w.at('light'));
  const zoom = async by => { await k.run((_e, by) => globalThis.kudzu.front.zoom(by), by); return (await k.state()).current.zoom; };
  assert.deepEqual([await zoom(1), await zoom(1), await zoom(-1), await zoom(0), await zoom(-1), await zoom(0), await zoom(1)], [110, 125, 110, 100, 90, 100, 110]);
  await k.go(w.at('dark')); assert.equal((await k.state()).current.zoom, 100);
  await k.quit(); k = await start(k.profile);
  await k.go(w.at('light')); await k.until('the zoom', () => globalThis.kudzu.front.state().current.zoom === 110); await zoom(0);
});
test('a PDF is shown, searched, enlarged, saved as it is, and its links lead on', async () => {
  await k.go(w.at('print')); pdf = Buffer.from(await k.run(async () => (await globalThis.kudzu.front.active.wc.printToPDF({})).toString('base64')), 'base64');
  const view = async () => { await k.go(w.at('print', '/leaflet.pdf')); await k.until('the viewer', () => { const { page, front } = globalThis.kudzu; return page.pdf(front.active)?.executeJavaScript('document.querySelector("pdf-viewer")?.viewport?.contentSize?.height > 100'); }, null, 10000); };
  await view();
  const zoomed = () => k.run(() => { const { page, front } = globalThis.kudzu; return page.pdf(front.active).executeJavaScript('document.querySelector("pdf-viewer").viewport.getZoom()'); });
  await k.run(() => globalThis.kudzu.front.zoom(0)); const one = await zoomed(); await k.run(() => globalThis.kudzu.front.zoom(1)); assert.ok(await zoomed() > one);
  await k.go(w.at('print')); assert.equal((await k.state()).current.zoom, 100, 'the site’s own pages stay as they were');
  await view();
  const found = await k.until('words in it', () => new Promise(r => { const wc = globalThis.kudzu.front.active.wc, on = (_e, f) => { if (f.finalUpdate) { wc.off('found-in-page', on); r(f.matches); } }; wc.on('found-in-page', on); wc.findInPage('Chapter'); setTimeout(() => r(0), 500); }), null, 8000); assert.equal(found, 3);
  await k.run(({ dialog }, to) => { dialog.showSaveDialogSync = () => to; }, join(k.profile, 'saved.pdf'));
  await k.run(() => globalThis.kudzu.savePage(globalThis.kudzu.front.active)); await k.until('the file', () => globalThis.kudzu.front.state().downloads.some(d => d.path.endsWith('saved.pdf') && d.state === 'done'));
  assert.deepEqual(readFileSync(join(k.profile, 'saved.pdf')), pdf);
  await k.mouse('page', { x: 480, y: 190 }); await k.at(w.at('print', '/next'));
});
test('a private window writes none of it down', async () => {
  const rows = () => k.run(() => ['page_choices', 'downloads'].map(t => globalThis.kudzu.store.one(`select count(*) n from ${t}`).n)), was = await rows();
  await k.key('n', 'control', 'shift'); await k.until('a private window', () => globalThis.kudzu.front.private);
  await k.go(w.at('light')); await k.act('page:dark', true); assert.notEqual(await shown(), 'ffffff');
  await k.act('page:picture', 'seen'); await k.act('page:savePicture');
  assert.deepEqual(await rows(), was); assert.ok(!existsSync(join(k.profile, 'translate')));
  await k.act('closeWindow').catch(() => {}); await k.run(() => { const p = [...globalThis.kudzu.windows].find(x => x.private); p?.base.close(); });
  await k.until('the window to close', () => !globalThis.kudzu.front.private); await k.go(w.at('light')); assert.equal(await shown(), 'ffffff', 'and it is forgotten with it');
});
