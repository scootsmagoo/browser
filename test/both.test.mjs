import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { start, wait, web } from './harness.mjs';

// Things that only meet when several features are used at once.
const form = '<title>In</title><style>body{margin:0;padding:30px}</style><form action=/in method=post><input id=u name=user autocomplete=username><input id=p type=password><button id=go>In</button></form>';
const w = await web({ '/': '<title>Home</title><style>body{margin:0;padding:30px}</style>home', '/login': form, '/in': '<title>Welcome</title>welcome',
  'paper/': `<!doctype html><html lang=en><title>On the vine</title><style>body{margin:0}</style><article><h1>On the vine</h1>${`<p>${'Kudzu climbs, and what it climbs it covers. '.repeat(12)}</p>`.repeat(8)}</article>` });
const k = await start();
after(async () => { await k.end(); w.stop(); });

test('the list under a field stands in its own half of a pair, at any size of the interface', async () => {
  await k.run(async (_e, origin) => { const { vault } = globalThis.kudzu; await vault.ready; await vault.save(origin, 'robin', 'x1!goats'); }, w.at('two').slice(0, -1));
  await k.go(w.at('one'), true); await k.go(w.at('two', '/login'), true);
  await k.run(() => { const win = globalThis.kudzu.front, [a, b] = win.tabs.slice(-2); win.join(a, b, 'right'); win.show(b); });
  for (const size of [100, 125]) {
    await k.act('set', 'uiZoom', size); await wait(200);
    await k.click('#u');
    const at = await k.until('the list', () => { const win = globalThis.kudzu.front, v = win.root.children.at(-1), page = win.active.view.getBounds(); return v !== win.active.view && v !== win.ui && v.getVisible() && { list: v.getBounds(), page }; });
    assert.ok(at.list.x >= at.page.x && at.list.x + at.list.width <= at.page.x + at.page.width, JSON.stringify(at));
    assert.ok(at.page.x > 700, 'the right half');
    await k.page('document.activeElement.blur()'); await k.key('Escape'); await wait(600);
  }
});

test('what the other half offers to save is answered for that half', async () => {
  await k.act('set', 'uiZoom', 100);
  await k.go(w.at('shop', '/login')); await k.write('u', 'sam'); await k.write('p', 'pw9!pw'); await k.click('#go');
  await k.at(w.at('shop', '/in')); await k.until('the offer', () => !!globalThis.kudzu.front.active.offer);
  await k.run(() => { const win = globalThis.kudzu.front; win.show(win.half(win.active)); });
  await k.drawn(`!document.getElementById('notice').hidden`); await wait(600);
  await k.act('offer', true);
  await k.until('the login', async () => (await globalThis.kudzu.vault.list()).some(l => l.username === 'sam'));
});

