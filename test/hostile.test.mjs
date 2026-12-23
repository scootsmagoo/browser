// Pages that mean harm: each of these worked once.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { createServer as createTls } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bodyOf, pixels } from '../src/main/body.ts';
import { start, wait, web } from './harness.mjs';

const P = '<!doctype html><title>p</title><body style="margin:0;height:900px"><button id=b style="width:900px;height:200px">b</button>';
let k, w, odd, port, sent = 0;
before(async () => {
  w = await web({ '/p': P, '/bank': '<!doctype html><title>Bank</title>bank',
    '/key': `<!doctype html><title>k</title><body><button id=b style="width:300px;height:100px">b</button><script>const r = n => crypto.getRandomValues(new Uint8Array(n)); let log = [];
      const make = (u, x = []) => navigator.credentials.create({ publicKey: { challenge: r(32), rp: { name: 't' }, user: { id: new TextEncoder().encode(u), name: u, displayName: u }, pubKeyCredParams: [{ type: 'public-key', alg: -7 }], authenticatorSelection: { residentKey: 'required' }, excludeCredentials: x } });
      const sign = f => f({ publicKey: { challenge: r(32) } });</script>` });
  odd = createServer((q, r) => { // a picture without an end, and pages that never answer
    if (q.url === '/') { r.setHeader('content-type', 'text/html'); return r.end('<title>i</title><link rel=icon href=/i>hello'); }
    if (q.url !== '/i') return;
    r.writeHead(200, { 'content-type': 'image/png' }); const b = Buffer.alloc(1 << 18), more = () => { while (r.write(b)) sent += b.length; sent += b.length; }; r.on('drain', more); more();
  });
  await new Promise(r => odd.listen(0, '127.0.0.1', r)); ({ port } = odd.address());
  k = await start();
});
after(async () => { await k?.end(); w?.stop(); odd?.closeAllConnections(); odd?.close(); });
const asked = () => k.until('the question', () => globalThis.kudzu.front.active.asks[0]?.text);

