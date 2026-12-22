import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { start, wait, web } from './harness.mjs';

const big = 'style="display:block;height:44px"';
let k, w;
before(async () => {
  w = await web({
    '/': ({ url }) => `<title>${url.hostname}</title><link rel=icon href=/icon.svg><a id=a href="${url.searchParams.get('u') ?? '/a'}" ${big}>a</a><a id=blank target=_blank href="/b" ${big}>b</a><a id=noref target=_blank rel=noopener href="//other.localhost:${url.port}/b" ${big}>b</a><input id=i>`,
    '/a': '<title>a</title>', '/b': '<title>b</title>',
    '/icon.svg': { headers: { 'content-type': 'image/svg+xml' }, html: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="red"/></svg>' },
    '/opener': `<title>opener</title><button id=win ${big} onclick="w = window.open('/child')">w</button><button id=pop ${big} onclick="w = window.open('/child', 'x', 'width=420,height=320')">p</button><script>onmessage = e => document.title = e.data</script>`,
    '/child': `<title>child</title><button id=say ${big} onclick="opener.postMessage('heard', '*'); window.close()">x</button>`,
    '/auto': '<title>auto</title><script>open("/a")</script>',
    '/form': '<title>form</title><textarea id=t></textarea><div style="height:4000px"></div>',
    '/leave': `<title>leave</title><button id=b ${big}>b</button><script>onbeforeunload = e => e.preventDefault()</script>`,
  });
  k = await start();
});
after(async () => { await k?.end(); w?.stop(); });
const here = async () => (await k.state()).current;
const fresh = async (...paths) => { // only these tabs, in this order
  await k.run(async () => { const k = globalThis.kudzu; for (const w of [...k.windows].slice(1)) w.close(); const w = k.front; w.setOverlay(null); const old = [...w.tabs]; w.add(); for (const t of old) t.close(true); k.closed = []; });
  await k.until('the old tabs to go', () => globalThis.kudzu.front.tabs.length === 1);
  for (const [i, p] of paths.entries()) await k.go(p.startsWith('http') ? p : w.at('site', p), i > 0);
};
const paths = async () => (await k.urls()).map(u => u.replace(/^.*:\d+/, ''));

test('pinning, moving and grouping', async () => {
  await fresh('/', '/a', '/b');
  let [x, a, b] = (await k.state()).tabs;
  await k.act('tabMenu', b.id); await k.choose('Pin');
  assert.deepEqual(await paths(), ['/b', '/', '/a'], 'pinned tabs are first');
  await k.act('move', x.id, null, null, false);
  assert.deepEqual(await paths(), ['/b', '/a', '/']);
  await k.act('group', a.id, -1); const [{ id }] = (await k.state()).groups;
  await k.act('group', x.id, id);
  await k.act('show', x.id); await k.click('#blank'); await k.at(w.at('site', '/b'));
  let s = await k.state();
  assert.deepEqual(s.tabs.map(t => t.group), [null, id, id, id], 'a tab opened from a group joins it');
  await k.press('.group .head'); await k.until('it to fold', () => globalThis.kudzu.front.groups[0].folded);
  await k.drawn('document.querySelectorAll(".group .row").length === 1'); // folded, only the one in use shows
  await k.act('close', a.id); await k.act('close', x.id); await k.act('close', s.tabs.at(-1).id);
  s = await k.until('an empty group to go', () => { const s = globalThis.kudzu.front.state(); return !s.groups.length && s; });
  assert.equal(s.tabs.length, 1);
});
test('tabs move to a new window with their page as it was', async () => {
  await fresh('/', '/form');
  await k.page('t.value = "half a thought"');
  await k.act('tabMenu', (await here()).id); await k.choose('New window');
  await k.until('the window', () => globalThis.kudzu.windows.size === 2);
  assert.equal(await k.page('t.value'), 'half a thought');
  assert.deepEqual(await paths(), ['/form']);
});
test('a tab put to sleep wakes as it was left', async () => {
  await fresh('/form', '/a');
  const [form] = (await k.state()).tabs;
  await k.act('show', form.id); await wait(100);
  await k.click('#t'); await k.type('kept'); await k.page('scrollTo(0, 900)'); await wait(1400); // Chromium writes these down about a second later
  await k.act('show', (await k.state()).tabs[1].id);
  await k.run((_e, id) => [...globalThis.kudzu.tabs()].find(t => t.id === id).sleep(), form.id);
  assert.equal((await k.state()).tabs[0].awake, false);
  await k.act('show', form.id); await k.at(w.at('site', '/form')); await wait(200);
  assert.deepEqual(await k.page('[t.value, scrollY]'), ['kept', 900]);
});
test('the tab list: click, middle click, close button, icons', async () => {
  await fresh('/', '/a', '/b');
  const [x, a, b] = (await k.state()).tabs, row = t => `[data-tab="${t.id}"]`;
  await k.until('its icon', () => globalThis.kudzu.front.tabs[0].icon?.startsWith('data:image/svg'));
  await k.press(row(x) + ' .go'); await k.until('it', () => globalThis.kudzu.front.active.title === 'site.localhost');
  await k.until('the icon drawn', () => globalThis.kudzu.front.ui.webContents.executeJavaScript('document.querySelector(".row.here img")?.naturalWidth > 0'));
  await k.press(row(a) + ' .go', { button: 'middle' }); await k.until('one less', () => globalThis.kudzu.front.tabs.length === 2);
  await k.press(row(b) + ' .x'); await k.until('two less', () => globalThis.kudzu.front.tabs.length === 1);
  await k.press('#new'); await k.until('a new tab', () => globalThis.kudzu.front.active.inner === 'start');
});
test('a page with something unsaved is asked about first', async () => {
  await fresh('/a', '/leave');
  await k.click('#b');
  await k.run(({ dialog }) => { globalThis.asked = 0; dialog.showMessageBoxSync = () => { globalThis.asked++; return globalThis.asked > 1 ? 0 : 1; }; });
  await k.act('close'); await k.until('the question', () => globalThis.asked === 1); await wait(100);
  assert.equal((await k.state()).tabs.length, 2, 'staying stays');
  await k.act('close'); await k.until('it to close', () => globalThis.kudzu.front.tabs.length === 1);
});
test('everything open comes back after a restart, asleep but for the one in front', async () => {
  await fresh('/', '/a', '/b');
  const [x, a] = (await k.state()).tabs;
  await k.act('move', x.id, null, null, true); await k.act('group', a.id, -1); await k.act('show', a.id); await k.go(w.at('two', '/b'));
  const before = await k.state();
  await k.quit(); k = await start(k.profile);
  const s = await k.at(w.at('two', '/b'));
  const shape = s => s.tabs.map(t => [t.url, t.pinned, t.group, t.title]);
  assert.deepEqual(shape(s), shape(before)); assert.equal(s.groups.length, 1);
  assert.equal(s.tabs.filter(t => t.awake).length, 1);
  await k.mouse('page', { x: 200, y: 200 }, { button: 'back' }); await k.at(w.at('site', '/a'));
});
test('closing the last tab closes the window, and Kudzu with it', async () => {
  await fresh('/');
  const gone = k.app.waitForEvent('close', { timeout: 8000 });
  await k.act('close').catch(() => {});
  await gone;
  k = await start(k.profile);
  assert.deepEqual(await k.urls(), ['start']);
});
