import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { newProfile, start, wait, web } from './harness.mjs';

let k, w, config;
before(async () => {
  w = await web({
    '/a': '<title>Ants</title>', '/b': '<title>Bees</title>', '/find': ({ url }) => `<title>results for ${url.searchParams.get('q')}</title>`,
    '/words': '<title>words</title><p>one fish two fish red fish</p>', '/file': { headers: { 'content-disposition': 'attachment; filename="r&d plan.bin"', 'content-type': 'application/octet-stream' }, html: 'x'.repeat(5000) },
    '/to': '<title>to</title><a id=a href="/file" style="display:block;height:60px">go</a>', '/ask': '<title>ask</title><button id=b style="width:90px;height:40px" onclick="document.title = prompt(`Your name?`, `nobody`)">b</button>',
    '/auth': ({ req }) => req.headers.authorization === 'Basic ' + btoa('me:pw') ? '<title>let in</title>' : { status: 401, headers: { 'www-authenticate': 'Basic realm="the shed"' }, html: 'no' },
  });
  config = newProfile();
  const p = join(config, 'BraveSoftware/Brave-Browser/Default'); mkdirSync(p, { recursive: true });
  writeFileSync(join(p, 'Bookmarks'), JSON.stringify({ roots: { bookmark_bar: { type: 'folder', name: 'bar', children: [{ type: 'url', name: 'Old friend', url: 'https://friend.example/' }, { type: 'folder', name: 'Trees', children: [{ type: 'url', name: 'Oak', url: 'https://oak.example/' }] }] }, other: { type: 'folder', name: '', children: [] } } }));
  const db = new DatabaseSync(join(p, 'History'));
  db.exec("create table urls(id integer primary key, url text, title text, visit_count int, typed_count int, last_visit_time int, hidden int)");
  db.prepare("insert into urls(url, title, visit_count, last_visit_time, hidden) values('https://moss.example/x', 'Moss', 7, ?, 0)").run(BigInt(Date.now() - 864e5 + 11644473600000) * 1000n); db.close();
  k = await start(undefined, { env: { XDG_CONFIG_HOME: config } });
  await k.act('set', 'downloads', join(k.profile, 'got'));
  await k.act('set', 'engineUrl', w.at('engine', '/find?q=%s')); await k.act('set', 'engine', 'custom');
});
after(async () => { await k?.end(); w?.stop(); });
const ground = () => k.ui('document.getElementById("ground").innerText');

