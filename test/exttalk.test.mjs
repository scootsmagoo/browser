// What extensions talk to: programs on this computer, and their user scripts in pages.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newProfile, start, wait, web } from './harness.mjs';

let k, w, dir, id, hosts;
const host = (name, more = {}) => writeFileSync(join(hosts, `${name}.json`), JSON.stringify({ name, description: 'A test program', path: join(dir, 'host.mjs'), type: 'stdio', allowed_origins: [`chrome-extension://${id}/`], ...more }));
before(async () => {
  w = await web({ '/': ({ site }) => `<title>${site}</title>`, '/strict': { headers: { 'content-security-policy': "default-src 'none'" }, html: '<title>strict</title>' } });
  dir = mkdtempSync(join(tmpdir(), 'kudzu-test-')); mkdirSync(join(dir, 'x'));
  for (const [name, body] of Object.entries({
    'manifest.json': JSON.stringify({ manifest_version: 3, name: 'Talker', version: '1.0', permissions: ['nativeMessaging', 'userScripts', 'storage'], host_permissions: ['<all_urls>'], background: { service_worker: 'w.js' }, options_page: 'o.html' }),
    'o.html': '<title>Talker</title>',
    'w.js': `chrome.runtime.onUserScriptConnect.addListener(p => { p.onMessage.addListener(m => { if (m === 'bye') p.disconnect(); else p.postMessage({ name: p.name, got: m, from: p.sender.url, tab: p.sender.tab.id > 0 }); }); p.onDisconnect.addListener(() => chrome.storage.local.set({ gone: p.name })); });
      chrome.runtime.onMessage.addListener((m, _s, reply) => { const p = chrome.runtime.connectNative('com.kudzu.test'); p.onMessage.addListener(r => { reply(r); p.disconnect(); }); p.postMessage(m); return true; });`,
  })) writeFileSync(join(dir, 'x', name), body);
  // Answers with what it was given and how it was started; "big" is over the limit, "bye" ends it.
  writeFileSync(join(dir, 'host.mjs'), `#!${process.execPath}
let held = Buffer.alloc(0);
const say = v => { const b = Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)), h = Buffer.alloc(4); h.writeUInt32LE(b.length); process.stdout.write(Buffer.concat([h, b])); };
process.stdin.on('data', d => { held = Buffer.concat([held, d]); while (held.length >= 4 && held.length >= 4 + held.readUInt32LE(0)) { const n = held.readUInt32LE(0), m = JSON.parse(held.toString('utf8', 4, 4 + n)); held = held.subarray(4 + n);
  if (m === 'bye') process.exit(0); else if (m === 'big') say({ x: 'x'.repeat(1024 * 1024) }); else if (m === 'broken') say('{no'); else say({ got: m, args: process.argv.slice(2), pid: process.pid }); } });
process.stdin.on('end', () => process.exit(0));\n`);
  chmodSync(join(dir, 'host.mjs'), 0o755);
  const profile = newProfile(); hosts = join(profile, 'NativeMessagingHosts'); mkdirSync(hosts);
  k = await start(profile);
  await k.run(({ dialog }, at) => { globalThis.asked = []; globalThis.answer = 0; dialog.showMessageBox = async (_w, o) => { globalThis.asked.push(o); return { response: globalThis.answer }; }; dialog.showOpenDialog = async () => ({ filePaths: [at] }); }, join(dir, 'x'));
  await k.act('ext:unpacked'); [{ id }] = (await k.state()).extensions;
  await k.act('ext:options', id); await k.until('its page', () => globalThis.kudzu.front.active.title === 'Talker' && !globalThis.kudzu.front.active.loading);
  await k.run(() => { globalThis.asked = []; });
});
after(async () => { await k?.end(); w?.stop(); if (dir) rmSync(dir, { recursive: true, force: true }); });
const asked = () => k.run(() => globalThis.asked);
const send = (name, m) => k.page(`chrome.runtime.sendNativeMessage(${JSON.stringify(name)}, ${JSON.stringify(m)}).catch(e => e.message)`);
const running = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };

