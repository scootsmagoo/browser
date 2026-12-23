// Commands and their keys, the settings page, the page about sites, tasks, the reading list, the first start, sizes.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { start, wait, web } from './harness.mjs';
import { COMMANDS, comboOf, findCommands, holder, mayBind, told } from '../src/shared/commands.ts';

let k, w;
const image = { headers: { 'content-type': 'image/svg+xml' }, html: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"/>' };
before(async () => {
  w = await web({ '/': ({ url, req }) => `<title>${url.hostname}</title><p id=lang>${req.headers['accept-language']}</p><p style="font-size:4px" id=tiny>tiny</p>`, '/icon.svg': image, '/store': '<title>store</title><script>document.cookie = "a=1; max-age=9999"; caches.open("x").then(c => c.put("/x", new Response("y".repeat(9000))))</script>' });
  k = await start();
});
after(async () => { await k?.end(); w?.stop(); });
const zoomBy = by => k.run((_e, by) => globalThis.kudzu.front.zoom(by), by);
const zooms = () => k.run(() => globalThis.kudzu.store.all('select host from zooms').map(z => z.host).filter(h => h !== 'hoard.localhost'));
const TITLES = { settings: 'Settings', shortcuts: 'Keyboard shortcuts', sites: 'Sites', tasks: 'Task manager' };
const open = async name => { await k.act('inner', name); await k.drawn(`document.querySelector('.page h1')?.textContent === '${TITLES[name]}'`); };

test('the table of commands holds together', () => {
  const ids = COMMANDS.map(c => c.id), keys = COMMANDS.flatMap(c => [c.key, ...c.also ?? []]).filter(Boolean);
  assert.equal(new Set(ids).size, ids.length); assert.equal(new Set(keys).size, keys.length, 'no key does two things');
  for (const c of COMMANDS) assert.ok(c.key || c.act, c.id);
  assert.equal(comboOf({ key: 't', ctrl: true, alt: false, shift: true, meta: false }), 'Ctrl+Shift+T');
  for (const no of ['A', 'Shift+A', 'Ctrl+C', 'Ctrl+V', 'Ctrl+1', 'Enter', 'Ctrl+Shift', 'Escape', 'Alt+Tab']) assert.equal(mayBind(no), false, no);
  for (const yes of ['Ctrl+M', 'Alt+P', 'F8', 'Ctrl+Shift+Y']) assert.equal(mayBind(yes), true, yes);
  assert.equal(findCommands(COMMANDS, 'mute')[0].id, 'mute'); assert.equal(findCommands(COMMANDS, 'dark')[0].id, 'dark'); assert.equal(findCommands(COMMANDS, 'incog')[0].id, 'private-window');
  assert.equal(told('Reload (Ctrl+R)', { reload: 'F9' }), 'Reload (F9)'); assert.equal(told('Reload (Ctrl+R)', { reload: '' }), 'Reload'); assert.equal(told('Reload (Ctrl+R)', {}), 'Reload (Ctrl+R)');
  assert.equal(holder('F5', {}).id, 'reload');
});
test('every command with a key does something when that key is pressed', async () => {
  await k.go(w.at('site'));
  const lost = await k.run(() => {
    const win = globalThis.kudzu.front, { commands } = globalThis.kudzu.face, was = globalThis.setImmediate, out = [];
    globalThis.setImmediate = () => 0;
    const KEYS = { Plus: '+', Left: 'ArrowLeft', Right: 'ArrowRight' };
    try { for (const c of commands.find(win, '', 99)) for (const combo of [c.keys, ...commands.byId(c.typed).also ?? []].filter(Boolean)) { const parts = combo.split('+'), key = parts.pop(); if (!win.shortcut({ type: 'keyDown', key: KEYS[key] ?? key, control: parts.includes('Ctrl'), alt: parts.includes('Alt'), shift: parts.includes('Shift'), meta: false })) out.push(combo); } }
    finally { globalThis.setImmediate = was; }
    return out;
  });
  assert.deepEqual(lost, []);
});

test('Ctrl+K does what it is told', async () => {
  await k.go(w.at('site'));
  await k.key('k', 'control'); await k.drawn('document.activeElement === document.querySelector(".search input")');
  await k.type('mute'); await k.drawn('document.querySelector(".hit.at b")?.textContent === "Mute this tab"');
  await k.key('Return'); await k.until('silence', () => globalThis.kudzu.front.active.muted);
  assert.equal((await k.act('ask', 'mute', 'search'))[0].title, 'Unmute this tab');
  assert.ok((await k.act('ask', 'clear', 'search')).some(f => f.title === 'Clear browsing data' && f.keys === 'Ctrl+Shift+Delete'));
  await k.act('face:command', 'dark'); assert.equal((await k.state()).settings.theme, 'dark');
  await k.act('face:command', 'pin'); assert.equal((await k.state()).tabs[0].pinned, true); await k.act('face:command', 'pin');
  await k.act('face:command', 'mute'); await k.act('set', 'theme', 'system');
});

test('a shortcut can be changed by pressing it; a clash is shown; it can be put back', async () => {
  await open('shortcuts');
  const press = async id => { await k.ui(`document.querySelector('[data-key="${id}"]').scrollIntoView({ block: 'center' })`); await k.press(`[data-key="${id}"]`); await k.drawn('document.querySelector(".listening:focus")'); };
  await press('history'); await k.key('m', 'control');
  await k.until('the key', () => globalThis.kudzu.store.settings.keys.history === 'Ctrl+M');
  await press('downloads'); await k.key('r', 'control');
  await k.drawn('/Ctrl\\+R is “Reload”/.test(document.querySelector(".clash")?.textContent)');
  assert.equal((await k.state()).current.inner, 'shortcuts');
  await k.press('.clash .main');
  await k.until('both', () => { const { keys } = globalThis.kudzu.store.settings; return keys.downloads === 'Ctrl+R' && keys.reload === ''; });
  await k.go(w.at('site'));
  await k.key('h', 'control'); await wait(150); assert.equal((await k.state()).current.inner, null, 'the old key is the page\'s now');
  await k.key('m', 'control'); await k.until('history', () => globalThis.kudzu.front.active.inner === 'history');
  await k.key('r', 'control'); await k.until('downloads', () => globalThis.kudzu.front.active.inner === 'downloads');
  await k.run(() => globalThis.kudzu.menus.main(globalThis.kudzu.front));
  assert.equal(await k.run(() => { const find = items => { for (const i of items) { if (i.label === 'History') return i.accelerator; const s = i.submenu && find(i.submenu.items ?? i.submenu); if (s) return s; } }; return find(globalThis.kudzu.menus.last); }), 'Ctrl+M');
  await open('shortcuts'); await k.ui('[...document.querySelectorAll("button")].find(b => b.textContent === "Restore all").click()');
  await k.until('them back', () => !Object.keys(globalThis.kudzu.store.settings.keys).length);
});

test('the settings can be searched, whoever wrote the row', async () => {
  await open('settings');
  await k.ui('(e => { e.value = "font small"; e.value = "text smaller"; e.dispatchEvent(new Event("input")); })(document.querySelector(".page input[type=search]"))');
  assert.deepEqual(await k.ui('[...document.querySelectorAll(".sections section:not([hidden]) .set:not([hidden]) b")].map(b => b.textContent)'), ['No text smaller than']);
  await k.ui('(e => { e.value = "xyzzy"; e.dispatchEvent(new Event("input")); })(document.querySelector(".page input[type=search]"))');
  assert.equal(await k.ui('[...document.querySelectorAll(".sections .fine")].find(e => /No setting/.test(e.textContent)).hidden'), false);
  await k.ui('(e => { e.value = ""; e.dispatchEvent(new Event("input")); })(document.querySelector(".page input[type=search]"))');
});

test('the page about sites: what they may do and store, each to be changed or taken away', async () => {
  await k.go(w.at('hoard', '/store'), true);
  await zoomBy(1); await k.run((_e, o) => { globalThis.kudzu.sites.allow(o, 'geolocation', true, false); globalThis.kudzu.sites.setShield('hoard.localhost', false, false); globalThis.kudzu.sites.keep('hoard.localhost', true); }, w.at('hoard', ''));
  const of = async () => (await k.act('face:sites')).find(s => s.site === 'hoard.localhost');
  const s = await of();
  assert.deepEqual([s.kept, s.shield, s.allowed.length, s.zoom.length, s.cookies], [true, false, 1, 1, 1]);
  await k.until('its size', async () => (await globalThis.kudzu.face.act(globalThis.kudzu.front, 'stored', [['hoard.localhost']]))['hoard.localhost'] > 0);
  await open('sites'); await k.drawn('/B, /.test(document.querySelector("[data-site=\\"hoard.localhost\\"] summary")?.innerText)'); // drawn again once the sizes are known
  await k.press('[data-site="hoard.localhost"] summary');
  await k.drawn('!!document.querySelector("[data-site=\\"hoard.localhost\\"] select[aria-label^=Location]")');
  await k.ui('(e => { e.selectedIndex = 1; e.dispatchEvent(new Event("change")); })(document.querySelector("select[aria-label^=Location]"))');
  await k.until('it to be blocked', () => globalThis.kudzu.store.one("select allow from permissions where what='geolocation'")?.allow === 0);
  await k.act('face:site', 'hoard.localhost', 'ask', 'geolocation', w.at('hoard', '')); await k.act('face:site', 'hoard.localhost', 'shield', true); await k.act('face:site', 'hoard.localhost', 'zoom', 'hoard.localhost'); await k.act('face:site', 'hoard.localhost', 'wipe');
  const now = await of(); assert.deepEqual([now.kept, now.shield, now.allowed.length, now.zoom.length, now.cookies], [true, true, 0, 0, 0]);
});

test('a site keeps its zoom; the rest have the usual one', async () => {
  const zoom = () => k.run(() => Math.round(globalThis.kudzu.front.active.wc.getZoomFactor() * 100));
  await k.act('set', 'zoom', 110);
  await k.go(w.at('one'), true); assert.equal(await zoom(), 110);
  await zoomBy(1); const own = await zoom(); assert.ok(own > 110);
  await k.go(w.at('two')); assert.equal(await zoom(), 110);
  await k.go(w.at('one')); assert.equal(await zoom(), own);
  await zoomBy(0); assert.equal(await zoom(), 110); assert.deepEqual(await zooms(), []);
  await k.act('set', 'zoom', 100); assert.equal(await zoom(), 100);
});

test('the smallest text, and from the next start the languages, reach the pages', async () => {
  const one = await start();
  try {
    await one.act('set', 'languages', 'de, fr-CA, <x>'); await one.act('set', 'minFont', 14);
    await one.go(w.at('text'), true);
    assert.ok(await one.page('document.getElementById("tiny").getBoundingClientRect().height') >= 14);
    await one.quit();
    const two = await start(one.profile);
    try {
      await two.go(w.at('lang'), true);
      assert.match(await two.page('document.getElementById("lang").textContent'), /^de,fr-CA;q=0\.9/);
      assert.deepEqual((await two.page('[...navigator.languages]')).slice(0, 2), ['de', 'fr-CA']);
    } finally { await two.quit(); }
  } finally { await one.end(); }
});

test('the interface can be made larger, and the page makes room', async () => {
  await k.go(w.at('site'));
  const at = () => k.run(() => { const { x, y } = globalThis.kudzu.front.active.view.getBounds(); return [x, y]; }), was = await at();
  await k.act('set', 'uiZoom', 150); await wait(100);
  assert.deepEqual(await at(), was.map(n => Math.round(n * 1.5)));
  const bar = await k.ui('(r => [r.left, r.bottom])(document.getElementById("bar").getBoundingClientRect())');
  assert.deepEqual(bar.map(n => Math.round(n * 1.5)), await at());
  await k.run(() => globalThis.kudzu.openWindow({})); await k.until('it in a new window', () => { const wc = globalThis.kudzu.front.ui.webContents; return globalThis.kudzu.windows.size === 2 && !wc.isLoading() && wc.getZoomFactor() === 1.5; });
  await k.run(() => globalThis.kudzu.front.close()); await k.until('it to close', () => globalThis.kudzu.windows.size === 1);
  await k.act('set', 'uiZoom', 100);
});

test('the reading list: kept, marked, taken off; nothing from a private window', async () => {
  await k.go(w.at('essay'));
  await k.act('face:later'); assert.ok((await k.state()).current.later);
  await k.drawn('[...document.querySelectorAll("#address .chip")].some(e => /Mark as read/.test(e.textContent))');
  let [one] = await k.act('face:reading'); assert.equal(one.url, w.at('essay'));
  await k.act('face:setRead', one.id, true); assert.equal((await k.state()).current.later, null);
  await k.run(() => globalThis.kudzu.openWindow({ private: true })); await k.until('the window', () => globalThis.kudzu.front.private && globalThis.kudzu.front.active);
  await k.go(w.at('secret')); await k.act('face:later'); await zoomBy(1);
  assert.equal((await k.act('face:reading')).length, 1); assert.deepEqual(await zooms(), []);
  await k.run(() => globalThis.kudzu.front.close()); await k.until('it to close', () => !globalThis.kudzu.front.private);
  await k.act('face:unlist', one.id); assert.equal((await k.act('face:reading')).length, 0);
});

test('the task manager ends a page, and only a page', async () => {
  await k.go(w.at('heavy'), true);
  const all = await k.act('face:tasks'), mine = all.find(t => t.name === 'heavy.localhost');
  assert.ok(mine?.mayEnd && mine.memory > 1e6); assert.ok(all.filter(t => t.kind === 'Kudzu').every(t => !t.mayEnd));
  const own = all.find(t => t.name === 'The browser itself').pid;
  await k.act('face:endTask', own); await k.act('face:endTask', mine.pid);
  await k.until('it to be gone', async (_e, pid) => !(await globalThis.kudzu.face.tasks()).some(t => t.pid === pid), mine.pid);
  await open('tasks'); await k.drawn('document.querySelectorAll(".tasks tbody tr").length > 3');
});

test('a new tab with the most-used sites; one can be taken off and brought back; the home button', async () => {
  await k.run(() => { for (const [i, s] of ['oak.example', 'pine.example', 'fir.example'].entries()) globalThis.kudzu.store.run('insert into sites(site, visits, first_at, last_at) values(?,?,?,?)', s, 9 - i, Date.now(), Date.now()); });
  await k.act('set', 'newTab', 'plain'); await k.act('new'); await k.drawn('document.querySelectorAll(".tile").length > 1');
  const name = await k.ui('document.querySelector(".tile span:last-child").textContent');
  await k.press('.tile .x'); await k.until('it to be off', () => globalThis.kudzu.store.settings.offTiles.length === 1);
  await k.act('new'); await k.drawn('!!document.querySelector(".tile")'); assert.equal((await k.ui('[...document.querySelectorAll(".tile span:last-child")].map(e => e.textContent)')).includes(name), false);
  await k.act('set', 'homeButton', true); await k.act('set', 'home', w.at('home')); await k.press('#bar [aria-label^="Home"]'); await k.at(w.at('home'));
  await k.run(async ({ dialog, nativeImage }, dir) => {
    const { writeFileSync } = process.getBuiltinModule('fs'), was = dialog.showOpenDialog, file = dir + '/mine.png';
    writeFileSync(file, nativeImage.createFromBitmap(Buffer.alloc(3000 * 20 * 4, 90), { width: 3000, height: 20 }).toPNG());
    dialog.showOpenDialog = async () => ({ filePaths: [file] }); try { await globalThis.kudzu.face.act(globalThis.kudzu.front, 'choosePicture', []); } finally { dialog.showOpenDialog = was; }
  }, k.profile);
  await k.act('set', 'newTab', 'picture'); await k.act('new'); await k.drawn('document.querySelector(".picture")?.naturalWidth === 2560');
  await k.act('set', 'newTab', 'garden'); await k.act('set', 'homeButton', false);
});

test('the lock can be dragged to the bookmarks bar; what does not fit there is behind the arrow', async () => {
  await k.act('set', 'bookmarksBar', true); await k.go(w.at('oak'));
  const drop = (from, to) => k.ui(`(() => { const d = new DataTransfer(), at = document.querySelector(${JSON.stringify(to)}), fire = (e, type) => e.dispatchEvent(new DragEvent(type, { dataTransfer: d, bubbles: true, cancelable: true, clientX: at.getBoundingClientRect().left + 2 }));
    fire(document.querySelector(${JSON.stringify(from)}), 'dragstart'); fire(at, 'dragover'); fire(at, 'drop'); fire(document.querySelector(${JSON.stringify(from)}), 'dragend'); })()`);
  const bar = () => k.run(() => globalThis.kudzu.store.bookmarks().filter(b => b.parent === 1).map(b => b.title));
  await k.drawn('!!document.querySelector("#address .lock[draggable=true]")'); await drop('.lock', '#marks .rest');
  await k.until('the bookmark', () => globalThis.kudzu.store.bookmarks().some(b => b.title === 'oak.localhost'));
  await k.run(() => { for (let i = 0; i < 40; i++) globalThis.kudzu.store.addBookmark(1, 'Bookmark number ' + i, 'https://n' + i + '.example/'); globalThis.kudzu.pushAll(); });
  await k.drawn('document.querySelectorAll("#marks [data-id][hidden]").length > 10 && !document.querySelector("#marks .more").hidden && document.querySelector("#marks .more").getBoundingClientRect().right <= innerWidth');
  await drop('#marks [data-id]:nth-child(3)', '#marks [data-id]');
  await k.until('the move', () => globalThis.kudzu.store.bookmarks().filter(b => b.parent === 1)[0].title === 'Bookmark number 1');
  assert.deepEqual((await bar()).slice(0, 3), ['Bookmark number 1', 'oak.localhost', 'Bookmark number 0']);
  await k.run(() => { globalThis.kudzu.menus.last = []; }); await k.press('#marks .more');
  await k.until('the rest', () => globalThis.kudzu.menus.last.some(i => i.label === 'Bookmark number 39') && !globalThis.kudzu.menus.last.some(i => i.label === 'oak.localhost'));
});

test('every button and field has a name', async () => {
  await k.act('set', 'bookmarksBar', true);
  for (const p of ['start', 'settings', 'sites', 'shortcuts', 'tasks', 'reading', 'history', 'bookmarks', 'downloads', 'passwords', 'extensions', 'welcome']) {
    await k.act('inner', p); await wait(250);
    assert.deepEqual(await k.ui('[...document.querySelectorAll("button, input, select, a[href]")].filter(e => !(e.getAttribute("aria-label") || e.title || e.textContent.trim() || e.closest("label")?.textContent.trim())).map(e => e.outerHTML.slice(0, 160))'), [], p);
  }
});

test('the first start: a page to be passed over, once; and Kudzu as the default browser', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kudzu-test-')), log = join(dir, 'log'), bin = join(dir, 'bin');
  mkdirSync(bin); mkdirSync(join(dir, 'applications')); writeFileSync(join(dir, 'applications/kudzu.desktop'), '');
  writeFileSync(join(bin, 'xdg-settings'), `#!/bin/sh\n[ "$1" = set ] && echo "$3" > '${log}'\ncat '${log}' 2>/dev/null || echo other.desktop\n`); chmodSync(join(bin, 'xdg-settings'), 0o755);
  const env = { KUDZU_WELCOME: '1', XDG_DATA_HOME: dir, PATH: `${bin}:${process.env.PATH}` }, one = await start(undefined, { env });
  try {
    await one.until('the welcome', () => globalThis.kudzu.front.active.inner === 'welcome');
    await one.drawn('[...document.querySelectorAll("button")].some(b => b.textContent === "Open them in Kudzu")');
    await one.ui('[...document.querySelectorAll(".choice")].find(e => /Ecosia/.test(e.textContent)).querySelector("input").click()');
    await one.until('the engine', () => globalThis.kudzu.store.settings.engine === 'ecosia');
    await one.press('.first .main'); await one.until('the start page', () => globalThis.kudzu.front.active.inner === 'start');
    assert.equal(await one.run(() => globalThis.kudzu.store.settings.welcomed), true);
    await one.drawn('/Open links from other programs/.test(document.querySelector(".card")?.textContent)');
    await one.press('.card .main'); await one.until('it to be the default', () => globalThis.kudzu.face.default().then(d => d.is));
    assert.equal(readFileSync(log, 'utf8').trim(), 'kudzu.desktop');
    await one.quit();
    const two = await start(one.profile, { env });
    try { assert.notEqual((await two.state()).current.inner, 'welcome'); } finally { await two.quit(); }
  } finally { await one.end(); rmSync(dir, { recursive: true, force: true }); }
});