test('typing in the bar goes to addresses, searches for the rest, and finishes what you have been to', async () => {
  await k.go(w.at('garden', '/a')); await k.go(w.at('garden', '/b'));
  await k.key('l', 'control'); await k.until('the bar', () => globalThis.kudzu.front.overlay === 'omni'); await wait(80);
  assert.equal(await k.ui('document.activeElement.value.slice(document.activeElement.selectionStart, document.activeElement.selectionEnd)'), w.at('garden', '/b'), 'the address is there, selected');
  await k.type('gard');
  await k.until('the rest of it', () => globalThis.kudzu.front.ui.webContents.executeJavaScript('document.activeElement.value.length > 6'));
  assert.match(await k.ui('document.activeElement.value'), new RegExp(`^garden\\.localhost:${w.port}$`));
  await k.key('Return'); await k.at(w.at('garden', '/'));
  await k.key('l', 'control'); await k.until('the bar', () => globalThis.kudzu.front.overlay === 'omni'); await wait(80);
  await k.type('red ants'); await k.key('Return'); await k.at(w.at('engine', '/find?q=red%20ants'));
  assert.equal((await k.state()).tabs.length, 1);
});
test('Escape leaves the page alone; Alt+Enter opens a tab', async () => {
  const url = (await k.state()).current.url;
  await k.press('#address .text'); await k.until('the bar', () => globalThis.kudzu.front.overlay === 'omni'); await wait(80); await k.type('zzz'); await k.key('Escape');
  await k.until('it to go', () => !globalThis.kudzu.front.overlay); assert.equal((await k.state()).current.url, url);
  await k.key('l', 'control'); await k.until('the bar', () => globalThis.kudzu.front.overlay === 'omni'); await wait(80); await k.type(`garden.localhost:${w.port}/a`); await k.key('Return', 'alt');
  await k.until('a second tab', () => globalThis.kudzu.front.tabs.length === 2);
});
test('open tabs, bookmarks and history are all found', async () => {
  await k.go(w.at('garden', '/b'), true); await k.act('star'); await k.until('the panel', () => globalThis.kudzu.front.overlay === 'star'); await k.act('overlay', null);
  await k.go(w.at('garden', '/a'), true);
  const kinds = async q => (await k.act('ask', q, 'omni')).map(f => f.kind).filter(x => x !== 'search');
  assert.deepEqual(await kinds('bees'), ['tab'], 'a page is listed once, as the tab it is open in');
  await k.run(() => globalThis.kudzu.store.addBookmark(2, 'Beetles', 'https://beetles.example/')); assert.deepEqual(await kinds('beetles'), ['bookmark']); await k.run(() => globalThis.kudzu.removeBookmark(globalThis.kudzu.store.bookmarks().find(b => b.title === 'Beetles').id));
  await k.key('a', 'control', 'shift'); await k.until('the list', () => globalThis.kudzu.front.overlay === 'tabs'); await wait(80); await k.type('bee'); await wait(120); await k.key('Return');
  await k.until('that tab', () => globalThis.kudzu.front.active.title === 'Bees');
});
test('bookmarks: the bar, folders, editing, moving, out and in again', async () => {
  await k.act('set', 'bookmarksBar', true);
  await k.until('it on the bar', () => globalThis.kudzu.front.ui.webContents.executeJavaScript('document.getElementById("marks").innerText.includes("Bees")'));
  const [bees] = await k.act('bookmarks');
  void k.act('newFolder', 1); await k.until('the question', () => globalThis.kudzu.front.dialog); await wait(100); await k.type('Insects'); await k.key('Return');
  const folder = await k.until('the folder', () => globalThis.kudzu.store.bookmarks().find(b => b.title === 'Insects')?.id);
  await k.act('setBookmark', bees.id, { title: 'Bees & "wasps" <3', parent: folder });
  await k.act('setBookmark', folder, { parent: folder }); // not into itself
  const file = join(k.profile, 'b.html');
  await k.run(({ dialog }, f) => { dialog.showSaveDialog = async () => ({ filePath: f }); dialog.showOpenDialog = async () => ({ filePaths: [f] }); }, file);
  await k.act('exportBookmarks'); assert.match(readFileSync(file, 'utf8'), /NETSCAPE-Bookmark-file-1/);
  assert.equal(await k.act('importBookmarks'), 0, 'nothing twice');
  await k.act('removeBookmark', folder); assert.equal((await k.act('bookmarks')).length, 0, 'a folder takes its own with it');
  assert.equal(await k.act('importBookmarks'), 1);
  const back = await k.act('bookmarks'); assert.deepEqual(back.map(b => b.title).sort(), ['Bees & "wasps" <3', 'Insects']);
  assert.equal(back.find(b => b.url).parent, back.find(b => !b.url).id);
});
test('bookmarks and history come over from another browser', async () => {
  const [brave] = await k.act('browsers'); assert.equal(brave.name, 'Brave');
  assert.deepEqual(await k.act('importFrom', brave.path), { bookmarks: 2, visits: 1 });
  assert.deepEqual(await k.act('importFrom', brave.path), { bookmarks: 0, visits: 0 });
  assert.equal((await k.act('ask', 'moss', 'omni')).filter(f => f.kind === 'past').at(-1).url, 'https://moss.example/x');
  assert.equal(await k.act('importFrom', '/etc'), null, 'only from places that were offered');
});
test('history can be looked through and cleared', async () => {
  await k.key('h', 'control'); await k.until('the page', () => globalThis.kudzu.front.active.inner === 'history');
  await k.until('its rows', () => globalThis.kudzu.front.ui.webContents.executeJavaScript('document.querySelectorAll(".item").length > 3')); assert.match(await ground(), /Yesterday[^]*Moss/);
  const n = (await k.act('history', '')).length; await k.act('removeVisits', [(await k.act('history', 'moss'))[0].id]); assert.equal((await k.act('history', '')).length, n - 1);
  await k.press('.actions button'); await k.until('the panel', () => globalThis.kudzu.front.overlay === 'clear'); await k.says('over', /Kept sites’ data too/);
  await k.press('.sheet .main'); await k.until('it to be empty', () => !globalThis.kudzu.store.history('', Infinity, 9).some(v => v.at > Date.now() - 36e5));
});
test('downloads are saved, listed, and never written over', async () => {
  await k.go(w.at('files', '/to'), true); await k.click('#a');
  const file = join(k.profile, 'got', 'r&d plan.bin');
  await k.until('the file', () => globalThis.kudzu.downloads.list(false)[0]?.state === 'done'); assert.equal(readFileSync(file, 'utf8').length, 5000);
  assert.equal((await k.state()).current.url, w.at('files', '/to'), 'the page stands');
  await k.click('#a'); await k.until('the second', () => globalThis.kudzu.downloads.list(false).filter(d => d.state === 'done').length === 2); assert.ok(existsSync(join(k.profile, 'got', 'r&d plan (1).bin')));
  await k.press('.dls'); await k.until('the panel', () => globalThis.kudzu.front.overlay === 'downloads'); await k.says('over', /r&d plan \(1\)\.bin[^]*5 kB/); await k.act('overlay', null);
  await k.key('j', 'control'); await k.until('the page', () => globalThis.kudzu.front.active.inner === 'downloads'); await k.act('clearDownloads'); assert.equal((await k.act('downloads')).length, 0); assert.ok(existsSync(file));
});
test('finding words on a page', async () => {
  await k.go(w.at('files', '/words'), true); await k.key('f', 'control'); await k.until('the field', () => globalThis.kudzu.front.finding); await wait(100); await k.type('fish');
  await k.until('the count', () => globalThis.kudzu.front.ui.webContents.executeJavaScript('document.getElementById("hits")?.textContent === "1 of 3"'));
  await k.key('Return'); await k.until('the next', () => globalThis.kudzu.front.ui.webContents.executeJavaScript('document.getElementById("hits")?.textContent === "2 of 3"'));
  await k.key('Escape'); await k.until('it to go', () => !globalThis.kudzu.front.finding);
});
test('a page can ask for a line of text, and a server for a password', async () => {
  await k.go(w.at('files', '/ask'), true); void k.click('#b'); await k.until('the question', () => globalThis.kudzu.front.dialog); await wait(120);
  await k.key('a', 'control'); await k.type('robin'); await k.key('Return'); await k.until('the answer', () => globalThis.kudzu.front.active.title === 'robin');
  void k.act('visit', w.at('files', '/auth')); await k.until('the lock', () => globalThis.kudzu.front.dialog?.text.includes('the shed')); await k.act('dialog', { user: 'me', pass: 'pw' });
  await k.at(w.at('files', '/auth')); assert.equal((await k.state()).current.title, 'let in');
});
test('Kudzu\'s own pages open once each, and settings hold', async () => {
  for (const [page, words] of [['settings', /Search engine/], ['bookmarks', /Bring in from Brave/], ['passwords', /Bring in passwords/], ['extensions', /Chrome Web Store/], ['downloads', /Nothing downloaded/]]) {
    await k.act('inner', page); await k.until(page, (_e, p) => globalThis.kudzu.front.active.inner === p, page);
    await k.until('its words', (_e, s) => globalThis.kudzu.front.ui.webContents.executeJavaScript(`new RegExp(${JSON.stringify(s)}).test(document.getElementById("ground").innerText)`), words.source);
  }
  const n = (await k.state()).tabs.length; await k.act('inner', 'settings'); assert.equal((await k.state()).tabs.length, n);
  await k.press('[aria-label="Bookmarks bar"].switch'); await k.until('it off', () => !globalThis.kudzu.store.settings.bookmarksBar);
  const errors = await k.run(() => globalThis.uiErrors ?? []); assert.deepEqual(errors, []);
});
test('a folder on the bar folds out', async () => {
  const at = await k.run(() => { const s = globalThis.kudzu.store, f = s.addBookmark(1, 'Lawn', null); s.addBookmark(f, 'Grass', 'https://grass.example/'); s.addBookmark(f, 'Deeper', null); return f; });
  await k.act('folderMenu', at); assert.deepEqual(await k.run(() => globalThis.kudzu.menus.last.map(i => i.submenu ? i.submenu[0].label : i.label)), ['Grass', 'Empty']);
});
test('a page sees the screen only when something was chosen for it', async () => {
  await k.go(w.at('files', '/a'), true);
  await k.run(({ dialog, desktopCapturer }) => { desktopCapturer.getSources = async () => [{ id: 'screen:0:0', name: 'Whole screen' }, { id: 'window:1:0', name: 'Letters' }]; dialog.showMessageBox = async (_w, o) => { globalThis.shown = o.buttons; return { response: o.cancelId }; }; });
  await k.page('document.body.textContent = "x"'); await k.mouse('page', { x: 50, y: 50 });
  const ask = async yes => { await k.page('window.got = null; navigator.mediaDevices.getDisplayMedia({ video: true }).then(() => { got = "seen"; }, e => { got = e.name; }); 0'); await k.until('the question', () => /see your screen/.test(globalThis.kudzu.front.active.asks[0]?.text)); await k.act('answer', yes); return k.until('an answer', () => globalThis.kudzu.front.active.wc.executeJavaScript('got')); };
  assert.equal(await ask(false), 'NotAllowedError'); assert.equal(await k.run(() => globalThis.shown), undefined);
  assert.match(await ask(true), /Error/);
  assert.deepEqual(await k.run(() => globalThis.shown), ['Whole screen', 'Letters', 'Nothing']);
});
