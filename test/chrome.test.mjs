// What a site can tell about the browser, and what Electron leaves out that Chrome has.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { start, wait, web } from './harness.mjs';

let k, w, slow, dir;
const said = async () => { await k.until('a question', () => globalThis.kudzu.front.active.asks.length); return (await k.state()).current.ask.text; };
before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'kudzu-chrome-'));
  w = await web({ '/': '<!doctype html><title>page</title><button id=b style="width:200px;height:80px">b</button><div id=d style="width:200px;height:200px">drop here</div>', '/headers': ({ req }) => ({ headers: { 'content-type': 'application/json' }, html: JSON.stringify(req.headers) }) });
  slow = createServer((q, r) => { // a page that is still being written to while it is read
    if (q.url === '/') { r.setHeader('content-type', 'text/html'); return r.end(`<title>slow</title><p>${'Some words to read here. '.repeat(20)}`); }
    let n = 0; const timer = setInterval(() => { r.write('part '); if (++n === 30) { clearInterval(timer); r.end('end'); } }, 100); q.on('close', () => clearInterval(timer));
  });
  await new Promise(r => slow.listen(0, '127.0.0.1', r));
  k = await start(undefined, { args: ['--host-resolver-rules=MAP *.example.com 127.0.0.1'], env: { LANGUAGE: '', LC_ALL: '', LANG: 'en_US.UTF-8' } });
});
after(async () => { await k.end(); w.stop(); slow.closeAllConnections(); slow.close(); rmSync(dir, { recursive: true, force: true }); });