test('only a program that names this extension is started, and only after a yes', async () => {
  assert.match(await send('com.kudzu.none', 1), /not found/); assert.match(await send('../x', 1), /Invalid/);
  host('com.kudzu.other', { allowed_origins: ['chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/', 'chrome-extension://*/'] }); assert.match(await send('com.kudzu.other', 1), /forbidden/);
  host('com.kudzu.gone', { path: join(dir, 'no-such') }); assert.match(await send('com.kudzu.gone', 1), /Failed to start/);
  host('com.kudzu.near', { path: 'host.mjs' }); assert.match(await send('com.kudzu.near', 1), /not found/);
  host('com.kudzu.alias', { name: 'com.kudzu.test' }); assert.match(await send('com.kudzu.alias', 1), /not found/);
  assert.deepEqual(await asked(), []);
  host('com.kudzu.no'); await k.run(() => { globalThis.answer = 1; }); assert.match(await send('com.kudzu.no', 1), /forbidden/); assert.match(await send('com.kudzu.no', 1), /forbidden/);
  const [q, ...more] = await asked(); assert.match(q.message, /Talker/); assert.match(q.detail, /host\.mjs/); assert.equal(more.length, 0); // a no is not asked about again and again
  host('com.kudzu.test'); await k.run(() => { globalThis.answer = 0; });
  const r = await send('com.kudzu.test', { a: ['ü', 1] }); assert.deepEqual([r.got, r.args], [{ a: ['ü', 1] }, [`chrome-extension://${id}/`]]);
  for (let n = 0; running(r.pid); n++) { assert.ok(n < 100, 'it goes when it is done'); await wait(30); }
  assert.equal((await send('com.kudzu.test', 2)).got, 2); assert.equal((await asked()).length, 2);
});
test('a line to it: many messages in order, big ones, and an end from either side', async () => {
  const r = await k.page(`new Promise(done => { const p = chrome.runtime.connectNative('com.kudzu.test'), got = []; p.onMessage.addListener(m => { got.push(m.got.n ?? m.got.length); if (got.length === 21) { globalThis.line = p; done({ got, pid: m.pid }); } }); for (let n = 0; n < 20; n++) p.postMessage({ n }); p.postMessage('x'.repeat(500000)); })`);
  assert.deepEqual(r.got, [...Array(20).keys(), 500000]); assert.ok(running(r.pid));
  await k.page('line.disconnect()'); for (let n = 0; running(r.pid); n++) { assert.ok(n < 100); await wait(30); }
  assert.match(await k.page('try { line.postMessage(1) } catch (e) { e.message }'), /disconnected/);
  const ends = m => k.page(`new Promise(done => { const p = chrome.runtime.connectNative('com.kudzu.test'); p.onMessage.addListener(m => done('a message')); p.onDisconnect.addListener(() => done(chrome.runtime.lastError?.message)); p.postMessage(${JSON.stringify(m)}); })`);
  assert.match(await ends('bye'), /exited/); assert.match(await ends('big'), /Error when communicating/); assert.match(await ends('broken'), /Error when communicating/);
  assert.equal((await k.page('chrome.runtime.sendMessage("from the worker")')).got, 'from the worker');
});
test('a program goes with the page that called it, and with the extension', async () => {
  const open = () => k.page(`new Promise(done => { const p = globalThis.line = chrome.runtime.connectNative('com.kudzu.test'); p.onMessage.addListener(m => done(m.pid)); p.postMessage(1); })`);
  let pid = await open(); await k.act('reload'); for (let n = 0; running(pid); n++) { assert.ok(n < 100, 'gone with the page'); await wait(30); }
  await k.until('the page', () => !globalThis.kudzu.front.active.loading);
  pid = await open(); await k.act('ext:enable', id, false); for (let n = 0; running(pid); n++) { assert.ok(n < 100, 'gone with the extension'); await wait(30); } await k.act('ext:enable', id, true);
});
test('a user script has a line to its extension', async () => {
  await k.act('ext:options', id); await k.until('its page', () => globalThis.kudzu.front.active.title === 'Talker' && !globalThis.kudzu.front.active.loading);
  await k.page(`chrome.userScripts.configureWorld({ messaging: true }).then(() => chrome.userScripts.register([{ id: 's', matches: ['http://*/*'], js: [{ code: ${JSON.stringify(`const p = chrome.runtime.connect({ name: 'line' }), got = []; p.onMessage.addListener(m => { got.push(m); if (got.length === 2) { document.title = JSON.stringify(got); p.postMessage('bye'); } }); p.onDisconnect.addListener(() => { document.body.dataset.end = 'yes'; }); p.postMessage(1); p.postMessage({ two: 2 });`)} }] }]))`);
  await k.act('visit', w.at('one')); await k.until('the answers', () => globalThis.kudzu.front.active.title.startsWith('[{'));
  assert.deepEqual(JSON.parse(await k.page('document.title')), [{ name: 'line', got: 1, from: w.at('one'), tab: true }, { name: 'line', got: { two: 2 }, from: w.at('one'), tab: true }]);
  await k.until('the end', () => globalThis.kudzu.front.active.wc.executeJavaScript('document.body.dataset.end === "yes"'));
  assert.equal(await k.page('typeof chrome.runtime'), 'undefined'); // the page itself has none of it
  await k.act('visit', w.at('two', '/strict')); await k.until('it on a strict page', () => globalThis.kudzu.front.active.title.startsWith('[{'));
});