test('an extension’s side panel stands beside a pair of pages, at any size of the interface', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kudzu-test-panel-'));
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ manifest_version: 3, name: 'Panel', version: '1', permissions: ['sidePanel'], side_panel: { default_path: 'p.html' }, action: {}, background: { service_worker: 'b.js' } }));
  writeFileSync(join(dir, 'p.html'), '<title>Panel</title>panel'); writeFileSync(join(dir, 'b.js'), 'chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true })');
  try {
    await k.run(({ dialog }, at) => { dialog.showMessageBox = async () => ({ response: 0 }); dialog.showOpenDialog = async () => ({ filePaths: [at] }); }, dir);
    await k.act('ext:unpacked'); const { id } = (await k.state()).extensions.find(x => x.name === 'Panel');
    await k.go(w.at('one'), true); await k.go(w.at('two'), true);
    await k.run(() => { const win = globalThis.kudzu.front, [a, b] = win.tabs.slice(-2); win.join(a, b, 'right'); win.show(b); });
    await k.until('the panel', async (_e, id) => { const { kudzu } = globalThis; if (!kudzu.front.beside) await kudzu.act(kudzu.front, 'ext:click', [id]); return !!kudzu.front.beside; }, id);
    for (const size of [100, 125]) {
      await k.act('set', 'uiZoom', size); await wait(200);
      const at = await k.run(() => { const win = globalThis.kudzu.front, b = v => v.getBounds(); return { panel: b(win.beside.view), pages: win.tabs.slice(-2).map(t => b(t.view)), width: win.base.getContentBounds().width, order: win.root.children.map(v => v === win.ui ? 'ui' : v === win.beside.view ? 'panel' : v.getVisible() ? 'page' : 'x').filter(x => x !== 'x') }; });
      assert.ok(Math.abs(at.panel.x + at.panel.width - at.width) <= 1, JSON.stringify(at)); assert.ok(at.pages.every(p => p.x + p.width <= at.panel.x), JSON.stringify(at)); assert.equal(at.order[0], 'ui');
    }
    await k.act('overlay', 'omni'); assert.equal(await k.run(() => { const win = globalThis.kudzu.front; return win.root.children.at(-1) === win.ui; }), true, 'the interface covers it');
    await k.act('overlay', null); await k.act('set', 'uiZoom', 100);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a button that is being pressed stays under the pointer while the bar changes', async () => {
  await k.go(w.at('one'), true);
  const at = await k.ui(`(() => { const b = document.querySelector('[aria-label^="Menu"]').getBoundingClientRect(); return { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) }; })()`);
  const send = (type, buttons) => k.run((_e, a) => { const { debugger: d } = globalThis.kudzu.front.ui.webContents; if (!d.isAttached()) d.attach(); return d.sendCommand('Input.dispatchMouseEvent', a); }, { type, ...at, button: 'left', buttons, clickCount: 1 });
  await k.run(() => { globalThis.kudzu.menus.last = []; });
  await send('mousePressed', 1);
  for (let i = 0; i < 4; i++) { await k.act('set', 'homeButton', i % 2 === 0); await wait(40); }
  await send('mouseReleased', 0);
  await k.until('the menu', () => globalThis.kudzu.menus.last.length > 0);
  await k.act('set', 'homeButton', true); await k.drawn(`!!document.querySelector('#bar [aria-label^="Home"]')`);
});

test('one half read in peace: it keeps its place, a press on it makes it the one in use, and a picture is of that half', async () => {
  await k.act('set', 'homeButton', false);
  await k.go(w.at('one'), true); await k.go(w.at('paper'), true);
  await k.run(() => { const win = globalThis.kudzu.front, [a, b] = win.tabs.slice(-2); win.join(a, b, 'right'); win.show(b); });
  for (const size of [100, 125]) {
    await k.act('set', 'uiZoom', size);
    await k.act('page:read'); await wait(200);
    const at = await k.run(() => { const win = globalThis.kudzu.front, [a, b] = win.tabs.slice(-2); return { reading: !!b.page.reader, left: a.view.getBounds(), own: b.view.getVisible(), right: b.page.reader?.view.getBounds(), shown: b.page.reader?.view.getVisible(), above: win.root.children.indexOf(b.page.reader?.view) > win.root.children.indexOf(win.ui) }; });
    assert.ok(at.reading && at.shown && at.above && !at.own, JSON.stringify(at));
    assert.ok(at.right.x >= at.left.x + at.left.width && Math.abs(at.right.width - at.left.width) <= 2, JSON.stringify(at));
    // the other half, and back by a press on the reader
    await k.run(() => { const win = globalThis.kudzu.front; win.turnTo(win.tabs.at(-2)); });
    await k.run(() => { const wc = globalThis.kudzu.front.tabs.at(-1).page.reader.view.webContents; for (const type of ['mouseDown', 'mouseUp']) wc.sendInputEvent({ type, x: 40, y: 200, button: 'left', clickCount: 1 }); });
    await k.until('the reader in use', () => { const win = globalThis.kudzu.front; return win.active === win.tabs.at(-1); });
    // an area, drawn over that half
    await k.act('overlay', 'snap'); await k.drawn(`(() => { const s = document.querySelector('.snap')?.getBoundingClientRect(), z = ${size / 100}; return !!s && Math.abs(s.x * z - ${at.right.x}) <= 2 && Math.abs(s.width * z - ${at.right.width}) <= 2; })()`);
    await k.act('page:picture', 'area', { x: 10, y: 10, width: 100, height: 60 });
    const shot = await k.act('page:shot'); assert.deepEqual([shot.width, shot.height], [size, size * .6]);
    await k.act('overlay', null); await k.act('page:read');
    assert.equal(await k.run(() => globalThis.kudzu.front.tabs.at(-1).view.getVisible()), true);
  }
  await k.act('set', 'uiZoom', 100);
});
