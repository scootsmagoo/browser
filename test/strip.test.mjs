import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { start, wait, web } from './harness.mjs';

let k, w;
before(async () => {
  const page = t => `<title>${t}</title><textarea id=t></textarea>`;
  w = await web({ '/a': page('a'), '/b': page('b'), '/c': page('c'), '/d': page('d'),
    '/tone': `<title>tone</title><audio id=a loop></audio><script>
      const n = 8000 * 2, b = new DataView(new ArrayBuffer(44 + n)), s = (o, t) => [...t].forEach((c, i) => b.setUint8(o + i, c.charCodeAt(0)));
      s(0, 'RIFF'); b.setUint32(4, 36 + n, true); s(8, 'WAVEfmt '); b.setUint32(16, 16, true); b.setUint16(20, 1, true); b.setUint16(22, 1, true); b.setUint32(24, 8000, true); b.setUint32(28, 8000, true); b.setUint16(32, 1, true); b.setUint16(34, 8, true); s(36, 'data'); b.setUint32(40, n, true);
      for (let i = 0; i < n; i++) b.setUint8(44 + i, 128 + 60 * Math.sin(i / 3)); a.src = URL.createObjectURL(new Blob([b.buffer], { type: 'audio/wav' }));</script>` });
  k = await start();
});
after(async () => { await k?.end(); w?.stop(); });
const fresh = async (...paths) => {
  await k.run(async () => { const k = globalThis.kudzu; for (const w of [...k.windows].slice(1)) w.close(); const w = k.front; w.setOverlay(null); const old = [...w.tabs]; w.add(); for (const t of old) t.close(true); });
  await k.until('the old tabs to go', () => globalThis.kudzu.front.tabs.length === 1);
  for (const [i, p] of paths.entries()) await k.go(w.at('site', p), i > 0);
  await k.run(() => globalThis.kudzu.closedTabs.clear());
  return (await k.state()).tabs.map(t => t.id);
};
const path = u => u.replace(/^.*:\d+/, ''), paths = async () => (await k.urls()).map(path), here = async () => path((await k.state()).current.url);
const chosen = async () => (await k.state()).tabs.filter(t => t.chosen).map(t => path(t.url));
const row = id => `.row[data-tab="${id}"] .go`;
const rowsAre = n => k.drawn(`document.querySelectorAll('#tabs .row').length === ${n}`);
const at = n => k.until(`${n} tabs`, (_e, n) => globalThis.kudzu.front.tabs.length === n, n);

