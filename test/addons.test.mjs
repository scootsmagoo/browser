// Extensions inside Kudzu itself. What the APIs do is tested in extensions.test.mjs.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { start, wait, web } from './harness.mjs';

let k, w, dir, id;
before(async () => {
  w = await web({ '/': ({ url }) => `<title>${url.hostname}</title><p>plain words</p><iframe src="/frame"></iframe>`, '/frame': '<title>frame</title><p>inside</p>', '/ad.js': 'x', '/listed.js': 'x' });
  dir = mkdtempSync(join(tmpdir(), 'kudzu-test-')); mkdirSync(join(dir, 'x'));
  for (const [name, body] of Object.entries({
    'manifest.json': JSON.stringify({ manifest_version: 3, name: 'Tester', version: '1.0', description: 'For the tests.', permissions: ['tabs', 'contextMenus', 'storage', 'declarativeNetRequest'], host_permissions: ['<all_urls>'], background: { service_worker: 'w.js' }, action: { default_popup: 'p.html', default_title: 'Test me' }, options_page: 'o.html', declarative_net_request: { rule_resources: [{ id: 'own', enabled: true, path: 'r.json' }] },
      content_scripts: [{ matches: ['http://*/*'], js: ['c.js'], all_frames: true }], commands: { poke: { suggested_key: { default: 'Ctrl+Shift+Y' }, description: 'Poke' } } }),
    'r.json': JSON.stringify([{ id: 1, action: { type: 'block' }, condition: { urlFilter: '/listed.js' } }]),
    'c.js': 'document.documentElement.dataset.tester = "here"', 'p.html': '<!doctype html><body style="width:240px;height:130px;margin:0"><button id=b style="width:100px;height:40px">Open</button><script src=p.js></script>', 'p.js': 'b.onclick = () => chrome.tabs.create({ url: "o.html" })',
    'o.html': '<title>Tester options</title><p>options</p>',
    'w.js': `chrome.runtime.onInstalled.addListener(() => { chrome.contextMenus.create({ id: 'm', title: 'Test this page', contexts: ['page'] }); chrome.action.setBadgeText({ text: '7' }); });
      chrome.commands.onCommand.addListener(c => chrome.tabs.query({ active: true, currentWindow: true }, ([t]) => chrome.action.setTitle({ title: c + ' on ' + t.title })));
      chrome.contextMenus.onClicked.addListener((i, t) => chrome.action.setTitle({ title: 'menu on ' + t.title }));`,
  })) writeFileSync(join(dir, 'x', name), body);
  k = await start();
  await k.run(({ dialog }, at) => { dialog.showMessageBox = async () => ({ response: 0 }); dialog.showOpenDialog = async () => ({ filePaths: [at] }); }, join(dir, 'x'));
});
after(async () => { await k?.end(); w?.stop(); if (dir) rmSync(dir, { recursive: true, force: true }); });
const exts = async () => (await k.state()).extensions;

