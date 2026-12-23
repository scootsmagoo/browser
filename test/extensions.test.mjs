// chrome.* as an extension sees it, in a small browser of its own (extensions.host.ts), with extensions made here. Real ones: `node --test test/extensions.store.mjs`, which needs the network.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';
import { extension, folder, start, wait } from './extensions.harness.mjs';
import { web } from './harness.mjs';
import { idOfKey, openCrx, unzip } from '../src/main/crx.ts';
import { asked, inPattern, wantsMore, keysOf, pressed } from '../src/shared/crx.ts';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const WORKER = `
const seen = globalThis.seen = [], on = (space, names) => { for (const n of names.split(' ')) chrome[space][n].addListener((...a) => { seen.push([space + '.' + n, ...a]); }); };
on('runtime', 'onInstalled onStartup'); on('tabs', 'onCreated onUpdated onActivated onRemoved onMoved onAttached'); on('windows', 'onCreated onRemoved');
on('action', 'onClicked'); on('contextMenus', 'onClicked'); on('commands', 'onCommand'); on('webNavigation', 'onBeforeNavigate onCommitted onCompleted onHistoryStateUpdated');
on('cookies', 'onChanged'); on('permissions', 'onAdded onRemoved');
chrome.runtime.onMessage.addListener((m, sender, reply) => { seen.push(['message', m, sender.tab?.id]); reply({ echo: m, tab: sender.tab?.id }); });
chrome.runtime.onUserScriptMessage.addListener((m, sender, reply) => { setTimeout(() => reply({ hello: m, from: sender.url })); return true; });
chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({ id: 'top', title: 'Look up "%s"', contexts: ['selection'] });
  chrome.contextMenus.create({ id: 'link', title: 'About this link', contexts: ['link'], targetUrlPatterns: ['http://*.localhost/*'] });
  chrome.contextMenus.create({ id: 'tick', title: 'Tick', type: 'checkbox', contexts: ['page', 'action'] });
});`;
const KIT = {
  'manifest.json': { manifest_version: 3, name: '__MSG_name__', default_locale: 'en', version: '1.2.0', description: 'For tests', icons: { 16: 'i.png' },
    permissions: ['tabs', 'storage', 'scripting', 'contextMenus', 'webNavigation', 'cookies', 'userScripts', 'declarativeNetRequest', 'search', 'history'], optional_permissions: ['alarms'],
    host_permissions: ['http://*.localhost/*'], background: { service_worker: 'bg/worker.js' }, action: { default_title: 'Kit', default_popup: 'popup.html', default_icon: 'i.png' }, options_ui: { page: 'options.html' },
    content_scripts: [{ matches: ['http://*.localhost/*'], js: ['content.js'] }], commands: { go: { suggested_key: { default: 'Ctrl+Shift+Y' }, description: 'Go' }, _execute_action: { suggested_key: { default: 'Alt+Shift+K' } } } },
  '_locales/en/messages.json': { name: { message: 'The Kit' } }, 'i.png': PNG, 'bg/worker.js': WORKER,
  'content.js': `chrome.runtime.sendMessage('hi').then(r => { document.documentElement.dataset.kit = JSON.stringify(r); }); chrome.runtime.onMessage.addListener((m, s, reply) => reply('page got ' + m));`,
  'popup.html': '<!doctype html><body style="width:240px;height:120px;margin:0"><h1 style="margin:0">Popup</h1><script src="popup.js"></script>', 'popup.js': `chrome.tabs.query({ active: true, currentWindow: true }).then(([t]) => { document.title = t.url; });`,
  'options.html': '<!doctype html><title>Options</title><h1>Options</h1>',
};
let t, site, id, at;
const page = '<!doctype html><title>Page</title><p>Some text</p><a href="/two">two</a><script src="/ad.js"></script>';
before(async () => {
  site = await web({ '/': page, '/two': '<!doctype html><title>Two</title>two', '/ad.js': { headers: { 'content-type': 'text/javascript' }, html: 'window.ad = 1' }, '/frame': '<!doctype html><title>Framed</title><iframe src="/two"></iframe>' });
  t = await start();
  at = extension(KIT);
  id = await t.run((_e, at) => globalThis.ext.loadUnpacked(at).then(i => i.id), at);
});
after(async () => { site?.stop(); await t?.end(); if (at) rmSync(at, { recursive: true, force: true }); });
const seen = (name, fits = () => true) => t.until(name, async () => (await t.worker(id, 'return seen')).find(([n, ...a]) => n === name && fits(...a)));

