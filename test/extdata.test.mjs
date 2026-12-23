// The browser's own data and settings, as extensions with the permission see them.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newProfile, start, wait, web } from './harness.mjs';

let k, w, dir, ids, down;
const make = (name, manifest, files = {}) => { mkdirSync(join(dir, name)); for (const [f, body] of Object.entries({ 'manifest.json': JSON.stringify({ manifest_version: 3, name, version: '1.0', options_page: 'o.html', ...manifest }), 'o.html': `<title>${name}</title>`, ...files })) writeFileSync(join(dir, name, f), body); };
const load = async name => {
  await k.run(({ dialog }, at) => { dialog.showMessageBox = async () => ({ response: 0 }); dialog.showOpenDialog = async () => ({ filePaths: [at] }); }, join(dir, name));
  await k.act('ext:unpacked'); return (await k.state()).extensions.find(x => x.name === name).id;
};
const open = async name => { await k.act('visit', w.at('blank'), true); await k.act('ext:options', ids[name]); await k.until('its page', (_e, n) => globalThis.kudzu.front.active.title === n && !globalThis.kudzu.front.active.loading, name); };
/** Run in a page of the extension that is not in front. */
const as = (name, code) => k.run(async (_e, [id, code]) => { const t = [...globalThis.kudzu.tabs()].find(t => t.wc?.getURL().startsWith(`chrome-extension://${id}/`)); return t.wc.executeJavaScript(`(async () => { ${code} })().catch(e => ({ error: e.message }))`, true); }, [ids[name], code]);
before(async () => {
  w = await web({ '/': ({ site }) => `<title>${site}</title>`, '/file.txt': { headers: { 'content-type': 'text/plain', 'content-disposition': 'attachment; filename="theirs.txt"' }, html: 'words' }, '/slow.bin': { headers: { 'content-type': 'application/octet-stream', 'content-length': '1000000' }, html: 'x' } });
  dir = mkdtempSync(join(tmpdir(), 'kudzu-test-')); down = join(dir, 'down'); mkdirSync(down);
  make('All', { permissions: ['tabs', 'history', 'bookmarks', 'sessions', 'topSites', 'tabGroups', 'downloads', 'privacy', 'proxy', 'favicon'] }); make('Other', { permissions: ['privacy', 'tabGroups'] }); make('None', { permissions: ['storage'] });
  k = await start(newProfile()); await k.act('set', 'downloads', down);
  ids = {}; for (const n of ['All', 'Other', 'None']) { ids[n] = await load(n); await open(n); }
});
after(async () => { await k?.end(); w?.stop(); if (dir) rmSync(dir, { recursive: true, force: true }); });

