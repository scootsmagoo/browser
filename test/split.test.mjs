import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { start, wait, web } from './harness.mjs';

const big = 'style="display:block;height:44px;width:200px"';
let k, w;
before(async () => {
  w = await web({
    '/a': `<title>a</title><a id=l ${big} href="/b">b</a><button id=n ${big} onclick="document.title = 'pressed'">n</button>`, '/b': `<title>b</title><button id=n ${big} onclick="document.title = 'pressed'">n</button><p>marsupial</p>`, '/c': '<title>c</title>',
    '/ask': '<title>ask</title><script>addEventListener("load", () => navigator.geolocation.getCurrentPosition(() => {}, () => { document.title = "refused" }))</script>',
    '/say': '<title>say</title><script>addEventListener("load", () => { document.title = String(prompt("your name")) })</script>',
    '/out': '<title>out</title><script>addEventListener("load", () => setTimeout(() => window.close(), 200))</script>',
  });
  k = await start();
});
after(async () => { await k?.end(); w?.stop(); });
const fresh = async (...paths) => {
  await k.run(async () => { const k = globalThis.kudzu; for (const w of [...k.windows].slice(1)) w.close(); const w = k.front; w.setOverlay(null); const old = [...w.tabs]; w.add(); for (const t of old) t.close(true); });
  await k.until('the old tabs to go', () => globalThis.kudzu.front.tabs.length === 1);
  for (const [i, p] of paths.entries()) await k.go(w.at('site', p), i > 0);
  return (await k.state()).tabs.map(t => t.id);
};
const path = u => u.replace(/^.*:\d+/, '');
const now = async () => { const s = await k.state(), of = id => path(s.tabs.find(t => t.id === id)?.url ?? ''); return { here: path(s.current.url), pair: s.split && [of(s.split.left), of(s.split.right)], tabs: s.tabs.map(t => path(t.url) || t.inner) }; };
const views = () => k.run(() => { const w = globalThis.kudzu.front; return w.tabs.filter(t => t.view?.getVisible()).map(t => ({ title: t.title, ...t.view.getBounds() })).sort((a, b) => a.x - b.x); });
/** The left button on a page that need not be the active one. */
const clickIn = (id, sel) => k.run(async (_e, [id, sel]) => {
  const { wc } = globalThis.kudzu.front.tabs.find(t => t.id === id), p = await wc.executeJavaScript(`new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => { const b = document.querySelector('${sel}').getBoundingClientRect(); r({ x: Math.round(b.x + 9), y: Math.round(b.y + 9) }) })))`);
  for (const type of ['mouseDown', 'mouseUp']) wc.sendInputEvent({ type, button: 'left', clickCount: 1, ...p });
}, [id, sel]);
const beside = async (a, b) => { await k.act('show', a); await k.run((_e, [a, b]) => { const w = globalThis.kudzu.front, t = id => w.tabs.find(t => t.id === id); w.join(t(a), t(b)); w.show(t(a)); }, [a, b]); };