test('patterns, shortcuts and permissions in words', () => {
  const yes = [['<all_urls>', 'https://a.b/'], ['*://*.a.b/*', 'https://a.b/x'], ['*://*.a.b/*', 'http://c.a.b/'], ['https://a.b/x*', 'https://a.b/xy?z'], ['http://localhost:3000/*', 'http://localhost:3000/']];
  const no = [['*://*.a.b/*', 'https://xa.b/'], ['https://a.b/*', 'http://a.b/'], ['*://a.b/x', 'https://a.b/xy'], ['<all_urls>', 'chrome-extension://abc/'], ['http://localhost:3000/*', 'http://localhost/'], ['nonsense', 'https://a.b/'], ['https://a.b/x?y', 'https://a.b/xzy']];
  for (const [p, u] of yes) assert.ok(inPattern(p, u), `${p} should take ${u}`);
  for (const [p, u] of no) assert.ok(!inPattern(p, u), `${p} should not take ${u}`);
  assert.ok(inPattern.covers('*://*/*', 'https://a.b/*')); assert.ok(!inPattern.covers('https://a.b/*', '*://*/*')); assert.ok(!inPattern.covers('https://a.b/*', 'https://*.a.b/*'));
  assert.equal(keysOf('shift + ctrl+y'), 'Ctrl+Shift+Y'); assert.equal(keysOf('Y'), ''); assert.equal(keysOf('MediaPlayPause'), '');
  assert.ok(pressed('Alt+Shift+K', { alt: true, shift: true, control: false, meta: false, key: 'K', code: 'KeyK' }));
  assert.match(asked({ manifest_version: 3, permissions: ['activeTab', 'cookies'] }).join(), /every site.*cookies/s);
  assert.deepEqual(asked({ manifest_version: 3, permissions: ['storage'], host_permissions: ['https://*.x.com/*'] }), ['Read and change your data on x.com']);
});
test('a new version that reaches further says so, also where the words for it would be the same', () => {
  const m = (o = {}) => ({ manifest_version: 3, name: 'x', version: '1', ...o }), on = (...h) => ({ host_permissions: h.map(x => `https://${x}/*`) }), five = ['a.test', 'b.test', 'c.test', 'd.test', 'e.test'];
  assert.deepEqual(wantsMore(m(on(...five, 'weather.test')), m(on(...five, 'mybank.test'))), ['Read and change your data on mybank.test']);
  for (const [was, now] of [['https://a.test/weather/*', '*://*.a.test/*'], ['https://a.test:8443/*', 'https://a.test/*'], ['*://*/*', '<all_urls>'], ['https://a.test/*', 'file:///*']]) assert.equal(wantsMore(m({ host_permissions: [was] }), m({ host_permissions: [now] })).length, 1, now);
  for (const p of ['webRequest', 'downloads.open', 'declarativeNetRequestWithHostAccess', 'identity', 'somethingNew', 'cookies']) assert.equal(wantsMore(m(), m({ permissions: [p] })).length, 1, p);
  const wide = m({ permissions: ['tabs'], host_permissions: ['http://*.a.test/*', 'https://*.a.test/*'] });
  assert.deepEqual(wantsMore(wide, m({ permissions: ['storage', 'alarms'], host_permissions: ['*://a.test/x/*'], content_scripts: [{ matches: ['https://b.a.test/*'] }] })), []);
  assert.deepEqual(wantsMore(m(), m({ permissions: ['cookies'], host_permissions: ['https://b.test/*'] }), { permissions: ['cookies'], origins: ['https://b.test/*'] }), [], 'it was given these already');
});
test('* and ? in patterns, in no more time for a nasty one', () => {
  for (const [p, t, is] of [['a*b', 'axxb', 1], ['a*b', 'axxbc', 0], ['*', '', 1], ['a?c', 'abc', 1], ['a?c', 'ac', 0], ['*a*b*', 'xxaxxbxx', 1], ['a**', 'a', 1], ['*.b', 'a.b.b', 1], ['', 'a', 0], ['a.c', 'abc', 0], ['a\nb*', 'a\nb\nc', 1]]) assert.equal(inPattern.glob(p, t), !!is, `${p} on ${t}`);
  const t = performance.now(); assert.equal(inPattern.glob('*a*a*a*a*a*b', 'a'.repeat(80_000)), false); assert.ok(performance.now() - t < 1000);
});

