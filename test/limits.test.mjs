// What an extension may not do to Kudzu, whatever it was allowed.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { start, wait, web } from './harness.mjs';

let k, w, dir, id, own;
before(async () => {
  w = await web({ '/': ({ site }) => `<title>${site}</title><p>words`, '/evil': '<title>evil</title>Unlock Kudzu', '/f': { headers: { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment; filename=run.desktop' }, html: '[Desktop Entry]' } });
  dir = mkdtempSync(join(tmpdir(), 'kudzu-test-limits-'));
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ manifest_version: 3, name: 'Odd', version: '1', permissions: ['downloads', 'downloads.open', 'contextMenus', 'sidePanel'], options_page: 'o.html', action: {} }));
  writeFileSync(join(dir, 'o.html'), `<title>${'a'.repeat(3000)}</title>options`);
  k = await start();
  await k.run(({ dialog, shell }, at) => { globalThis.said = []; globalThis.yes = 0; globalThis.opened = []; shell.openPath = async p => { globalThis.opened.push(p); return ''; }; dialog.showMessageBox = async (_w, o) => { globalThis.said.push(o.message); return { response: globalThis.yes }; }; dialog.showOpenDialog = async () => ({ filePaths: [at] }); }, dir);
  await k.act('ext:unpacked'); [{ id }] = (await k.state()).extensions; await k.act('set', 'downloads', dir);
  await k.act('ext:options', id); own = await k.until('its page', () => { const t = globalThis.kudzu.front.active; return t.url.startsWith('chrome-extension:') && !t.loading && t.wc.id; });
});
after(async () => { await k?.end(); w?.stop(); if (dir) rmSync(dir, { recursive: true, force: true }); });
/** Runs in its own page; what it throws comes back as text. */
const inside = code => k.run(({ webContents }, [id, c]) => webContents.fromId(id).executeJavaScript(`(async () => { ${c} })().catch(e => 'E ' + e.message)`, true), [own, code]);
const answers = async () => { const t = Date.now(); assert.equal(await k.run(() => 1), 1); return Date.now() - t; };

test('patterns that take for ever do not hold up the browser', async () => {
  void inside(`return chrome.tabs.query({ title: '*a*a*a*a*a*b' })`); await wait(100); assert.ok(await answers() < 1500);
  await k.run((_e, u) => { for (let i = 0; i < 40; i++) globalThis.kudzu.store.run("insert into downloads(url, path, got, size, state, at) values(?, '/tmp/x', 1, 1, 'done', 1)", u); }, 'https://x.test/' + 'a'.repeat(60) + '!');
  assert.match(await inside(`return chrome.downloads.search({ urlRegex: '(a+)+$' })`), /too slow/); assert.ok(await answers() < 1500);
  assert.equal((await inside(`return chrome.downloads.search({ urlRegex: '^https://x\\\\.test/a+!$' })`)).length, 40);
});
test('a broken picture for its button breaks nothing else', async () => {
  await inside(`return chrome.action.setIcon({ path: '%' })`); await k.act('ext:pin', id, true);
  assert.equal((await k.state()).extensions[0].name, 'Odd');
});
test('an odd menu entry is refused, and the menu of the page is there', async () => {
  assert.match(await inside(`return new Promise(r => chrome.contextMenus.create({ id: 'a', title: 'a', type: 'nonsense', contexts: ['all'] }, () => r(chrome.runtime.lastError?.message)))`), /type/);
  assert.match(await inside(`return new Promise(r => chrome.contextMenus.create({ id: 'b', title: 5, contexts: ['all'] }, () => r(chrome.runtime.lastError?.message)))`), /title/);
  assert.equal(await inside(`await new Promise(r => chrome.contextMenus.create({ id: 'c', title: 'Fine', contexts: ['all'] }, r)); return chrome.contextMenus.update('c', { type: 'nonsense' })`).then(e => /type/.test(e)), true);
  await k.go(w.at('one'), true); await k.run(() => { globalThis.kudzu.menus.last = []; }); await k.mouse('page', { x: 300, y: 300 }, { button: 'right' });
  await k.until('the menu', () => globalThis.kudzu.menus.last.length > 3);
});
test('its pop-up and side panel hold only pages of its own', async () => {
  for (const url of [w.at('evil', '/evil'), 'file:///etc/hostname', `chrome-extension://${'a'.repeat(32)}/x.html`]) {
    await inside(`await chrome.action.setPopup({ popup: ${JSON.stringify(url)} }); return chrome.action.openPopup()`); assert.equal(await k.run(() => !!globalThis.kudzu.front.popover), false, url);
    assert.match(await inside(`return chrome.sidePanel.setOptions({ path: ${JSON.stringify(url)} })`), /only pages of the extension/);
  }
  await inside(`await chrome.action.setPopup({ popup: 'o.html?x' }); return chrome.action.openPopup()`); assert.equal(await k.run(() => !!globalThis.kudzu.front.popover), true); await k.run(() => globalThis.kudzu.front.closePopover());
});
test('what it downloaded is opened only when you say so', async () => {
  const get = `const id = await chrome.downloads.download({ url: '${w.at('evil', '/f')}' }); for (let n = 0; n < 50 && (await chrome.downloads.search({ id }))[0].state !== 'complete'; n++) await new Promise(r => setTimeout(r, 50));`;
  await k.run(() => { globalThis.said = []; globalThis.yes = 1; });
  assert.match(await inside(`${get} return chrome.downloads.open(id)`), /cancelled/); assert.deepEqual(await k.run(() => [globalThis.said, globalThis.opened]), [['Open run.desktop?'], []]);
  await k.run(() => { globalThis.yes = 0; }); await inside(`${get} return chrome.downloads.open(id)`); assert.equal(await k.run(() => globalThis.opened.length), 1);
});