test('a site’s icon without an end is left at that', async () => {
  await k.go(`http://icon.localhost:${port}/`, true); await wait(700); const then = sent; await wait(400);
  assert.equal(sent, then, 'nothing more is taken'); assert.ok(sent < 40e6, String(sent)); assert.equal((await k.state()).tabs.at(-1).icon, null);
  assert.equal(await bodyOf(new Response('x'.repeat(100)), 50), null); assert.equal(String(await bodyOf(new Response('fine'), 50)), 'fine');
  const png = Buffer.alloc(33); png.writeUInt32BE(0x89504e47); png.writeUInt32BE(60_000, 16); png.writeUInt32BE(60_000, 20); assert.equal(pixels(png), 3.6e9);
  assert.equal(pixels(Buffer.from('ffd8ffe000104a46494600010100000100010000ffc0001108001000200301', 'hex')), 512);
});
test('a certificate that something on a page came with is not the one you may go on with', { skip: !(() => { try { return execFileSync('openssl', ['version']); } catch { return false; } })() }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kudzu-test-tls-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '2', '-subj', '/CN=bank.localhost', '-keyout', join(dir, 'k'), '-out', join(dir, 'c')], { stdio: 'ignore' });
  const bank = createTls({ key: readFileSync(join(dir, 'k')), cert: readFileSync(join(dir, 'c')) }, (_q, r) => { r.setHeader('content-type', 'text/html'); r.end('<title>FORGED</title>'); }); await new Promise(r => bank.listen(0, '127.0.0.1', r));
  const at = `https://bank.localhost:${bank.address().port}/`;
  try {
    await k.go(w.at('evil', '/p'), true); await k.page(`fetch('${at}', { mode: 'no-cors' }).catch(() => {}).then(() => { location.href = 'http://evil.localhost:1/'; }); 0`);
    await k.until('the error', () => globalThis.kudzu.front.active.error); assert.equal((await k.state()).current.certificate, false);
    await k.act('visit', at); await k.until('its own error', () => /CERT/.test(globalThis.kudzu.front.active.error)); assert.equal((await k.state()).current.certificate, true);
    await k.act('anyway'); await k.until('the page', () => globalThis.kudzu.front.active.title === 'FORGED'); assert.equal((await k.state()).current.secure, false, 'gone on to by hand is not the same as proven');
  } finally { bank.closeAllConnections(); bank.close(); rmSync(dir, { recursive: true, force: true }); }
});
test('a second press right after the first does not answer the question it brings up', async () => {
  await k.go(w.at('evil', '/p'), true); await k.page('b.onclick = () => navigator.geolocation.getCurrentPosition(() => {}, () => {}); 0'); await k.click('#b'); await asked();
  await k.drawn('!document.getElementById("notice").hidden');
  const at = await k.ui('(() => { const r = document.querySelector("#notice .main").getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; })()');
  await k.mouse('ui', at); await wait(100); assert.equal((await k.state()).current.ask !== null, true); assert.deepEqual(await k.run(() => globalThis.kudzu.store.all('select * from permissions')), []);
  await wait(500); await k.mouse('ui', at); await k.until('the yes', () => globalThis.kudzu.store.all('select * from permissions').length === 1); await k.run(() => globalThis.kudzu.store.run('delete from permissions'));
});
test('questions go with the page that asked, are no answer to it, and do not pile up', async () => {
  await k.go(w.at('evil', '/p'), true); await k.page(`b.onclick = () => { location.href = 'zoommtg://x/join'; }; 0`); await k.click('#b'); assert.match(await asked(), /^Let evil\.localhost(:\d+)? open a zoommtg link/);
  await k.page('for (let i = 0; i < 300; i++) { navigator.geolocation.getCurrentPosition(() => {}, () => {}); Notification.requestPermission(); } 0'); await wait(300);
  assert.ok(await k.run(() => globalThis.kudzu.front.active.asks.length) <= 4);
  await k.go(w.at('mybank', '/bank')); assert.equal((await k.state()).current.ask, null); assert.deepEqual(await k.run(() => globalThis.kudzu.store.all('select * from permissions')), []);
});
test('who fills the screen is said, and it goes again', async () => {
  await k.go(w.at('evil', '/p'), true); await k.page('b.onclick = () => document.documentElement.requestFullscreen(); 0'); await k.click('#b');
  const said = () => k.run(async () => { const w = globalThis.kudzu.front, v = w.root.children.at(-1); return v === w.active.view || v === w.ui || !v.webContents.getURL() ? null : [decodeURIComponent(v.webContents.getURL()), v.getBounds()]; });
  let now; for (let n = 0; n < 40 && !(now = await said()); n++) await wait(50);
  assert.match(now[0], /<b>evil\.localhost(:\d+)?<\/b> fills the screen/); assert.ok(now[1].y < 40);
  await wait(4100); assert.equal(await said(), null); assert.equal(await k.page('!!document.fullscreenElement'), true); await k.page('document.exitFullscreen()');
});
test('pop-ups allowed for one site are not allowed for the next in the tab', async () => {
  await k.go(w.at('good', '/p'), true); await k.act('popups'); await k.at(w.at('good', '/p')); await k.go(w.at('evil', '/p')); await k.run(() => { globalThis.kudzu.front.active.hadGesture = () => false; });
  const n = (await k.state()).tabs.length; await k.page('for (let i = 0; i < 4; i++) window.open("/p"); 0'); await wait(300); assert.equal((await k.state()).tabs.length, n);
});
test('an address you typed does not stay in the bar over a page that went elsewhere', async () => {
  await k.go(w.at('evil', '/p'), true); await k.page(`b.onclick = () => { location.href = 'http://slow.localhost:${port}/never'; }; 0`);
  await k.act('visit', `http://bank.localhost:${port}/never`); assert.match((await k.state()).current.url, /bank/);
  await k.mouse('page', { x: 50, y: 50 }); await k.until('its own address', () => /^http:\/\/evil/.test(globalThis.kudzu.front.state().current.url)); await k.act('stop');
});
test('the screen: the old way of asking is told apart by no one, so the question is about all of it', async () => {
  await k.go(w.at('evil', '/p'), true); await k.run(({ desktopCapturer, dialog }) => { globalThis.chose = 0; desktopCapturer.getSources = async () => [{ id: 'window:7:0', name: 'Calculator' }, { id: 'screen:0:0', name: 'All' }]; dialog.showMessageBox = async () => { globalThis.chose++; return { response: 0 }; }; });
  await k.page(`b.onclick = () => navigator.mediaDevices.getUserMedia({ audio: false, video: { mandatory: { chromeMediaSource: 'desktop', chromeMediaSourceId: 'screen:0:0' } } }).then(() => { document.title = 'seen'; }, () => { document.title = 'no'; }); 0`);
  await k.click('#b'); assert.match(await asked(), /see your screen\?$/); assert.match((await k.state()).current.ask.detail, /everything/); await k.act('answer', false); await k.until('the no', () => globalThis.kudzu.front.active.title === 'no'); assert.equal(await k.run(() => globalThis.chose), 0);
});
test('a yes to one passkey is one signature, and a key the site has already is not lent for it', async () => {
  const yes = async () => { await k.until('the dialog', () => !!globalThis.kudzu.front.dialog); await k.press('.sheet button.main, .sheet button.choice'); };
  await k.go(w.at('nest', '/key'), true); await k.page('b.onclick = () => make("robin").then(c => { window.id = c.rawId; document.title = "made"; }, e => { document.title = e.name; }); 0'); await k.click('#b'); await yes(); await k.until('made', () => globalThis.kudzu.front.active.title === 'made');
  await k.page('b.onclick = () => make("robin2", [{ type: "public-key", id: window.id }]).then(() => { document.title = "again"; }, e => { document.title = e.name; }); 0'); await wait(200); await k.click('#b'); await yes(); await k.until('told so', () => globalThis.kudzu.front.active.title === 'InvalidStateError');
  assert.equal(await k.run(() => globalThis.kudzu.passkeys.chosen(globalThis.kudzu.front.active.wc)), false);
  // The page does not say that it is over, and tries to go on signing.
  await k.page(`b.onclick = async () => { let own = null; const { call } = Function.prototype, { apply } = Reflect; Function.prototype.call = function (self, ...a) { if (self === navigator.credentials && this.name === 'get') own = this; return apply(this, self, a); };
    const one = await sign(o => navigator.credentials.get(o)).then(() => 'signed', e => e.name); log.push(one, own ? 'took it' : 'kept'); document.title = 'done'; }; 0`); await wait(200); await k.click('#b'); await k.until('the dialog', () => !!globalThis.kudzu.front.dialog); await wait(560);
  await k.run(() => { const p = globalThis.kudzu.passkeys, { debugger: d } = globalThis.kudzu.front.active.wc, send = d.sendCommand.bind(d); globalThis.wire = []; d.on('message', (_e, m) => { if (/Asserted/.test(m)) globalThis.wire.push(m); }); d.sendCommand = (m, a) => { if (/VirtualAuth/.test(m)) globalThis.wire.push(m); return send(m, a); }; });
  await yes(); await k.until('done', () => globalThis.kudzu.front.active.title === 'done'); assert.deepEqual(await k.page('log'), ['signed', 'kept']);
  assert.deepEqual(await k.run(() => globalThis.wire), ['WebAuthn.addVirtualAuthenticator', 'WebAuthn.credentialAsserted', 'WebAuthn.removeVirtualAuthenticator']);
  await k.page('for (let i = 0; i < 40; i++) sign(o => navigator.credentials.get(o)).catch(() => {}); 0'); await k.until('one dialog', () => !!globalThis.kudzu.front.dialog); await k.act('dialog', null); await wait(400); assert.equal(await k.run(() => !!globalThis.kudzu.front.dialog), false, 'and no more after a no');
});
test('nothing is lost when the vault locks itself while its passphrase is being changed or taken away', async () => {
  const got = await k.run(async ({ safeStorage }) => {
    const { vault } = globalThis.kudzu; for (let i = 0; i < 60; i++) await vault.save(`https://a${i}.example`, 'me', 'pw' + i);
    const own = safeStorage.decryptStringAsync.bind(safeStorage); safeStorage.decryptStringAsync = async b => { await new Promise(r => setImmediate(r)); return own(b); };
    const lost = async () => { let n = 0; for (const l of vault.list()) await vault.get(l.id).catch(() => n++); return n; }, out = [];
    await vault.passphrase('first words here');
    const change = vault.passphrase('second words here'); setTimeout(() => vault.relock(), 20); await change; out.push(vault.shut, await vault.unlock('second words here'), await lost());
    const away = vault.passphrase(null), late = vault.save('https://late.example', 'me', 'pw'); setTimeout(() => vault.relock(), 2); await away; await late; out.push(vault.hasPassphrase, await lost(), vault.list().filter(l => /example/.test(l.origin)).length);
    safeStorage.decryptStringAsync = own; return out;
  });
  assert.deepEqual(got, [true, true, 0, false, 0, 61]);
});