const blob = (n, ...parts) => { const body = Buffer.concat(parts), len = [], tag = []; for (let v = body.length; ; v >>>= 7) { if (v < 128) { len.push(v); break; } len.push(v & 127 | 128); } for (let v = n * 8 + 2; ; v >>>= 7) { if (v < 128) { tag.push(v); break; } tag.push(v & 127 | 128); } return Buffer.concat([Buffer.from(tag), Buffer.from(len), body]); };
function zip(files) {
  const local = [], central = []; let at = 0;
  for (const [name, text] of files) {
    const raw = Buffer.from(text), data = deflateRawSync(raw), n = Buffer.from(name), h = Buffer.alloc(30), c = Buffer.alloc(46);
    h.writeUInt32LE(0x04034b50); h.writeUInt16LE(8, 8); h.writeUInt32LE(crc32(raw), 14); h.writeUInt32LE(data.length, 18); h.writeUInt32LE(raw.length, 22); h.writeUInt16LE(n.length, 26);
    c.writeUInt32LE(0x02014b50); c.writeUInt16LE(8, 10); c.writeUInt32LE(crc32(raw), 16); c.writeUInt32LE(data.length, 20); c.writeUInt32LE(raw.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(at, 42);
    local.push(h, n, data); central.push(c, n); at += 30 + n.length + data.length;
  }
  const end = Buffer.alloc(22), dir = Buffer.concat(central); end.writeUInt32LE(0x06054b50); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...local, dir, end]);
}
test('a package is refused unless the store signed it, and cannot write outside its folder', async () => {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 }), key = publicKey.export({ type: 'spki', format: 'der' }), own = idOfKey(key);
  const body = zip([['manifest.json', '{}']]), signed = blob(1, createHash('sha256').update(key).digest().subarray(0, 16)), size = Buffer.alloc(4); size.writeUInt32LE(signed.length);
  const proof = blob(2, blob(1, key), blob(2, sign('sha256', Buffer.concat([Buffer.from('CRX3 SignedData\0'), size, signed, body]), privateKey))), header = Buffer.concat([proof, blob(10000, signed)]);
  const head = Buffer.alloc(12); head.write('Cr24'); head.writeUInt32LE(3, 4); head.writeUInt32LE(header.length, 8);
  const crx = Buffer.concat([head, header, body]);
  assert.throws(() => openCrx(crx, own), /not signed by the Chrome Web Store/);
  assert.throws(() => openCrx(crx, 'a'.repeat(32)), /another extension/);
  const bent = Buffer.from(crx); bent[bent.length - 30] ^= 1;
  assert.throws(() => openCrx(bent, own), /bad signature/);
  const at = folder();
  try {
    await unzip(zip([['a/b.txt', 'hello'], ['_metadata/x.json', '{}']]), at);
    assert.equal(readFileSync(join(at, 'a/b.txt'), 'utf8'), 'hello'); assert.ok(!existsSync(join(at, '_metadata')));
    for (const bad of ['../out.txt', 'a/../../out.txt']) await assert.rejects(unzip(zip([[bad, 'x']]), at), /damaged/);
  } finally { rmSync(at, { recursive: true, force: true }); }
});