test('a page that is gone to and what the page itself asks for say the same about the browser', async () => {
  await k.go(w.at('one'));
  const nav = w.seen.find(s => s.site === 'one' && s.path === '/').headers, own = await k.page('fetch("/headers").then(r => r.json())'), hints = await k.page('navigator.userAgentData.toJSON()');
  for (const name of ['user-agent', 'accept-language', 'sec-ch-ua', 'sec-ch-ua-mobile', 'sec-ch-ua-platform', 'sec-gpc']) { assert.ok(nav[name], name); assert.equal(nav[name], own[name], name); }
  const major = (await k.run(() => process.versions.chrome)).split('.')[0];
  assert.match(nav['user-agent'], new RegExp(`Chrome/${major}\\.0\\.0\\.0 Safari/537\\.36$`));
  assert.equal(nav['sec-ch-ua'], hints.brands.map(b => `"${b.brand}";v="${b.version}"`).join(', '));
  assert.deepEqual(await k.page('[navigator.languages.join(), navigator.globalPrivacyControl, typeof chrome.loadTimes().requestTime]'), ['en-US,en', true, 'number']);
  assert.equal(nav['accept-language'], 'en-US,en;q=0.9');
  assert.deepEqual(await k.page(`[Permissions.prototype.query, chrome.csi, prompt, Object.getOwnPropertyDescriptor(Notification, 'permission').get].filter(f => !Function.prototype.toString.call(f).includes('[native code]')).length`), 0);
});
test('what has not been decided is "prompt", so that pages ask; after that it is what was said', async () => {
  const states = () => k.page(`Promise.all(['camera', 'geolocation', 'notifications'].map(name => navigator.permissions.query({ name }).then(s => s.state))).then(s => [...s, Notification.permission].join())`);
  assert.equal(await states(), 'prompt,prompt,prompt,default');
  const answer = k.page('Notification.requestPermission()');
  assert.match(await said(), /^Let one\.localhost:\d+ send you notifications\?$/);
  await k.act('answer', false);
  assert.equal(await answer, 'denied'); await wait(250);
  assert.equal(await states(), 'prompt,prompt,denied,denied');
});
test('no names of sound devices before a page may use them, and no question for its own storage', async () => {
  assert.deepEqual(await k.page('navigator.mediaDevices.enumerateDevices().then(d => d.map(x => x.label).filter(Boolean))'), []);
  assert.equal(await k.page('document.requestStorageAccess().then(() => "yes", e => e.name)'), 'yes');
  assert.equal(await k.page('navigator.credentials.get({ password: true })'), null);
  assert.equal(await k.page('"IdentityCredential" in window || "documentPictureInPicture" in window'), false);
});
test('a file dropped on a page can be read, and changed once you say so', async () => {
  const file = join(dir, 'note.txt'); writeFileSync(file, 'old');
  await k.page(`d.ondragover = e => e.preventDefault(); d.ondrop = async e => { e.preventDefault(); window.H = await e.dataTransfer.items[0].getAsFileSystemHandle(); }; b.onclick = async () => { window.R = await H.createWritable().then(async s => { await s.write('new'); await s.close(); return 'written'; }, e => e.name); }; 0`);
  await k.run(async (_e, f) => { const { wc } = globalThis.kudzu.front.active; if (!wc.debugger.isAttached()) wc.debugger.attach(); for (const type of ['dragEnter', 'dragOver', 'drop']) await wc.debugger.sendCommand('Input.dispatchDragEvent', { type, x: 60, y: 200, data: { items: [], files: [f], dragOperationsMask: 1 } }); }, file);
  await k.until('the drop', () => globalThis.kudzu.front.active.wc.executeJavaScript('!!window.H'));
  assert.equal(await k.page('H.getFile().then(f => f.text())'), 'old');
  await k.click('#b'); assert.match(await said(), /change note\.txt\?$/); await k.act('answer', false);
  await k.until('the refusal', () => globalThis.kudzu.front.active.wc.executeJavaScript('window.R'));
  assert.equal(await k.page('R'), 'NotAllowedError'); assert.equal(readFileSync(file, 'utf8'), 'old');
  await k.page('R = ""'); await k.click('#b'); await said(); await k.act('answer', true);
  await k.until('the change', () => globalThis.kudzu.front.active.wc.executeJavaScript('window.R'));
  assert.equal(await k.page('R'), 'written'); assert.equal(readFileSync(file, 'utf8'), 'new');
});
test('a page from the web asks before it reaches this computer', async () => {
  await k.act('visit', `http://shop.example.com:${w.port}/`, true); await k.at(`http://shop.example.com:${w.port}/`);
  const reach = () => k.page(`fetch('${w.at('mine', '/reached')}', { mode: 'no-cors' }).then(() => 'reached', () => 'stopped')`), hits = () => w.seen.filter(s => s.path === '/reached').length;
  const first = reach();
  assert.match(await said(), /^Let shop\.example\.com:\d+ reach devices and programs on your own network\?$/); assert.equal(hits(), 0);
  await k.act('answer', false); assert.equal(await first, 'stopped'); assert.equal(await reach(), 'stopped'); assert.equal(hits(), 0);
  await k.act('allow', 'local-network', true); assert.equal(await reach(), 'reached'); assert.equal(hits(), 1);
});
test('remembering a page leaves alone what the page is still fetching', async () => {
  const url = `http://s.localhost:${slow.address().port}/`; await k.go(url, true);
  const parts = k.page('fetch("/parts").then(r => r.text()).catch(e => e.name)');
  await k.until('the page to be remembered', (_e, u) => { const p = globalThis.kudzu.memory.last(u); return p && globalThis.kudzu.memory.hasCopy(p.id); }, url);
  assert.equal(await parts, 'part '.repeat(30) + 'end');
  const file = await k.run((_e, u) => { const m = globalThis.kudzu.memory; return m.file(m.last(u).id); }, url);
  assert.match(readFileSync(file, 'utf8'), /multipart\/related[\s\S]*Some words to read/);
});
test('a tab closed in a hurry leaves nothing that still counts as a page', async () => {
  await k.go(w.at('two'), true);
  assert.deepEqual(await k.run(async () => { const K = globalThis.kudzu, t = K.front.active, { view } = t; t.close(true); K.front.add({ url: t.url }).close(true); await new Promise(r => setTimeout(r, 300)); t.view = view; const gone = t.wc; t.view = null; return [gone, K.byContents.size === [...K.tabs()].filter(t => t.wc).length]; }), [null, true]);
});
test('a site that asks for a certificate gets none before you have chosen one', async () => {
  const got = await k.run(async ({ app, dialog }) => {
    const K = globalThis.kudzu, wc = K.front.active.wc, list = [{ subjectName: 'Me', issuerName: 'Work' }, { subjectName: 'Me too', issuerName: 'Bank' }], real = dialog.showMessageBox, out = [];
    const ask = response => new Promise(done => { dialog.showMessageBox = async (_w, o) => { out.push(o.message, o.buttons.length); return { response }; }; let stopped = false; app.emit('select-client-certificate', { preventDefault: () => { stopped = true; } }, wc, 'https://bank.example/', list, c => { out.push(stopped, c?.subjectName ?? null); done(); }); });
    await ask(0); await ask(2); dialog.showMessageBox = real; return out;
  });
  assert.deepEqual(got, ['Show bank.example who you are?', 3, true, null, 'Show bank.example who you are?', 3, true, 'Me too']);
});