test('two tabs side by side: both are seen, and a click in one makes it the one in use', async () => {
  const [a, b, c] = await fresh('/a', '/b', '/c');
  await k.act('show', a); await k.act('tabMenu', b); await k.choose('Open beside this page');
  assert.deepEqual(await now(), { here: '/a', pair: ['/a', '/b'], tabs: ['/a', '/b', '/c'] });
  const [l, r] = await views();
  assert.deepEqual([l.title, r.title], ['a', 'b']); assert.ok(l.x + l.width < r.x && Math.abs(l.width - r.width) <= 1, 'halves that do not touch');
  await k.drawn(`document.querySelectorAll('.duo .row').length === 2 && document.querySelector('.half.left').classList.contains('on')`);
  await clickIn(b, '#n');
  await k.until('the click to land', () => globalThis.kudzu.front.active.title === 'pressed');
  assert.equal((await now()).here, '/b', 'and one click is enough');
  await k.act('show', c); assert.equal((await now()).pair, null); assert.equal((await views()).length, 1);
  await k.act('show', b); assert.deepEqual((await now()).pair, ['/a', '/b'], 'still together when gone back to');
});
test('zoom, find and the address are those of the side in use', async () => {
  const [a, b] = await fresh('/a', '/b');
  await beside(a, b);
  await k.key('=', 'control'); await k.until('the zoom', () => globalThis.kudzu.front.active.wc.getZoomLevel() > 0);
  await k.act('visit', w.at('other', '/c'), false); await k.at(w.at('other', '/c'));
  assert.deepEqual(await now(), { here: '/c', pair: ['/c', '/b'], tabs: ['/c', '/b'] });
  await k.key('f', 'control'); await k.until('the find bar', () => globalThis.kudzu.front.finding);
  await k.run((_e, b) => { const w = globalThis.kudzu.front; w.turnTo(w.tabs.find(t => t.id === b)); }, b);
  await k.run(() => new Promise(r => { const w = globalThis.kudzu.front; w.active.wc.once('found-in-page', (_e, x) => r(x.matches)); w.find('marsupial'); })).then(n => assert.equal(n, 1));
  await k.act('find', null);
});
test('the width is dragged within limits, and a side can be taken away', async () => {
  const [a, b] = await fresh('/a', '/b');
  await beside(a, b);
  await k.act('tabs:share', 0.95); assert.equal((await k.state()).split.share, 0.8);
  const [l, r] = await views(); assert.ok(l.width > 3.9 * r.width);
  await k.act('tabs:share', 'x'); assert.equal((await k.state()).split.share, 0.8);
  await k.act('close', a);
  await k.until('it to go', () => globalThis.kudzu.front.tabs.length === 1);
  assert.deepEqual(await now(), { here: '/b', pair: null, tabs: ['/b'] }); assert.equal((await views()).length, 1);
});
test('what the other side asks is asked, and answered there', async () => {
  const [a, b] = await fresh('/a', '/b');
  await beside(a, b);
  await k.run((_e, [id, url]) => globalThis.kudzu.front.tabs.find(t => t.id === id).go(url), [b, w.at('site', '/ask')]);
  await k.drawn(`!!document.querySelector('#notice')?.innerText.trim() || /location/i.test(document.body.innerText)`);
  assert.equal((await now()).here, '/a');
  await k.run((_e, b) => globalThis.kudzu.front.tabs.find(t => t.id === b).wc.executeJavaScript('window.focus(); document.body.tabIndex = 0; document.body.focus()', false), b); await wait(150);
  assert.equal((await now()).here, '/a', 'a page does not come forward by itself');
  await k.act('answer', false);
  await k.until('the answer', (_e, b) => globalThis.kudzu.front.tabs.find(t => t.id === b).title === 'refused', b);
});
test('a page that fills the screen has it alone, from either side and from a peek', async () => {
  const [a, b] = await fresh('/a', '/b');
  await beside(a, b);
  const fill = which => k.run((_e, which) => { const w = globalThis.kudzu.front, t = which ? w.tabs.find(t => t.id === which) : w.peek; return t.wc.executeJavaScript('document.documentElement.requestFullscreen().then(() => 1)', true); }, which), alone = title => k.until('all of the window', (_e, title) => { const w = globalThis.kudzu.front, v = [...w.tabs, w.peek].find(t => t?.title === title)?.view, b = v?.getBounds(); return b && b.x === 0 && b.y === 0 && b.width === w.base.getContentBounds().width && w.root.children.at(-1) === v; }, title);
  await fill(b); await alone('b'); assert.equal((await now()).here, '/b');
  await k.run(() => globalThis.kudzu.front.active.wc.executeJavaScript('document.exitFullscreen()')); await k.until('the pair again', () => { const w = globalThis.kudzu.front; return w.tabs.every(t => t.view.getVisible() && t.view.getBounds().y > 40); });
  await k.run((_e, url) => { const w = globalThis.kudzu.front; w.peekAt(url, w.active); }, w.at('site', '/c')); await k.until('the peek', () => globalThis.kudzu.front.peek?.title === 'c');
  await fill(); await alone('c');
  await k.act('overlay', null);
  await k.until('the pair again', () => { const w = globalThis.kudzu.front; return w.tabs.every(t => t.view.getVisible() && t.view.getBounds().y > 40); });
});
test('two side by side move together, to another place and another window', async () => {
  const [a, b, c] = await fresh('/a', '/b', '/c');
  await beside(a, b);
  await k.act('move', a, null, null, false); assert.deepEqual((await now()).tabs, ['/c', '/a', '/b']);
  await k.act('move', c, b, null, false); assert.deepEqual((await now()).tabs, ['/c', '/a', '/b'], 'nothing comes between them');
  await k.act('group', b, -1); assert.deepEqual((await k.state()).tabs.map(t => t.group !== null), [false, true, true]);
  await k.act('tabMenu', a); await k.choose('New window');
  await k.until('the window', () => globalThis.kudzu.windows.size === 2);
  assert.deepEqual(await now(), { here: '/a', pair: ['/a', '/b'], tabs: ['/a', '/b'] });
});
test('a link opens beside its page, and the pair is there after a restart', async () => {
  const [a] = await fresh('/a');
  await k.run((_e, [a, url]) => { const w = globalThis.kudzu.front; w.openBeside(w.tabs.find(t => t.id === a), url); }, [a, w.at('site', '/b')]);
  await k.at(w.at('site', '/b')); await k.act('tabs:share', 0.6);
  assert.deepEqual((await now()).pair, ['/a', '/b']);
  await k.run(() => globalThis.kudzu.quit()).catch(() => {}); await k.quit().catch(() => {});
  k = await start(k.profile);
  await k.until('both', () => globalThis.kudzu.front.state().split && globalThis.kudzu.front.tabs.every(t => t.wc && !t.loading));
  assert.deepEqual(await now(), { here: '/b', pair: ['/a', '/b'], tabs: ['/a', '/b'] }); assert.equal((await k.state()).split.share, 0.6);
  assert.equal((await views()).length, 2);
});