test('an unpacked extension is loaded, shown, and runs in pages and their frames', async () => {
  await k.act('inner', 'extensions');
  assert.equal(await k.act('ext:unpacked'), 'Loaded.');
  await k.says('ground', /Tester[^]*For the tests\.[^]*Options/);
  [{ id }] = await exts();
  await k.go(w.at('one'), true);
  assert.equal(await k.page('document.documentElement.dataset.tester'), 'here');
  assert.equal(await k.run(() => globalThis.kudzu.front.active.wc.mainFrame.frames[0].executeJavaScript('document.documentElement.dataset.tester')), 'here');
});
test('its button: pinned to the bar, a badge, a pop-up that fits, and gone with Escape or another click', async () => {
  await k.act('ext:pin', id, true); await k.drawn('document.querySelector("#bar .ext i")?.textContent === "7"');
  await k.press('#bar .ext');
  const p = await k.until('the pop-up at its size', () => { const p = globalThis.kudzu.front.popover; return p && p.width === 240 && p.height === 130 && p.view.getBounds(); });
  assert.deepEqual([p.width, p.height, p.x + p.width <= 1440], [240, 130, true]);
  await k.press('#bar .ext'); await k.until('it to go', () => !globalThis.kudzu.front.popover); await wait(400); assert.equal(await k.run(() => !!globalThis.kudzu.front.popover), false);
  await k.press('#bar .ext'); await k.until('it again', () => globalThis.kudzu.front.popover);
  await k.run(() => globalThis.kudzu.front.popover.view.webContents.executeJavaScript('b.click()', true));
  await k.until('the tab it opens', () => globalThis.kudzu.front.active.title === 'Tester options');
});
test('its menu entry, its shortcut and its options', async () => {
  await k.go(w.at('two'), true);
  await k.mouse('page', { x: 300, y: 300 }, { button: 'right' }); await k.until('the menu', () => globalThis.kudzu.menus.last.some(i => i.label === 'Test this page')); await k.choose('Test this page');
  await k.until('word of it', () => globalThis.kudzu.front.state().extensions[0].title === 'menu on two.localhost');
  await k.key('y', 'control', 'shift'); await k.until('word of the key', () => globalThis.kudzu.front.state().extensions[0].title === 'poke on two.localhost');
  await k.act('ext:options', id); await k.until('the page', () => globalThis.kudzu.front.active.title === 'Tester options');
});
test('who filters requests is asked, and the one who does not stands aside', async () => {
  assert.equal(await k.run(() => globalThis.kudzu.store.settings.filter), 'extensions', 'the question was answered with yes');
  await k.act('ext:options', id); await k.until('its page', () => globalThis.kudzu.front.active.title === 'Tester options' && !globalThis.kudzu.front.active.loading);
  await k.page(`chrome.declarativeNetRequest.updateDynamicRules({ addRules: [{ id: 1, action: { type: 'block' }, condition: { urlFilter: '/ad.js' } }] })`);
  const fetched = async () => { const [own, listed] = await k.page('Promise.all(["/ad.js", "/listed.js"].map(u => fetch(u).then(() => "loaded", () => "stopped")))'); assert.equal(own, listed, 'the list it came with, and the rule it made'); return own; };
  await k.go(w.at('four'), true); assert.equal(await fetched(), 'stopped');
  await k.act('reload'); await k.until('who was talked to, without the listeners', () => globalThis.kudzu.front.state().current.ledger.some(r => r.site === 'four.localhost'));
  await k.act('set', 'filter', 'shield'); await k.act('reload'); await wait(200); await k.at(w.at('four')); assert.equal(await fetched(), 'loaded');
  await k.act('set', 'filter', 'extensions'); await k.act('reload'); await wait(200); await k.at(w.at('four')); assert.equal(await fetched(), 'stopped');
});
test('it is not in private windows', async () => {
  await k.act('visit', w.at('one'), true); await k.key('n', 'control', 'shift'); await k.until('the window', () => globalThis.kudzu.front.private);
  await k.go(w.at('one')); assert.equal(await k.page('document.documentElement.dataset.tester ?? null'), null); assert.deepEqual(await exts(), []);
  await k.run(() => globalThis.kudzu.front.close()); await k.until('it to close', () => !globalThis.kudzu.front.private);
});
test('it is there from the first page after a restart; turned off and removed, it is gone', async () => {
  await k.go(w.at('three')); const n = (await k.state()).tabs.length; await k.quit(); k = await start(k.profile); await k.at(w.at('three'));
  assert.equal((await k.state()).tabs.length, n);
  assert.equal(await k.page('document.documentElement.dataset.tester'), 'here');
  await k.act('ext:enable', id, false); await k.act('reload'); await wait(300); await k.at(w.at('three')); assert.equal(await k.page('document.documentElement.dataset.tester ?? null'), null);
  await k.run(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 0 }); });
  await k.act('ext:remove', id); assert.deepEqual(await exts(), []);
});
