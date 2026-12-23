// Passkeys: asked for before each, kept encrypted, lent to the page for the one moment, and nothing left of it afterwards.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { start, wait, web } from './harness.mjs';

const PAGE = `<!doctype html><title>key</title><style>body{height:300px} input,button{display:block;width:200px;height:30px;margin:6px}</style><input id=u autocomplete="username webauthn"><button id=go>Go</button><script>
  const b = n => crypto.getRandomValues(new Uint8Array(n)), hex = x => [...new Uint8Array(x)].map(c => c.toString(16).padStart(2, '0')).join('');
  let ids = {}, out = null;
  const say = p => { out = null; p.then(c => { out = { ok: true, id: c.id, type: c.authenticatorAttachment, name: c.constructor.name, flags: c.response.authenticatorData ? new Uint8Array(c.response.authenticatorData)[32] : null, handle: c.response.userHandle ? hex(c.response.userHandle) : null }; ids[c.id] = c.rawId; }, e => { out = { ok: false, name: e.name }; }); };
  const make = (user, o = {}, more = {}) => say(navigator.credentials.create({ publicKey: { challenge: b(32), rp: { name: 'Test', ...(o.rp ? { id: o.rp } : {}) }, user: { id: new TextEncoder().encode(user), name: user, displayName: user }, pubKeyCredParams: [{ type: 'public-key', alg: -7 }], authenticatorSelection: { residentKey: 'required', userVerification: 'required', ...o.sel }, excludeCredentials: o.not ?? [] }, ...more }));
  const get = (o = {}, more = {}) => say(navigator.credentials.get({ publicKey: { challenge: b(32), userVerification: 'required', ...o }, ...more }));
  let job = null; go.onclick = () => job();
</script>`;
let k, w;
before(async () => { w = await web({ '/key': PAGE, '/frame': '<!doctype html><title>outer</title><iframe id=f style="width:400px;height:200px" src="/key" allow="publickey-credentials-get *; publickey-credentials-create *"></iframe>', '/evil': ({ url }) => `<!doctype html><title>outer</title><iframe style="width:400px;height:200px" allow="publickey-credentials-get *" src="${url.searchParams.get('src')}"></iframe>` }); k = await start(); });
after(async () => { await k?.end(); w?.stop(); });

const go = site => k.go(w.at(site, '/key'), true);
/** Have the page ask, as after a press of its button. */
const asks = async code => { await k.page(`job = () => { ${code} }; 0`); await k.click('#go'); };
const dialog = () => k.until('the dialog', () => globalThis.kudzu.front.dialog);
const out = async (ms = 5000) => { for (const end = Date.now() + ms; Date.now() < end; await wait(40)) { const o = await k.page('out'); if (o) return o; } throw new Error('the page got no answer'); };
const press = async sel => { await wait(560); await k.press(sel); };
const keys = () => k.run(() => globalThis.kudzu.vault.passkeys());
const quiet = async () => k.until('nothing left plugged in', () => !globalThis.kudzu.passkeys.chosen(globalThis.kudzu.front.active.wc) );
const none = async () => { await wait(300); assert.equal(await k.run(() => globalThis.kudzu.front.dialog), null); };
/** Without a security key, Chromium's own way waits; ours answers. */
const native = async code => { await asks(`const c = new AbortController(); setTimeout(() => c.abort(), 900); ${code}`); await none(); assert.deepEqual(await out(), { ok: false, name: 'AbortError' }); };

