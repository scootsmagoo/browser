import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { start, wait, web } from './harness.mjs';

const big = 'style="display:block;height:44px"';
let k, w;
before(async () => {
  w = await web({
    '/': ({ url }) => `<title>${url.hostname}</title><link rel=icon href=/icon.svg><a id=a href="${url.searchParams.get('u') ?? '/a'}" ${big}>a</a><a id=blank target=_blank href="/b" ${big}>b</a><a id=noref target=_blank rel=noopener href="//other.localhost:${url.port}/b" ${big}>b</a><input id=i>`,
    '/mine': '<title>mine</title><script>onmouseup = e => { e.preventDefault(); document.title = "got " + e.button }</script>',
    '/trap': '<title>trap</title><script>setTimeout(() => { history.pushState(0, "", "/trap?1"); setTimeout(() => { location.href = "/b?2" }, 60) }, 60)</script>', '/a': '<title>a</title>', '/b': '<title>b</title>',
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

test('the mouse\'s back and forward buttons go back and forward, across sites, in the same tab', async () => {
  const two = w.at('two', '/a'), one = w.at('one', '/?u=' + encodeURIComponent(two));
  await fresh(one);
  await k.click('#a'); await k.at(two);
  assert.equal((await k.state()).tabs.length, 1, 'a click stays in its tab');
  await k.mouse('page', { x: 200, y: 200 }, { button: 'back' }); await k.at(one);
  await k.mouse('page', { x: 200, y: 200 }, { button: 'forward' }); await k.at(two);
  await k.mouse('ui', { x: 60, y: 400 }, { button: 'back' }); await k.at(one); // over the sidebar as well
  assert.equal((await k.state()).tabs.length, 1);
  assert.deepEqual([(await here()).canBack, (await here()).canForward], [true, true]);
  await k.mouse('page', { x: 200, y: 200 }, { button: 'back' }); // the new tab page is where it began
  await k.until('the start page', () => globalThis.kudzu.front.state().current.inner === 'start');
  await k.mouse('ui', { x: 900, y: 700 }, { button: 'forward' }); await k.at(one);
});
test('Back goes one page at a time, though nothing was clicked; a page that sends you on cannot hold you', async () => {
  await fresh(w.at('one', '/a')); for (const s of ['two', 'three', 'four']) await k.go(w.at(s, '/b'));
  for (const s of ['three', 'two']) { await k.mouse('page', { x: 200, y: 200 }, { button: 'back' }); await k.at(w.at(s, '/b')); }
  await k.mouse('page', { x: 200, y: 200 }, { button: 'forward' }); await k.at(w.at('three', '/b'));
  for (const back of [() => k.mouse('page', { x: 200, y: 200 }, { button: 'back' }), () => k.key('Left', 'alt')]) {
    await k.go(w.at('trap', '/trap')).catch(() => {}); await k.at(w.at('trap', '/b?2'));
    await back(); await k.at(w.at('three', '/b')); await wait(150); assert.equal((await here()).url, w.at('three', '/b'), 'one press, one step');
  }
  await k.go(w.at('game', '/mine')); await k.mouse('page', { x: 200, y: 200 }, { button: 'back' });
  await k.until('the page to have it', () => globalThis.kudzu.front.active.title === 'got 3'); await wait(150); assert.equal((await here()).url, w.at('game', '/mine'));
});
test('Alt with the arrows does the same, and the buttons in the bar', async () => {
  await fresh('/', w.at('site', '/a')); await k.go(w.at('two', '/b'));
  await k.key('Left', 'alt'); await k.at(w.at('site', '/a'));
  await k.key('Right', 'alt'); await k.at(w.at('two', '/b'));
  await k.press('#bar [aria-label^=Back]'); await k.at(w.at('site', '/a'));
  await k.press('#bar [aria-label^=Forward]'); await k.at(w.at('two', '/b'));
  await k.press('#bar [aria-label^=Back]', { button: 'right' });
  await k.until('the list of steps', () => globalThis.kudzu.menus.last.some(i => i.label === 'a')); await k.choose('a'); await k.at(w.at('site', '/a'));
});
test('a link for a new tab opens beside its page, and closing it returns there', async () => {
  await fresh('/', '/a'); await k.act('show', (await k.state()).tabs[0].id);
  await k.click('#blank'); await k.at(w.at('site', '/b'));
  assert.deepEqual(await paths(), ['/', '/b', '/a']);
  await k.key('w', 'control');
  await k.until('the page it came from', () => globalThis.kudzu.front.active.title === 'site.localhost');
});
test('Ctrl and the middle button open links behind the page, in order', async () => {
  await fresh('/');
  await k.click('#a', { button: 'middle' }); await k.until('a tab', () => globalThis.kudzu.front.tabs.length === 2);
  await k.click('#blank', { ctrl: true }); await k.until('another', () => globalThis.kudzu.front.tabs.length === 3 && globalThis.kudzu.front.tabs.every(t => t.url && !t.loading));
  assert.deepEqual(await paths(), ['/', '/a', '/b']);
  assert.equal((await here()).title, 'site.localhost', 'you stay where you are');
  assert.equal(await k.page('innerWidth > 300'), true);
  await k.click('#a', { ctrl: true, shift: true }); await k.until('one in front', () => globalThis.kudzu.front.active.title === 'a');
});
test('a page can talk to a tab or a pop-up it opened, and a closed one is gone', async () => {
  await fresh('/opener');
  for (const [button, windows] of [['#win', 1], ['#pop', 2]]) {
    await k.page('document.title = "opener"');
    await k.click(button);
    await k.until('the child', () => globalThis.kudzu.front.active.title === 'child' && !globalThis.kudzu.front.active.loading);
    assert.equal(await k.run(() => globalThis.kudzu.windows.size), windows);
    if (windows === 2) { const s = await k.state(); assert.equal(s.win.popup, true); assert.equal(s.win.side, 0); }
    await k.click('#say');
    await k.until('word from it', () => { const f = globalThis.kudzu.front; return f.tabs.length === 1 && f.active.title === 'heard'; });
  }
});
test('a pop-up nobody asked for is stopped, and can be allowed', async () => {
  await fresh('/auto');
  await k.until('the note', () => globalThis.kudzu.front.state().current.popupsBlocked === 1);
  assert.equal((await k.state()).tabs.length, 1);
  await k.press('#address .chip');
  await k.until('the pop-up', () => globalThis.kudzu.front.tabs.length === 2);
});
test('a closed tab comes back where it was, with its history', async () => {
  await fresh('/', '/a', '/b'); await k.act('show', (await k.state()).tabs[1].id); await k.go(w.at('two', '/b'));
  await k.act('close'); await wait(50);
  assert.deepEqual(await paths(), ['/', '/b']);
  await k.key('t', 'control', 'shift'); await k.at(w.at('two', '/b'));
  assert.deepEqual(await paths(), ['/', '/b', '/b']);
  await k.act('back'); await k.at(w.at('site', '/a'));
});
test('keys: new tab, next, last, by number', async () => {
  await fresh('/', '/a', '/b');
  await k.key('1', 'control'); await k.until('the first', () => globalThis.kudzu.front.active.title === 'site.localhost');
  await k.key('Tab', 'control'); await k.until('the next', () => globalThis.kudzu.front.active.title === 'a');
  await k.key('9', 'control'); await k.until('the last', () => globalThis.kudzu.front.active.title === 'b');
  await k.key('Tab', 'control'); await k.until('round again', () => globalThis.kudzu.front.active.title === 'site.localhost');
  await k.key('t', 'control'); await k.until('a new one', () => globalThis.kudzu.front.active.inner === 'start');
  assert.equal((await k.state()).tabs.length, 4);
});