test('it asks, installs, and says so to the extension', async () => {
  const [q] = await t.run(() => globalThis.kit.asked);
  assert.match(q.message, /The Kit/); assert.match(q.detail, /localhost/); assert.match(q.detail, /cookies/);
  const i = await t.info(id);
  assert.equal(i.name, 'The Kit'); assert.equal(i.title, 'Kit'); assert.ok(i.icon.startsWith('data:image/png')); assert.equal(i.optionsUrl, `chrome-extension://${id}/options.html`);
  assert.equal((await seen('runtime.onInstalled'))[1].reason, 'install');
});
test('content scripts, messages both ways, and the network rules', async () => {
  const tab = await t.open(site.at('one'));
  assert.deepEqual(JSON.parse(await t.until('the content script', () => t.page('document.documentElement.dataset.kit'))), { echo: 'hi', tab });
  assert.equal(await t.worker(id, `return chrome.tabs.sendMessage(${tab}, 'x')`), 'page got x');
  assert.deepEqual((await t.worker(id, `return chrome.scripting.executeScript({ target: { tabId: ${tab} }, func: () => document.title })`))[0].result, 'Page');
  assert.equal(await t.page('window.ad'), 1);
  await t.worker(id, `return chrome.declarativeNetRequest.updateDynamicRules({ addRules: [{ id: 1, action: { type: 'block' }, condition: { urlFilter: '/ad.js' } }] })`);
  await t.open(site.at('two')); assert.equal(await t.page('typeof window.ad'), 'undefined');
});
test('tabs and windows', async () => {
  const made = await t.worker(id, `return chrome.tabs.create({ url: ${JSON.stringify(site.at('three'))}, active: false })`);
  assert.equal(made.active, false);
  await t.until('it to load', async () => (await t.worker(id, `return chrome.tabs.get(${made.id})`)).status === 'complete');
  const q = o => t.worker(id, `return chrome.tabs.query(${JSON.stringify(o)})`);
  assert.deepEqual((await q({ url: '*://three.localhost/*' })).map(x => [x.id, x.title]), [[made.id, 'Page']]); // without a port in the pattern, any will do
  await t.worker(id, `return chrome.tabs.update(${made.id}, { active: true })`);
  assert.equal((await q({ active: true, currentWindow: true }))[0].id, made.id);
  await seen('tabs.onActivated', a => a.tabId === made.id);
  await t.worker(id, `return chrome.tabs.update({ url: ${JSON.stringify(site.at('three', '/two'))} })`);
  await seen('tabs.onUpdated', (n, c, x) => n === made.id && c.url?.endsWith('/two') && x.id === made.id); await seen('tabs.onUpdated', (n, c) => n === made.id && c.status === 'complete');
  await seen('webNavigation.onCompleted', d => d.tabId === made.id && d.url.endsWith('/two') && d.frameId === 0);
  await t.worker(id, `return chrome.tabs.move(${made.id}, { index: 0 })`); await seen('tabs.onMoved', n => n === made.id);
  await t.worker(id, `return chrome.tabs.goBack(${made.id})`); await t.until('back', async () => (await q({ url: '*://three.localhost/' })).length);
  assert.match(await t.worker(id, `return chrome.tabs.captureVisibleTab()`), /^data:image\/jpeg/);
  await t.worker(id, `return chrome.tabs.remove(${made.id})`); await seen('tabs.onRemoved', n => n === made.id);
  await assert.rejects(t.worker(id, `return chrome.tabs.get(${made.id})`), /No tab with id/);
  assert.match(await t.worker(id, `return new Promise(r => chrome.tabs.get(99999, () => r(chrome.runtime.lastError.message)))`), /No tab/);
  const w = await t.worker(id, `return chrome.windows.create({ url: ${JSON.stringify(site.at('four'))} })`);
  assert.equal(w.tabs.length, 1); assert.equal((await t.worker(id, 'return chrome.windows.getAll({ populate: true })')).length, 2);
  await t.worker(id, `return chrome.windows.remove(${w.id})`); await seen('windows.onRemoved', n => n === w.id);
  for (const bad of ['javascript:1', 'file:///etc/passwd', 'data:text/html,x']) await assert.rejects(t.worker(id, `return chrome.tabs.create({ url: ${JSON.stringify(bad)} })`), /cannot open/);
});
test('frames in webNavigation', async () => {
  const tab = await t.open(site.at('five', '/frame')), all = await t.worker(id, `return chrome.webNavigation.getAllFrames({ tabId: ${tab} })`);
  assert.equal(all.length, 2); assert.equal(all[0].frameId, 0); assert.equal(all[1].parentFrameId, 0);
  await seen('webNavigation.onCommitted', d => d.tabId === tab && d.frameId === all[1].frameId);
  assert.match((await t.worker(id, `return chrome.scripting.executeScript({ target: { tabId: ${tab}, frameIds: [${all[1].frameId}] }, func: () => location.pathname })`))[0].result, /two/);
});
test('the button: badge, title, icon, popup, click', async () => {
  const tab = await t.open(site.at('six'));
  await t.worker(id, `await chrome.action.setBadgeText({ text: '7' }); await chrome.action.setBadgeText({ text: 'here', tabId: ${tab} }); await chrome.action.setBadgeBackgroundColor({ color: [255, 0, 0, 255] }); await chrome.action.setIcon({ imageData: new ImageData(new Uint8ClampedArray(16 * 16 * 4).fill(200), 16, 16) })`);
  const at = n => t.run((_e, [id, n]) => globalThis.ext.list(globalThis.kit.tabs.find(t => t.contents.id === n)?.contents).find(i => i.id === id), [id, n]);
  assert.deepEqual((await at(tab)).badge, { text: 'here', colour: 'rgba(255, 0, 0, 1)', ink: '#ffffff' }); assert.equal((await at(-1)).badge.text, '7');
  assert.notEqual((await at(tab)).icon, `data:image/png;base64,${PNG.toString('base64')}`);
  await t.worker(id, `return chrome.action.setIcon({ path: '../i.png' })`); assert.equal((await at(tab)).icon, `data:image/png;base64,${PNG.toString('base64')}`);
  await t.page(`location.href = '/two'`); await t.until('the badge of the old page to go', async () => (await at(tab)).badge.text === '7');
  const click = () => t.run((_e, [id, n]) => globalThis.ext.click(id, globalThis.kit.tabs.find(t => t.contents.id === n).contents), [id, tab]);
  await click();
  const popup = await t.until('the popup', () => t.run(() => { const p = globalThis.kit.popups[0]; return p && p.view.webContents.getTitle().startsWith('http') && p.view.getBounds().height === 120 && { title: p.view.webContents.getTitle(), ...p.view.getBounds() }; }));
  assert.equal(popup.title, site.at('six', '/two')); assert.deepEqual([popup.width, popup.height], [240, 120]);
  await t.inPage(`chrome-extension://${id}/popup.html`, 'setTimeout(() => close(), 20)'); await t.until('it to close', () => t.run(() => !globalThis.kit.popups.length));
  await t.worker(id, `return chrome.action.setPopup({ popup: '' })`); await click(); assert.equal((await seen('action.onClicked'))[1].id, tab);
  await t.worker(id, `return chrome.action.setPopup({ popup: 'popup.html' })`);
});
test('context menus and shortcuts', async () => {
  const menu = (params, pick) => t.run((_e, [params, pick]) => { const wc = globalThis.kit.tabs.find(t => t.active).contents, items = globalThis.ext.contextMenuItems(wc, { mediaType: 'none', pageURL: wc.getURL(), linkURL: '', srcURL: '', selectionText: '', isEditable: false, frame: wc.mainFrame, ...params }); if (pick) items.find(i => i.label === pick).click(); return items.map(i => i.label); }, [params, pick]);
  assert.deepEqual(await menu({ selectionText: 'kudzu' }), ['Look up "kudzu"']); assert.deepEqual(await menu({ linkURL: 'https://elsewhere.example/' }), []);
  assert.deepEqual(await menu({ linkURL: 'http://a.localhost/' }, 'About this link'), ['About this link']);
  assert.equal((await seen('contextMenus.onClicked'))[1].linkUrl, 'http://a.localhost/');
  await menu({}, 'Tick'); assert.deepEqual((await seen('contextMenus.onClicked', i => i.menuItemId === 'tick')).slice(1)[0].checked, true);
  const press = i => t.run((_e, i) => globalThis.ext.shortcut({ type: 'keyDown', control: false, alt: false, shift: false, meta: false, ...i }, globalThis.kit.tabs.find(t => t.active).contents), i);
  assert.equal(await press({ control: true, key: 'y', code: 'KeyY' }), false); assert.equal(await press({ control: true, shift: true, key: 'Y', code: 'KeyY' }), true); assert.equal((await seen('commands.onCommand'))[1], 'go');
  assert.equal(await press({ alt: true, shift: true, key: 'K', code: 'KeyK' }), true); await t.until('the popup by key', () => t.run(() => globalThis.kit.popups.length === 1));
});
test('cookies, only where it may', async () => {
  await t.worker(id, `return chrome.cookies.set({ url: 'http://one.localhost/', name: 'a', value: 'b' })`);
  assert.equal((await t.worker(id, `return chrome.cookies.get({ url: 'http://one.localhost/', name: 'a' })`)).value, 'b'); await seen('cookies.onChanged', c => c.cookie.name === 'a');
  await assert.rejects(t.worker(id, `return chrome.cookies.get({ url: 'https://bank.example/', name: 'a' })`), /No host permissions/);
  await t.run(() => globalThis.ses.cookies.set({ url: 'https://bank.example/', name: 'secret', value: '1' }));
  assert.ok(!(await t.worker(id, `return chrome.cookies.getAll({})`)).some(c => c.name === 'secret'));
});
test('user scripts run apart from the page and can talk home', async () => {
  await t.worker(id, `await chrome.userScripts.configureWorld({ messaging: true }); await chrome.userScripts.register([
    { id: 'iso', matches: ['http://*.localhost/*'], runAt: 'document_start', js: [{ code: 'window.mine = 1; chrome.runtime.sendMessage("yo").then(r => { const say = () => document.documentElement ? document.documentElement.dataset.us = JSON.stringify([r, typeof chrome.storage]) : setTimeout(say); say(); }); chrome.runtime.onMessage.addListener((m, s, r) => r("script got " + m));' }] },
    { id: 'main', world: 'MAIN', matches: ['http://*.localhost/*'], js: [{ code: 'window.inMain = 1' }] }])`);
  const tab = await t.open(site.at('seven')), [r, storage] = JSON.parse(await t.until('the user script', () => t.page('document.documentElement.dataset.us')));
  assert.deepEqual(r, { hello: 'yo', from: site.at('seven') }); assert.equal(storage, 'undefined');
  assert.equal(await t.page('typeof mine + inMain'), 'undefined1');
  assert.equal(await t.page('typeof __userScriptBridge + typeof chrome?.runtime?.sendMessage'), 'undefinedundefined');
  assert.equal((await t.worker(id, `return chrome.userScripts.execute({ target: { tabId: ${tab} }, js: [{ code: 'window.mine + 1' }] })`))[0].result, 2);
  await assert.rejects(t.worker(id, `return chrome.userScripts.register([{ id: 'iso', matches: ['<all_urls>'], js: [{ code: '1' }] }])`), /Duplicate/);
});
test('pages cannot reach the bridge, and strangers cannot speak for an extension', async () => {
  await t.open(site.at('eight'));
  assert.equal(await t.page('typeof chrome === "undefined" || !chrome.tabs && !chrome.webstorePrivate'), true);
  assert.equal(await t.run(async () => { const f = globalThis.kit.tabs.find(t => t.active).contents.mainFrame; return f.url.startsWith('http') && globalThis.ses.getPreloadScripts().filter(p => p.id !== 'crx-userscripts').every(p => p.matches?.length); }), true);
});
test('options, and asking for more', async () => {
  await t.worker(id, `return chrome.runtime.openOptionsPage()`); await t.until('the options page', () => t.run(() => globalThis.kit.tabs.find(t => t.active).contents.getTitle() === 'Options'));
  assert.equal(await t.worker(id, `return chrome.permissions.contains({ permissions: ['alarms'] })`), false);
  await assert.rejects(t.worker(id, `return chrome.permissions.request({ permissions: ['downloads'] })`), /Only permissions specified/);
  await assert.rejects(t.worker(id, `return chrome.permissions.request({ permissions: ['alarms'] })`), /loaded from a folder|user gesture/);
});
test('sets of filter rules in a manifest are on from the start, and a later choice lasts', async () => {
  const js = k => ({ headers: { 'content-type': 'text/javascript' }, html: `window.${k} = 1` }), rule = f => [{ id: 1, action: { type: 'block' }, condition: { urlFilter: f, resourceTypes: ['script'] } }];
  const own = await web({ '/': '<!doctype html><title>Rules</title><script src="/a.js"></script><script src="/b.js"></script>', '/a.js': js('a'), '/b.js': js('b') }), made = [];
  const kind = (name, more) => { const at = extension({ 'manifest.json': { manifest_version: 3, name, version: '1', permissions: ['declarativeNetRequest'], declarative_net_request: { rule_resources: [{ id: 'a', enabled: true, path: 'a.json' }, { id: 'b', enabled: false, path: 'b.json' }] }, ...more }, 'a.json': rule('/a.js'), 'b.json': rule('/b.js'), 'w.js': 'globalThis.first = chrome.declarativeNetRequest.getEnabledRulesets()' }); made.push(at); return at; };
  let b = await start(), n = 0;
  const load = at => b.run((_e, at) => globalThis.ext.loadUnpacked(at).then(i => i.id), at), ran = async () => { await b.open(own.at('r' + n++)); return b.page(`['a', 'b'].filter(k => window[k]).join()`); };
  try {
    const plain = await load(kind('No worker')); assert.equal(await ran(), 'b');
    assert.deepEqual(await b.run(() => globalThis.ext.filtering), [{ id: plain, name: 'No worker' }]);
    await b.run((_e, id) => globalThis.ext.remove(id), plain); assert.equal(await ran(), 'a,b');
    const id = await load(kind('Worker', { background: { service_worker: 'w.js' } })); assert.equal(await ran(), 'b');
    assert.deepEqual(await b.worker(id, 'return first'), ['a']); // also what its first line sees
    await b.worker(id, `return chrome.declarativeNetRequest.updateEnabledRulesets({ enableRulesetIds: ['b'], disableRulesetIds: ['a'] })`); assert.equal(await ran(), 'a');
    await b.run(() => globalThis.ext.flush()); const { profile } = b; await b.end(true); b = await start(profile); assert.equal(await ran(), 'a');
    // A listener of the browser's own silences them all, and taking it away brings them back.
    await b.run(() => globalThis.ses.webRequest.onBeforeRequest((_d, go) => go({}))); assert.equal(await ran(), 'a,b');
    await b.run(() => globalThis.ses.webRequest.onBeforeRequest(null)); assert.equal(await ran(), 'a');
  } finally { await b.end(); own.stop(); for (const at of made) rmSync(at, { recursive: true, force: true }); }
});
test('off, on, and kept over a restart; then removed with all it had', async () => {
  await t.worker(id, `return Promise.all([chrome.storage.local.set({ kept: 1 }), chrome.storage.sync.set({ too: 2 })])`);
  await t.run((_e, id) => globalThis.ext.setEnabled(id, false), id); assert.equal((await t.info(id)).enabled, false); await t.until('its worker and pages to end', async () => !(await t.targets()).some(x => x.url.includes(id)));
  await t.run((_e, id) => globalThis.ext.setEnabled(id, true), id); await t.worker(id, 'return 1');
  await t.run((_e, id) => { globalThis.ext.setPinned(id, true); return globalThis.ext.flush(); }, id);
  const { profile } = t; await t.end(true); t = await start(profile);
  const i = await t.info(id); assert.ok(i.enabled && i.pinned && !i.error);
  await seen('runtime.onStartup'); assert.ok(!(await t.worker(id, 'return seen')).some(([n]) => n === 'runtime.onInstalled'));
  assert.deepEqual(await t.worker(id, `return [(await chrome.storage.local.get()).kept, (await chrome.storage.sync.get()).too, (await chrome.userScripts.getScripts()).length]`), [1, 2, 2]);
  await t.open(site.at('nine')); assert.deepEqual(await t.run(() => { const wc = globalThis.kit.tabs.find(t => t.active).contents; return globalThis.ext.contextMenuItems(wc, { mediaType: 'none', pageURL: wc.getURL(), selectionText: 'x', frame: wc.mainFrame }).map(i => i.label); }), ['Look up "x"']);
  await t.run((_e, id) => globalThis.ext.remove(id), id);
  assert.deepEqual(await t.run(() => globalThis.ext.list()), []); assert.deepEqual(readdirSync(join(profile, 'extensions')).filter(f => f !== 'extensions.json'), []);
  assert.ok(!existsSync(join(profile, 'Partitions/main/Local Extension Settings', id)));
  await wait(200);
});