test('a page that asks for a passkey is asked about first; a no is a no, and it cannot nag', async () => {
  await go('nest'); await asks('make("robin")');
  const d = await dialog(); assert.match(d.title, /^Make a passkey for nest\.localhost\?$/); assert.match(d.text, /as robin/);
  await k.act('dialog', null); assert.deepEqual(await out(), { ok: false, name: 'NotAllowedError' }); assert.equal((await keys()).length, 0);
  await wait(800); await k.page('make("robin")'); assert.deepEqual(await out(), { ok: false, name: 'NotAllowedError' }); await none();
});
test('nothing can be pressed in the first moment', async () => {
  await go('nest'); await asks('make("robin")'); await dialog(); await k.drawn('!!document.querySelector(".sheet button.main")');
  assert.equal(await k.ui('[...document.querySelectorAll(".sheet button")].every(b => b.disabled)'), true); await wait(600);
  assert.equal(await k.ui('[...document.querySelectorAll(".sheet button")].some(b => b.disabled)'), false); await k.act('dialog', null); await out();
});
test('made on a yes, kept encrypted, and nothing stays plugged in', async () => {
  await go('nest'); await asks('make("robin")'); await dialog(); await press('.sheet button.main');
  const o = await out(); assert.equal(o.ok, true, JSON.stringify(o)); assert.equal(o.type, 'platform'); await quiet();
  const [p] = await keys(); assert.deepEqual([p.rp, p.user], ['nest.localhost', 'robin']);
  const kept = await k.run(async () => { const { vault, store } = globalThis.kudzu, row = store.one('select * from passkeys'), full = await vault.passkey(row.id); return { key: full.key.length > 100, plain: JSON.stringify({ ...row, secret: 0 }).includes(full.key), site: !!store.kept('nest.localhost') }; });
  assert.deepEqual(kept, { key: true, plain: false, site: true });
  assert.equal(await k.run(() => globalThis.kudzu.front.active.wc.debugger.listenerCount('message')), 0);
});
test('signing in names the accounts, and uses the one that is chosen', async () => {
  await go('nest'); await asks('make("wren")'); await dialog(); await press('.sheet button.main'); await out(); await quiet();
  await asks('get()'); const d = await dialog(); assert.match(d.title, /^Sign in to nest/); assert.deepEqual([...d.choices].sort(), ['robin', 'wren']);
  await press(`.sheet .choice:nth-of-type(${d.choices.indexOf('robin') + 1})`);
  const o = await out(); assert.equal(o.ok, true, JSON.stringify(o)); assert.equal(o.handle, Buffer.from('robin').toString('hex')); assert.equal(o.flags & 5, 5, 'there, and verified');
  const id = o.id; await quiet(); assert.ok((await keys()).find(p => p.user === 'robin').used);
  const count = () => k.run(() => globalThis.kudzu.store.one("select count from passkeys where user='robin'").count), was = await count();
  await asks(`get({ allowCredentials: [{ type: 'public-key', id: Uint8Array.from(atob(${JSON.stringify(id)}.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0)) }] })`);
  assert.deepEqual((await dialog()).choices, ['robin']); await press('.sheet .choice'); assert.equal((await out()).id, id); await quiet(); assert.ok(await count() > was, 'the count goes up');
});
test('one the account has already is not made again', async () => {
  await go('nest'); const [p] = await keys(); await asks(`make(${JSON.stringify(p.user)}, { not: [{ type: 'public-key', id: Uint8Array.from(atob(${JSON.stringify(p.credential)}), c => c.charCodeAt(0)) }] })`);
  await dialog(); await press('.sheet button.main'); assert.deepEqual(await out(), { ok: false, name: 'InvalidStateError' }); await quiet(); assert.equal((await keys()).length, 2);
});
test('a page that waits for one finds it in the list under the name', async () => {
  await go('nest'); await k.page('get({}, { mediation: "conditional" })'); await none(); await k.click('#u');
  const rows = () => k.run(async () => { const v = globalThis.kudzu.front.root.children.at(-1); return v.webContents?.getURL().endsWith('list.html') ? v.webContents.executeJavaScript('[...document.querySelectorAll("#list button")].map(b => b.innerText)') : null; });
  let l; for (let i = 0; i < 50 && !(l = await rows())?.length; i++) await wait(40);
  assert.equal(l.length, 3); assert.match(l[0], /Passkey for nest\.localhost/); assert.equal(await k.page('out'), null);
  await wait(560); await k.key('Down'); await k.key('Return'); const o = await out(); assert.equal(o.ok, true, JSON.stringify(o)); await quiet();
});
test('a request by the button takes the place of the one that waits', async () => {
  await go('nest'); await asks('const c = new AbortController(); navigator.credentials.get({ mediation: "conditional", signal: c.signal, publicKey: { challenge: b(32) } }).catch(e => { document.title = e.name; }); setTimeout(() => { c.abort(); get(); }, 200)');
  await dialog(); await press('.sheet .choice'); assert.equal((await out()).ok, true); assert.equal(await k.page('document.title'), 'AbortError'); await quiet();
});
test('only the site it is for: others, and other names, go Chromium’s own way', async () => {
  await go('hawk'); await native('get({}, { signal: c.signal })');
  await asks('get({ rpId: "nest.localhost" })'); await none(); assert.deepEqual(await out(), { ok: false, name: 'SecurityError' });
  await asks('make("x", { rp: "nest.localhost" })'); await none(); assert.deepEqual(await out(), { ok: false, name: 'SecurityError' });
  await native('make("x", { sel: { authenticatorAttachment: "cross-platform" } }, { signal: c.signal })');
});
test('from a frame of another site, the dialog says so', async () => {
  await k.go(w.at('hawk', `/evil?src=${encodeURIComponent(w.at('nest', '/key'))}`), true); await wait(200);
  await k.run(() => globalThis.kudzu.front.active.wc.mainFrame.frames[0].executeJavaScript('get()', true)); const d = await dialog();
  assert.match(d.text, /The request comes from nest\.localhost:\d+, inside hawk\.localhost\./); await k.act('dialog', null);
});
test('a security key can be used instead', async () => {
  await go('nest'); await asks('const c = new AbortController(); setTimeout(() => c.abort(), 2000); get({}, { signal: c.signal })'); await dialog(); await press('.sheet .pair button:not(.main):first-of-type');
  assert.deepEqual(await out(), { ok: false, name: 'AbortError' }); await quiet();
});
test('a page that leaves takes nothing with it, and the key is out', async () => {
  await go('nest'); await k.page('window.addEventListener("pagehide", () => {}); 0'); await asks('make("jay")'); await dialog(); void k.act('visit', w.at('hawk', '/key'), false); await k.at(w.at('hawk', '/key'));
  await k.until('no dialog', () => !globalThis.kudzu.front.dialog); await quiet(); assert.equal((await keys()).some(p => p.user === 'jay'), false);
});
test('works beside open developer tools, and leaves them be', async () => {
  await go('nest'); await k.run(() => { const { wc } = globalThis.kudzu.front.active; if (!wc.debugger.isAttached()) wc.debugger.attach(); wc.openDevTools({ mode: 'detach', activate: false }); }); await wait(800);
  await asks('get()'); await dialog(); await press('.sheet .choice'); assert.equal((await out()).ok, true); await quiet();
  assert.deepEqual(await k.run(() => { const { wc } = globalThis.kudzu.front.active, is = [wc.isDevToolsOpened(), wc.debugger.isAttached()]; wc.closeDevTools(); return is; }), [true, true]);
});
test('a private window can use one but not make one; off, everything goes Chromium’s own way', async () => {
  await k.run(() => { globalThis.kudzu.openWindow({ private: true }); }); await go('nest'); await native('make("x", {}, { signal: c.signal })');
  const used = await k.run(() => JSON.stringify(globalThis.kudzu.vault.passkeys().map(p => p.used).sort())); await asks('get()'); await dialog(); await press('.sheet .choice'); assert.equal((await out()).ok, true); await quiet();
  assert.equal(await k.run(() => JSON.stringify(globalThis.kudzu.vault.passkeys().map(p => p.used).sort())), used); await k.run(() => globalThis.kudzu.front.close());
  await k.until('the other window', () => !globalThis.kudzu.front.private); await k.act('set', 'passkeys', false); await go('nest'); await native('get({}, { signal: c.signal })'); await k.act('set', 'passkeys', true);
});