test('Ctrl and Shift choose several, and the menu acts on them all', async () => {
  const [a, b, c, d] = await fresh('/a', '/b', '/c', '/d');
  await rowsAre(4);
  await k.press(row(b), { ctrl: true }); await k.until('two', () => globalThis.kudzu.front.chosen.size === 2);
  assert.deepEqual(await chosen(), ['/b', '/d']); assert.equal(await here(), '/b', 'the last one clicked is shown');
  await k.press(row(b), { ctrl: true }); await k.until('one', () => !globalThis.kudzu.front.chosen.size);
  assert.equal(await here(), '/d', 'taken out again');
  await k.press(row(a)); await k.until('a', (_e, a) => globalThis.kudzu.front.active.id === a, a);
  await k.press(row(c), { shift: true }); await k.until('three', () => globalThis.kudzu.front.chosen.size === 3);
  assert.deepEqual(await chosen(), ['/a', '/b', '/c']);
  await k.drawn(`document.querySelectorAll('.row.chosen').length === 3`);
  await k.act('tabMenu', b); await k.choose('Pin 3 tabs');
  assert.deepEqual((await k.state()).tabs.map(t => t.pinned), [true, true, true, false]);
  await k.act('show', d); assert.deepEqual(await chosen(), [], 'a plain click ends it');
});
test('Ctrl+W closes all that are chosen; the one shown next is not one of them', async () => {
  const [a, b, c] = await fresh('/a', '/b', '/c', '/d');
  await k.act('show', b); await k.act('tabs:choose', c, 'toggle'); await k.act('tabs:choose', a, 'toggle');
  await k.key('w', 'control'); await at(1);
  assert.equal(await here(), '/d'); assert.deepEqual(await paths(), ['/d']);
  for (let i = 0; i < 3; i++) await k.act('tabs:reopen');
  assert.deepEqual((await paths()).toSorted(), ['/a', '/b', '/c', '/d']);
});
test('several are dragged together, and to another window with their pages as they were', async () => {
  const [a, b, c, d] = await fresh('/a', '/b', '/c', '/d');
  await k.act('show', a); await k.page('t.value = "half a thought"'); await k.act('tabs:choose', c, 'toggle');
  await k.act('tabs:drag', a, null); await k.act('tabs:drop', d, true, null, false);
  assert.deepEqual(await paths(), ['/b', '/d', '/a', '/c']);
  await k.act('tabs:drag', a, null); await k.act('tabs:dragEnd', true);
  await k.until('the window', () => globalThis.kudzu.windows.size === 2);
  assert.deepEqual(await k.run(() => [...globalThis.kudzu.windows].map(w => w.tabs.length)), [2, 2]);
  const value = await k.run((_e, a) => [...globalThis.kudzu.tabs()].find(t => t.id === a).wc.executeJavaScript('t.value'), a);
  assert.equal(value, 'half a thought');
  assert.ok(await k.run(() => [...globalThis.kudzu.windows].every(w => w.ui.webContents && !w.overlay)));
  void b;
});
test('a whole group goes over by its name; nothing crosses between private and not', async () => {
  const [a, b] = await fresh('/a', '/b', '/c');
  await k.act('group', a, -1); const [{ id }] = (await k.state()).groups; await k.act('group', b, id); await k.act('tabs:rename', id, '  Trip  ');
  const got = await k.run(async (_e, [a, id]) => {
    const k = globalThis.kudzu, one = k.front, two = k.openWindow({ empty: true }), secret = k.openWindow({ private: true }); two.add();
    await k.act(one, 'tabs:drag', [a, id]); await k.act(secret, 'tabs:drop', [null, false, null, false]);
    const crossed = secret.tabs.length;
    await k.act(two, 'tabs:drop', [null, false, null, false]);
    return { crossed, name: two.groups.map(g => g.name), n: two.tabs.filter(t => t.group === two.groups[0]?.id).length, left: one.tabs.length, groups: one.groups.length };
  }, [a, id]);
  assert.deepEqual(got, { crossed: 1, name: ['Trip'], n: 2, left: 1, groups: 0 });
});
test('a group is named where it stands', async () => {
  const [a] = await fresh('/a', '/b');
  await k.act('tabMenu', a); await k.choose('New group');
  await k.drawn(`document.activeElement?.matches('.naming input')`);
  await k.run(() => { const wc = globalThis.kudzu.front.ui.webContents; for (const c of 'Ferns') wc.sendInputEvent({ type: 'char', keyCode: c }); for (const type of ['keyDown', 'keyUp']) wc.sendInputEvent({ type, keyCode: 'Return' }); });
  await k.until('the name', () => globalThis.kudzu.front.groups[0]?.name === 'Ferns');
  await k.drawn(`document.querySelector('.group .head b')?.textContent === 'Ferns'`);
});
test('closing with the mouse: the next tab comes under the pointer', async () => {
  const [a, b, c] = await fresh('/a', '/b', '/c', '/d'); void a;
  await rowsAre(4);
  const spot = id => k.ui(`(() => { const b = document.querySelector('.row[data-tab="${id}"]').getBoundingClientRect(); return [b.x, b.y, b.width]; })()`);
  const was = await spot(b);
  await k.press(`.row[data-tab="${b}"] .x`); await rowsAre(3); await wait(250);
  assert.deepEqual(await spot(c), was);
});
test('the middle button opens a tab on empty space, and closes one', async () => {
  const [, b] = await fresh('/a', '/b');
  await rowsAre(2);
  await k.press(row(b), { button: 'middle' }); await at(1);
  const p = await k.ui(`(() => { const b = document.getElementById('tabs').getBoundingClientRect(); return { x: Math.round(b.x + 60), y: Math.round(b.bottom - 8) }; })()`);
  await k.mouse('ui', p, { button: 'middle' }); await at(2);
});
test('recently closed: windows too, after a restart, never private, and not what was forgotten', async () => {
  const [a, b] = await fresh('/a', '/b', '/c');
  await k.act('close', a); await k.act('close', b); await at(1);
  await k.run((_e, url) => { const w = globalThis.kudzu.openWindow({ url, private: true }); globalThis.secret = w; }, w.at('hidden', '/a'));
  await k.until('it', () => globalThis.secret.active.url && !globalThis.secret.active.loading);
  await k.run(() => { globalThis.secret.close(); });
  await k.run((_e, urls) => { const w = globalThis.kudzu.openWindow({ url: urls[0] }); w.open(urls[1]); globalThis.other = w; }, [w.at('far', '/a'), w.at('far', '/b')]);
  await k.until('both', () => globalThis.other.tabs.every(t => t.url && !t.loading)); await k.run(() => { globalThis.other.close(); });
  await k.until('one window', () => globalThis.kudzu.windows.size === 1);
  const list = () => k.act('tabs:closed');
  assert.deepEqual((await list()).map(c => [c.tabs, c.title]), [[2, 'a, b'], [0, 'b'], [0, 'a']]);
  await k.run(() => globalThis.kudzu.quit()).catch(() => {}); await k.quit().catch(() => {});
  k = await start(k.profile);
  assert.deepEqual((await list()).map(c => c.title), ['a, b', 'b', 'a']);
  await k.act('inner', 'history'); await k.drawn(`/Recently closed/i.test(document.body.innerText) && /a, b/.test(document.body.innerText)`);
  await k.act('tabs:reopen', (await list())[2].id);
  await k.until('it', url => true); assert.equal(await here(), '/a'); assert.equal((await list()).length, 2);
  await k.key('t', 'control', 'shift'); await k.until('the window', () => globalThis.kudzu.windows.size === 2);
  assert.deepEqual(await k.run(() => [...globalThis.kudzu.windows].at(-1).tabs.map(t => t.shown.replace(/^.*:\d+/, ''))), ['/a', '/b']);
  await k.run(() => globalThis.kudzu.closedTabs.forgetSite('site.localhost'));
  assert.equal((await list()).length, 0);
  assert.equal(await k.run(() => globalThis.kudzu.store.one('select count(*) n from closed').n), 0);
});
test('what plays elsewhere has a row, and only then', async () => {
  const [a, tone] = await fresh('/a', '/tone');
  await k.run((_e, id) => globalThis.kudzu.front.tabs.find(t => t.id === id).wc.executeJavaScript('a.play()', true), tone);
  await k.until('sound', () => globalThis.kudzu.front.active.audible, undefined, 8000); await wait(1700);
  assert.equal((await k.state()).media, null, 'not for the page in front');
  await k.act('show', a);
  assert.deepEqual((({ id, playing, video }) => ({ id, playing, video }))((await k.state()).media), { id: tone, playing: true, video: false });
  const paused = () => k.run((_e, id) => globalThis.kudzu.front.tabs.find(t => t.id === id).wc.executeJavaScript('a.paused'), tone);
  await k.act('tabs:media', tone, 'pause'); await wait(200); assert.equal(await paused(), true);
  assert.equal((await k.state()).media.playing, false, 'still there, to go on');
  await k.act('tabs:media', tone, 'play'); await wait(200); assert.equal(await paused(), false);
  await k.act('show', tone); assert.equal((await k.state()).media, null);
});
test('a hidden tab list comes out at the edge and goes back', async () => {
  await fresh('/a', '/b');
  await k.act('side'); assert.equal((await k.state()).win.side, 0);
  await k.act('tabs:edge', true); await k.act('tabs:edge', false); await wait(200);
  assert.equal((await k.state()).win.out, false, 'not for a pointer that only passes');
  await k.act('tabs:edge', true); await k.until('it', () => globalThis.kudzu.front.out);
  assert.ok(await k.run(() => { const w = globalThis.kudzu.front; return w.root.children.at(-1) === w.ui; }), 'over the page');
  await k.act('tabs:out', false);
  assert.ok(await k.run(() => { const w = globalThis.kudzu.front; return w.root.children.at(-1) === w.active.view; }));
  await k.act('side');
});
test('the card says what a tab weighs and looks like, and lets go of the page again', async () => {
  const [a] = await fresh('/a', '/b');
  const card = await k.act('tabs:card', a);
  assert.ok(card.memory > 1e6); assert.match(card.picture, /^data:image\/jpeg/);
  await rowsAre(2);
  const p = await k.ui(`(() => { const b = document.querySelector('.row[data-tab="${a}"]').getBoundingClientRect(); return { x: Math.round(b.x + 40), y: Math.round(b.y + b.height / 2) }; })()`);
  const move = p => k.run((_e, p) => globalThis.kudzu.front.ui.webContents.sendInputEvent({ type: 'mouseMove', ...p }), p);
  await move(p); await k.drawn(`!document.getElementById('card').hidden && /site/.test(document.getElementById('card').innerText)`);
  await move({ x: p.x, y: 4 }); await k.drawn(`document.getElementById('card').hidden`);
  await k.until('the page to be back on top', () => { const w = globalThis.kudzu.front; return w.root.children.at(-1) === w.active.view; });
});