test('a link can be peeked at, and kept or dismissed', async () => {
  const [a] = await fresh('/a');
  const peek = async p => { await k.run((_e, [url]) => { const w = globalThis.kudzu.front; w.peekAt(url, w.active); }, [w.at('site', p)]); await k.until('the page', () => { const p = globalThis.kudzu.front.peek; return !p || p.wc && !p.loading; }); };
  await peek('/b');
  await k.drawn(`/Open as a tab/.test(document.querySelector('.peek')?.innerText)`);
  assert.deepEqual((await now()).tabs, ['/a'], 'not a tab');
  await k.run(() => { const { wc } = globalThis.kudzu.front.peek; wc.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' }); });
  await k.until('it to go', () => !globalThis.kudzu.front.peek && !globalThis.kudzu.front.overlay && globalThis.kudzu.front.root.children.length === 2);
  await peek('/b'); await k.run(() => { globalThis.mark = globalThis.kudzu.front.peek.wc.id; });
  await k.act('tabs:keepPeek');
  assert.deepEqual((await now()), { here: '/b', pair: null, tabs: ['/a', '/b'] });
  assert.ok(await k.run(() => globalThis.kudzu.front.active.wc.id === globalThis.mark), 'the same page, not loaded again');
  await k.act('show', a);
  await peek('/ask'); await k.until('no', () => globalThis.kudzu.front.peek.title === 'refused');
  await peek('/say'); await k.until('nothing typed', () => globalThis.kudzu.front.peek.title === 'null');
  await peek('/out'); await wait(500); // a page may not close what it did not open
  await k.act('show', a); assert.equal(await k.run(() => globalThis.kudzu.front.peek), null);
});