test('without the permission there is nothing, not even behind the shim', async () => {
  assert.deepEqual(await as('None', `return ['history', 'bookmarks', 'sessions', 'topSites', 'tabGroups', 'downloads', 'privacy', 'proxy'].filter(n => chrome[n])`), []);
  // what the page would have to say to go around the shim is refused in the browser itself
  const asked = await k.run(async (_e, id) => { const { ipcMain } = process.mainModule?.require('electron') ?? _e, wc = [...globalThis.kudzu.tabs()].find(t => t.wc?.getURL().includes(id)).wc, h = ipcMain._invokeHandlers.get('crx'), e = { type: 'frame', sender: wc, senderFrame: wc.mainFrame };
    return Promise.all([['history.search', [{}]], ['bookmarks.getTree', []], ['sessions.getRecentlyClosed', []], ['topSites.get', []], ['tabGroups.query', []], ['downloads.search', [{}]], ['favicon.get', ['https://a.example/']], ['setting.get', ['privacy.services.passwordSavingEnabled']], ['setting.set', ['proxy.settings', { value: { mode: 'direct' } }]]].map(async ([n, a]) => (await h(e, n, a)).error)); }, ids.None);
  assert.equal(asked.length, 9); for (const e of asked) assert.match(String(e), /permission/);
});
test('history: found, told of, and removed; nothing of private windows', async () => {
  await as('All', `globalThis.told = []; chrome.history.onVisited.addListener(v => told.push(v.url)); chrome.history.onVisitRemoved.addListener(v => told.push(v))`);
  await k.go(w.at('first'), true); await k.go(w.at('second')); await k.go(w.at('first'));
  await k.key('n', 'control', 'shift'); await k.until('the window', () => globalThis.kudzu.front.private); await k.go(w.at('hidden')); await k.run(() => globalThis.kudzu.front.close()); await k.until('it to close', () => !globalThis.kudzu.front.private);
  const all = await as('All', `return chrome.history.search({ text: '' })`), first = all.find(v => v.url === w.at('first'));
  assert.deepEqual([first.title, first.visitCount], ['first', 2]); assert.ok(!all.some(v => v.url.includes('hidden')));
  assert.equal((await as('All', `return chrome.history.getVisits({ url: ${JSON.stringify(w.at('first'))} })`)).length, 2);
  assert.deepEqual((await as('All', `return chrome.history.search({ text: 'SECOND', maxResults: 5 })`)).map(v => v.url), [w.at('second')]);
  await as('All', `return chrome.history.deleteUrl({ url: ${JSON.stringify(w.at('first'))} })`); assert.equal(await k.run((_e, u) => globalThis.kudzu.store.one('select count(*) n from visits where url=?', u).n, w.at('first')), 0);
  const told = await as('All', 'return told'); assert.deepEqual(told.slice(0, 3), [w.at('first'), w.at('second'), w.at('first')]); assert.deepEqual(told.at(-1), { allHistory: false, urls: [w.at('first')] });
  assert.ok((await as('All', 'return chrome.topSites.get()')).some(s => s.url === w.at('second')));
});
test('icons of sites: from Kudzu\'s own, and never one that does not come', async () => {
  const data = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  await k.run((_e, [o, d]) => globalThis.kudzu.store.run('insert or replace into icons values(?,?,?)', o, d, 1), ['https://a.example', data]);
  assert.deepEqual(await as('All', `
    const at = u => chrome.runtime.getURL('/_favicon/') + '?size=32&pageUrl=' + encodeURIComponent(u), loaded = i => new Promise(r => { i.onload = () => r(i.src.slice(0, 15)); setTimeout(r, 3000, 'none'); });
    const one = new Image(), two = new Image(), box = document.createElement('div'), a = loaded(one), b = loaded(two); one.src = at('https://a.example/x'); two.src = at('https://b.example/');
    box.innerHTML = '<img src="' + at('https://a.example/') + '">'; const c = loaded(box.firstChild); document.body.append(box);
    const r = await fetch(at('https://a.example/')); return [await a, await b, await c, r.headers.get('content-type'), (await r.arrayBuffer()).byteLength]`),
    ['data:image/png;', 'data:image/svg+', 'data:image/png;', 'image/png', Buffer.from(data.split(',')[1], 'base64').length]);
});
test('a window is known before any page in it has loaded', async () => {
  await k.key('n', 'control'); await k.until('the window', () => globalThis.kudzu.windows.size === 2);
  const [all, last, front] = await as('All', 'return [(await chrome.windows.getAll()).map(w => w.id), (await chrome.windows.getLastFocused()).id, 0]').then(async r => [...r.slice(0, 2), await k.run(() => [...globalThis.kudzu.windows].map(w => w.base.id))]);
  assert.deepEqual(all.sort(), front.sort()); assert.ok(front.includes(last));
  await k.run(() => [...globalThis.kudzu.windows].at(-1).close()); await k.until('it to close', () => globalThis.kudzu.windows.size === 1);
});
test('bookmarks: the tree, changes both ways, and the two folders that stay', async () => {
  await as('All', `globalThis.told = []; for (const e of ['onCreated', 'onRemoved', 'onChanged', 'onMoved', 'onChildrenReordered']) chrome.bookmarks[e].addListener((id, i) => told.push([e, id, i]))`); await wait(100);
  const made = await as('All', `const f = await chrome.bookmarks.create({ title: 'Folder', parentId: '1' }), b = await chrome.bookmarks.create({ title: 'B', url: 'https://b.example/x', parentId: f.id }), a = await chrome.bookmarks.create({ title: 'A', url: 'https://a.example/', parentId: f.id, index: 0 }); return { f, a, b, kids: (await chrome.bookmarks.getChildren(f.id)).map(c => c.title) }`);
  assert.deepEqual(made.kids, ['A', 'B']); assert.equal(made.a.index, 0);
  const [root] = await as('All', 'return chrome.bookmarks.getTree()'); assert.deepEqual(root.children.map(c => [c.id, c.folderType]), [['1', 'bookmarks-bar'], ['2', 'other']]); assert.equal(root.children[0].children[0].children[1].url, 'https://b.example/x');
  await wait(150); await k.run((_e, id) => globalThis.kudzu.setBookmark(id, { title: 'By hand' }), +made.b.id); await wait(150);
  await as('All', `await chrome.bookmarks.move('${made.b.id}', { index: 0 }); await new Promise(r => setTimeout(r, 150)); await chrome.bookmarks.move('${made.a.id}', { parentId: '2' })`); await wait(150);
  assert.deepEqual((await as('All', `return chrome.bookmarks.search('hand')`)).map(b => b.url), ['https://b.example/x']); assert.equal((await as('All', `return chrome.bookmarks.search({ url: 'https://a.example' })`)).length, 1);
  assert.match((await as('All', `return chrome.bookmarks.remove('${made.f.id}')`)).error, /non-empty/); await as('All', `return chrome.bookmarks.removeTree('${made.f.id}')`); await wait(150);
  for (const does of [`remove('1')`, `update('2', { title: 'x' })`, `create({ title: 'x', url: 'javascript:alert(1)' })`, `create({ title: 'x', url: 'file:///etc/passwd' })`]) assert.ok((await as('All', `return chrome.bookmarks.${does}`)).error, does);
  const told = await as('All', 'return told.map(t => t[0])'); assert.deepEqual([...new Set(told)].sort(), ['onChanged', 'onChildrenReordered', 'onCreated', 'onMoved', 'onRemoved']);
});
test('groups of tabs: made, named, folded, and left', async () => {
  await as('All', `globalThis.told = []; for (const e of ['onCreated', 'onUpdated', 'onRemoved']) chrome.tabGroups[e].addListener(g => told.push([e, g.title])); chrome.tabs.onUpdated.addListener((id, c) => { if ('groupId' in c) told.push(['tab', c.groupId]); })`); await wait(100);
  await k.go(w.at('ga'), true); await k.go(w.at('gb'), true);
  const g = await as('All', `const t = await chrome.tabs.query({ url: ${JSON.stringify([w.at('ga'), w.at('gb')])} }); const id = await chrome.tabs.group({ tabIds: t.map(t => t.id) }); await new Promise(r => setTimeout(r, 100)); const g = await chrome.tabGroups.update(id, { title: 'Work', color: 'green', collapsed: true }); return { id, g, tabs: (await chrome.tabs.query({ groupId: id })).length }`);
  assert.deepEqual([g.g.title, g.g.color, g.g.collapsed, g.tabs], ['Work', 'green', true, 2]);
  const { groups } = await k.state(); assert.deepEqual([groups[0].name, groups[0].colour, groups[0].folded], ['Work', 'leaf', true]);
  await wait(150); await as('All', `const t = await chrome.tabs.query({ groupId: ${g.id} }); await chrome.tabs.ungroup(t.map(t => t.id))`); await wait(150);
  assert.deepEqual(await as('All', 'return chrome.tabGroups.query({})'), []); assert.equal((await k.state()).groups.length, 0);
  const told = await as('All', 'return told.filter(Array.isArray)'); assert.deepEqual([...new Set(told.map(t => t[0]))].sort(), ['onCreated', 'onRemoved', 'onUpdated', 'tab']);
});
test('closed tabs come back', async () => {
  await k.go(w.at('closing'), true); await k.act('close');
  await k.until('it to be gone', (_e, u) => globalThis.kudzu.closed.some(c => JSON.stringify(c).includes(u)), w.at('closing'));
  const [last] = await as('All', 'return chrome.sessions.getRecentlyClosed()'); assert.equal(last.tab.url, w.at('closing'));
  await as('All', `return chrome.sessions.restore('${last.tab.sessionId}')`); await k.at(w.at('closing')); assert.match((await as('All', `return chrome.sessions.restore('999')`)).error, /Invalid/);
});
test('downloads: where they were told to go and nowhere else, in the browser\'s own list', async () => {
  await as('All', `globalThis.told = []; chrome.downloads.onCreated.addListener(d => told.push(['created', d.id])); chrome.downloads.onChanged.addListener(d => { if (d.state) told.push([d.state.current, d.id]); })`); await wait(100);
  const id = await as('All', `return chrome.downloads.download({ url: '${w.at('files', '/file.txt')}', filename: 'sub/mine.txt' })`); assert.equal(typeof id, 'number', JSON.stringify(id));
  await k.until('the end', (_e, id) => globalThis.kudzu.downloads.list(false).find(d => d.id === id)?.state === 'done', id); assert.equal(readFileSync(join(down, 'sub/mine.txt'), 'utf8'), 'words'); await wait(400);
  const [d] = await as('All', `return chrome.downloads.search({ id: ${id} })`); assert.deepEqual([d.state, d.filename, d.exists], ['complete', join(down, 'sub/mine.txt'), true]);
  assert.deepEqual(await as('All', 'return told'), [['created', id], ['complete', id]]);
  for (const filename of ['../up.txt', '/etc/x', 'a/../../b']) assert.match((await as('All', `return chrome.downloads.download({ url: '${w.at('files', '/file.txt')}', filename: '${filename}' })`)).error ?? '', /Invalid filename/);
  assert.match((await as('All', `return chrome.downloads.download({ url: 'file:///etc/passwd' })`)).error, /Only http/); assert.match((await as('All', `return chrome.downloads.open(${id})`)).error, /permission/);
  const blob = await as('All', `return chrome.downloads.download({ url: URL.createObjectURL(new Blob(['made here'])), filename: 'blob.txt' })`); assert.equal(typeof blob, 'number', JSON.stringify(blob));
  await k.until('the end', (_e, id) => globalThis.kudzu.downloads.list(false).find(d => d.id === id)?.state === 'done', blob); assert.equal(readFileSync(join(down, 'blob.txt'), 'utf8'), 'made here');
  await as('All', `await chrome.downloads.removeFile(${id}); return chrome.downloads.erase({ id: ${id} })`); assert.ok(!existsSync(join(down, 'sub/mine.txt'))); assert.deepEqual(await as('All', `return chrome.downloads.search({ id: ${id} })`), []);
});
test('settings: held by the last that set them, and as they were when it lets go or is turned off', async () => {
  const at = () => k.run(() => { const s = globalThis.kudzu.store.settings; return [s.savePasswords, s.webrtc, s.suggest]; }), pw = 'chrome.privacy.services.passwordSavingEnabled';
  assert.deepEqual(await at(), [true, true, false]);
  assert.equal((await as('Other', `return ${pw}.get({})`)).levelOfControl, 'controllable_by_this_extension');
  await as('All', `await ${pw}.set({ value: false })`); assert.deepEqual(await at(), [false, true, false]); assert.equal((await as('Other', `return ${pw}.get({})`)).levelOfControl, 'controlled_by_other_extensions');
  await as('Other', `await ${pw}.set({ value: true })`); assert.deepEqual(await at(), [true, true, false]); await as('Other', `await ${pw}.clear({})`); assert.deepEqual(await at(), [false, true, false]);
  assert.match((await as('All', 'return chrome.privacy.services.searchSuggestEnabled.set({ value: true })')).error, /cannot have/); assert.match((await as('All', 'return chrome.privacy.websites.doNotTrackEnabled.set({ value: true })')).error, /cannot be changed/);
  await as('All', `await chrome.privacy.network.webRTCIPHandlingPolicy.set({ value: 'default' })`); assert.deepEqual(await at(), [false, false, false]);
  await k.act('ext:enable', ids.All, false); await k.until('the settings', () => globalThis.kudzu.store.settings.savePasswords && globalThis.kudzu.store.settings.webrtc);
  await k.act('ext:enable', ids.All, true); await k.until('them again', () => !globalThis.kudzu.store.settings.savePasswords); await open('All');
  await as('All', `await ${pw}.clear({}); await chrome.privacy.network.webRTCIPHandlingPolicy.clear({})`); assert.deepEqual(await at(), [true, true, false]);
});
test('a proxy: for every window, after a restart too, and gone with the extension', async () => {
  const seen = [], proxy = createServer((req, res) => { seen.push(req.url); res.writeHead(200, { 'content-type': 'text/html' }); res.end('<title>by proxy</title>'); }); await new Promise(r => proxy.listen(0, '127.0.0.1', r));
  try {
    const { port } = proxy.address(), via = 'http://far.example/';
    await as('All', `await chrome.proxy.settings.set({ value: { mode: 'fixed_servers', rules: { singleProxy: { scheme: 'http', host: '127.0.0.1', port: ${port} } } } })`); await k.act('set', 'https', false);
    await k.go(via, true); await k.until('it', () => globalThis.kudzu.front.active.title === 'by proxy');
    assert.match(await k.run(() => globalThis.kudzu.sites.secret.resolveProxy('http://far.example/')), /PROXY 127/);
    await k.quit(); k = await start(k.profile); await k.until('the proxy again', () => globalThis.kudzu.sites.main.resolveProxy('http://far.example/').then(p => p.startsWith('PROXY')));
    await open('All'); await as('All', `await chrome.proxy.settings.set({ value: { mode: 'pac_script', pacScript: { data: 'function FindProxyForURL(u, h) { return h === "x.example" ? "PROXY 127.0.0.1:9" : "DIRECT"; }' } } })`);
    assert.deepEqual(await k.run(() => Promise.all(['x', 'y'].map(h => globalThis.kudzu.sites.main.resolveProxy(`http://${h}.example/`)))), ['PROXY 127.0.0.1:9', 'DIRECT']);
    assert.match((await as('All', `return chrome.proxy.settings.set({ value: { mode: 'fixed_servers', rules: { singleProxy: { host: 'a;b' } } } })`)).error, /Invalid/); assert.match(await k.run(() => globalThis.kudzu.sites.main.resolveProxy('http://x.example/')), /:9/);
    await k.run(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 0 }); }); await k.act('ext:remove', ids.All); await k.until('no proxy', () => globalThis.kudzu.sites.main.resolveProxy('http://x.example/').then(p => p === 'DIRECT'));
  } finally { proxy.closeAllConnections(); proxy.close(); }
});
