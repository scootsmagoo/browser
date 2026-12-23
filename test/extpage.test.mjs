// What extensions add around pages: a new tab page, words in the address bar, a side panel; and the page where you rein one in.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inPattern } from '../src/shared/crx.ts';
import { newProfile, start, wait, web } from './harness.mjs';

// The key decides the id, so one that is said to be from the store needs the right one; any key does here.
const key = generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ type: 'spki', format: 'der' }), own = createHash('sha256').update(key).digest('hex').slice(0, 32).replace(/./g, c => String.fromCharCode(97 + parseInt(c, 16)));
let k, w, dir, id;
const put = (at, files) => { mkdirSync(at, { recursive: true }); for (const [name, body] of Object.entries(files)) writeFileSync(join(at, name), typeof body === 'string' ? body : JSON.stringify(body)); };
const stored = { manifest_version: 3, name: 'Stored', version: '1.0', key: key.toString('base64'), permissions: ['storage', 'scripting', 'activeTab'], host_permissions: ['<all_urls>'], content_scripts: [{ matches: ['http://*/*'], js: ['c.js'] }], background: { service_worker: 'w.js' }, options_page: 'o.html' };
before(async () => {
  w = await web({ '/': ({ site }) => `<title>${site}</title><p>words</p>` });
  dir = mkdtempSync(join(tmpdir(), 'kudzu-test-'));
  put(join(dir, 'x'), {
    'manifest.json': { manifest_version: 3, name: 'Around', version: '1.0', permissions: ['sidePanel', 'tabs', 'storage'], background: { service_worker: 'w.js' }, action: {}, side_panel: { default_path: 'side.html' }, omnibox: { keyword: 'ar' }, chrome_url_overrides: { newtab: 'new.html' }, commands: { poke: { description: 'Poke', suggested_key: { default: 'Alt+Shift+P' } } }, options_page: 'o.html' },
    'side.html': '<title>Side</title><h1>Side</h1><script src="side.js"></script>', 'side.js': 'chrome.tabs.query({ active: true, currentWindow: true }).then(([t]) => { document.title = "beside " + t.title; });', 'other.html': '<title>Other side</title>', 'new.html': '<title>My new tab</title><h1>Mine</h1>', 'o.html': '<title>Around</title>',
    'w.js': `chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }); chrome.omnibox.setDefaultSuggestion({ description: 'Look for <match>%s</match> &amp; more' });
      chrome.omnibox.onInputChanged.addListener((text, suggest) => suggest([{ content: text + '-one', description: 'One &lt;' + text }, { content: 'two', description: '<dim>Two</dim>' }]));
      chrome.omnibox.onInputEntered.addListener((text, how) => chrome.storage.local.set({ entered: [text, how] })); chrome.commands.onCommand.addListener(c => chrome.storage.local.set({ poked: c }));
      chrome.runtime.onMessage.addListener(m => { if (m === 'fail') setTimeout(() => { throw new Error('went wrong on purpose'); }); });`,
  });
  const profile = newProfile(), at = join(profile, 'extensions', own);
  put(join(at, '1.0'), { 'manifest.json': stored, 'c.js': 'document.documentElement.dataset.stored = "here"', 'w.js': '', 'o.html': '<title>Stored options</title>' }); put(at, { '1.0.json': stored });
  put(join(profile, 'extensions'), { 'extensions.json': [{ id: own, version: '1.0', path: join(at, '1.0'), store: true, enabled: true, pinned: false, name: 'Stored', description: '', permissions: [], origins: [], events: [], menus: [] }] });
  k = await start(profile, { env: { KUDZU_UPDATE_MS: '400' } });
  await k.run(({ dialog, net }, at) => { globalThis.asked = []; dialog.showMessageBox = async (_w, o) => { globalThis.asked.push(o); return { response: 0 }; }; dialog.showOpenDialog = async () => ({ filePaths: [at] }); }, join(dir, 'x'));
  await k.act('ext:unpacked'); id = (await k.state()).extensions.find(x => x.name === 'Around').id;
});
after(async () => { await k?.end(); w?.stop(); if (dir) rmSync(dir, { recursive: true, force: true }); });
const options = async () => { await k.act('ext:options', id); await k.until('its options', () => globalThis.kudzu.front.active.title === 'Around' && !globalThis.kudzu.front.active.loading); };

test('its page in new tabs, said beforehand, and taken back', async () => {
  assert.match(await k.run(() => globalThis.asked[0].detail), /in place of new tabs/);
  await k.act('new'); await k.until('its page', () => globalThis.kudzu.front.active.title === 'My new tab'); assert.equal((await k.state()).current.url, ''); await k.says('bar', /Search or type an address/);
  await k.go(w.at('from')); await k.key('n', 'control', 'shift'); await k.until('a private window', () => globalThis.kudzu.front.private); assert.equal((await k.state()).current.inner, 'start'); await k.run(() => globalThis.kudzu.front.close()); await k.until('it to close', () => !globalThis.kudzu.front.private);
  await k.act('ext:newTab', id, false); await k.act('new'); assert.equal((await k.state()).current.inner, 'start');
});
test('its word in the address bar', async () => {
  await k.go(w.at('one')); await k.act('overlay', 'omni'); await k.drawn('!!document.querySelector(".finder input")'); await k.type('ar fig');
  await k.drawn('document.querySelectorAll(".hit").length === 3 && /fig/.test(document.querySelector(".hit").textContent)'); const hits = await k.ui('[...document.querySelectorAll(".hit b")].map(b => b.textContent)'); assert.deepEqual(hits, ['Look for fig & more', 'One <fig', 'Two']);
  await k.key('Down'); await k.key('Return'); await options();
  assert.deepEqual((await k.until('word of it', () => globalThis.kudzu.front.active.wc.executeJavaScript('chrome.storage.local.get().then(s => s.entered)'))), ['fig-one', 'currentTab']);
  await k.act('overlay', 'omni'); assert.ok(!(await k.act('ask', 'arfig', 'omni')).some(f => f.kind === 'extension')); await k.act('overlay', null);
});
test('its side panel, beside the page, for the tab in front', async () => {
  const beside = () => k.run(() => { const p = globalThis.kudzu.front.beside, v = globalThis.kudzu.front.active.view; return p && { title: p.view.webContents.getTitle(), url: p.view.webContents.getURL(), at: p.view.getBounds(), page: v.getBounds() }; });
  await k.go(w.at('two'), true); await k.act('ext:click', id);
  const p = await k.until('the panel', () => { const p = globalThis.kudzu.front.beside; return p?.view.webContents.getTitle() === 'beside two' && p.view.getBounds().width; }), now = await beside();
  assert.equal(now.page.x + now.page.width + 5, now.at.x); assert.equal(p, 375); await k.says('beside', /Around/);
  await k.act('overlay', 'omni'); await k.act('overlay', null); await k.act('inner', 'settings'); await wait(100); // still there, and on top where it can be used
  assert.equal(await k.run(() => globalThis.kudzu.front.root.children.at(-1) === globalThis.kudzu.front.beside.view), true); await k.act('close');
  await options(); await k.page(`chrome.tabs.query({}).then(all => chrome.sidePanel.setOptions({ tabId: all.find(t => t.title === 'two').id, path: 'other.html' }))`);
  const two = (await k.state()).tabs.find(t => t.title === 'two').id; await k.act('show', two); await k.until('the other page', () => globalThis.kudzu.front.beside?.view.webContents.getTitle() === 'Other side');
  assert.match(await k.page('chrome?.sidePanel ? "there" : "none"').catch(() => 'none'), /none/);
  await k.press('#beside button'); await k.until('it gone', () => !globalThis.kudzu.front.beside); assert.equal(await k.run(() => { const w = globalThis.kudzu.front; return w.active.view.getBounds().width + w.side === w.base.getContentBounds().width; }), true);
  await options(); await k.run(() => new Promise(r => setTimeout(r, 50))); assert.match(await k.run(() => globalThis.kudzu.front.active.wc.executeJavaScript('chrome.sidePanel.open({}).then(() => "open", e => e.message)', false)), /user gesture/);
  await k.act('show', two); await k.act('ext:click', id); await k.until('it again', () => globalThis.kudzu.front.beside); await k.act('ext:enable', id, false); await k.until('it to go with its extension', () => !globalThis.kudzu.front.beside); await k.act('ext:enable', id, true);
});
test('the page about it: errors, other keys, and loading it again', async () => {
  await options(); await k.page('chrome.runtime.sendMessage("fail").catch(() => 0)'); await k.act('inner', 'extensions'); await k.press(`article:nth-child(2) .actions button`); await k.says('ground', /went wrong on purpose[^]*w\.js/);
  await k.press('.keys'); await k.drawn('document.querySelector(".keys").textContent === "Press the keys"'); await k.key('Y', 'control', 'shift'); await k.drawn('document.querySelector(".keys").textContent === "Ctrl+Shift+Y"');
  await assert.rejects(k.act('ext:keys', id, 'poke', 'Y'), /Use Ctrl/); await assert.rejects(k.act('ext:keys', id, 'toString', 'Ctrl+Y'), /No such/);
  await k.go(w.at('three'), true); await k.key('Y', 'control', 'shift'); await options(); await k.until('word of the key', () => globalThis.kudzu.front.active.wc.executeJavaScript('chrome.storage.local.get().then(s => s.poked)'));
  writeFileSync(join(dir, 'x', 'o.html'), '<title>Changed</title>'); await k.act('ext:reload', id); await k.act('ext:options', id); await k.until('the new files', () => globalThis.kudzu.front.active.title === 'Changed'); await k.quit(); k = await start(k.profile, { env: { KUDZU_UPDATE_MS: '400' } });
  assert.equal((await k.state()).extensions.find(x => x.id === id).shortcuts[0].keys, 'Ctrl+Shift+Y');
});
test('held to a few sites', async () => {
  const within = (h, ...s) => inPattern.within([h], s); assert.deepEqual(within('<all_urls>', 'a.b'), ['*://*.a.b/*']); assert.deepEqual(within('https://*/x/*', 'a.b', '1.2.3.4'), ['https://*.a.b/x/*', 'https://1.2.3.4/x/*']); assert.deepEqual(within('https://m.a.b/*', 'a.b'), ['https://m.a.b/*']); assert.deepEqual(within('*://*.b/*', 'a.b'), ['*://*.a.b/*']); assert.deepEqual(within('https://a.b/*', 'c.a.b'), []); assert.deepEqual(within('https://xa.b/*', 'a.b'), []); assert.deepEqual(within('file:///*', 'a.b'), []);
  const has = async site => { await k.go(w.at(site), true); return k.page('document.documentElement.dataset.stored ?? null'); };
  assert.equal(await has('four'), 'here'); await assert.rejects(k.act('ext:sites', id, ['a.example']), /folder/); await assert.rejects(k.act('ext:sites', own, ['a/b']), /name of a site/);
  await k.act('ext:sites', own, ['five.localhost']); assert.equal(await has('four'), null); assert.equal(await has('five'), 'here');
  const inject = site => k.run(async (_e, [own, url]) => { const t = globalThis.kudzu.normal.add({ url: `chrome-extension://${own}/o.html` }); await new Promise(r => setTimeout(r, 400)); return t.wc.executeJavaScript(`chrome.tabs.query({}).then(async all => { for (const t of all) { const r = await chrome.scripting.executeScript({ target: { tabId: t.id }, func: () => location.href }).catch(() => null); if (r?.[0].result === ${JSON.stringify(url)}) return 'in'; } return 'out'; })`, true); }, [own, w.at(site)]);
  assert.deepEqual([await inject('four'), await inject('five')], ['out', 'in']);
  await k.act('ext:sites', own, []); assert.equal(await has('five'), null); await k.act('ext:sites', own, null); assert.equal(await has('four'), 'here');
});
test('once a day the store is asked, with ids and versions only; not at all when that is off', async () => {
  await k.run(({ net }) => { globalThis.sent = []; net.fetch = async (url, o) => { globalThis.sent.push([url, o]); return new Response('<gupdate><app appid="x"><updatecheck status="noupdate"/></app></gupdate>'); }; globalThis.kudzu.store.run("delete from settings where key='extensionsCheckedAt'"); });
  await k.act('set', 'updateExtensions', false); await wait(1000); assert.deepEqual(await k.run(() => globalThis.sent), []);
  await k.act('set', 'updateExtensions', true); await k.until('the question', () => globalThis.sent.length); await wait(1000); const sent = await k.run(() => globalThis.sent); assert.equal(sent.length, 1);
  const u = new URL(sent[0][0]); assert.equal(u.origin + u.pathname, 'https://clients2.google.com/service/update2/crx'); assert.deepEqual([...u.searchParams.keys()], ['response', 'acceptformat', 'prodversion', 'x']); assert.equal(u.searchParams.get('x'), `id=${own}&v=1.0&uc`); assert.deepEqual(sent[0][1], { credentials: 'omit' });
});
