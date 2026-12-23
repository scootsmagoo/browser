// The list under a field, what it fills in, and when saving is offered.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { start, wait, web } from './harness.mjs';

const css = '<style>input,select{display:block;margin:6px;width:240px;height:30px} button{width:110px;height:36px}</style>', page = (title, body) => `<!doctype html><title>${title}</title>${css}${body}`;
const FORM = '<form method=post action=/done><input id=u name=user autocomplete=username><input id=p name=pass type=password><button id=go>Sign in</button></form>';
let k, w;
before(async () => {
  w = await web({
    '/login': page('in', FORM), '/done': page('done', '<p>Welcome'), '/refused': page('in', '<p>Wrong password' + FORM),
    '/tricky': page('in', '<form action=/x><input id=u name=user><input id=p type=password><div style="opacity:0"><input id=h1 type=password></div><input id=h2 type=password style="position:absolute;left:-900px"><div style="height:1px;overflow:hidden"><input id=h3 type=password></div><input id=h4 name=email style="clip-path:inset(50%)"></form>'),
    '/shadow': page('in', '<div id=host></div><script>const r = host.attachShadow({mode:"open"}); r.innerHTML = "<input id=u name=login placeholder=Email><my-pass></my-pass>"; r.querySelector("my-pass").attachShadow({mode:"open"}).innerHTML = "<input id=p type=password>"</script>'),
    '/late': page('in', '<button id=more onclick="setTimeout(() => box.innerHTML = tpl.innerHTML, 50)">Sign in</button><div id=box></div><template id=tpl><input id=u type=email><input id=p type=password></template>'),
    '/react': page('in', `<input id=u name=user><input id=p type=password><script>
      const kept = {}, own = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value'); // as React keeps watch over a field
      for (const f of [u, p]) { let last = ''; Object.defineProperty(f, 'value', { configurable: true, get() { return own.get.call(this); }, set(v) { last = v; own.set.call(this, v); } }); f.addEventListener('input', () => { if (own.get.call(f) !== last) kept[f.id] = last = own.get.call(f); }); }</script>`),
    '/two': page('in', '<h1>Sign in</h1><div id=box><input id=u type=email name=identifier><button id=go onclick="next()">Next</button></div><script>function next() { const name = u.value; box.innerHTML = "<p>" + name + "</p><input id=p type=password><button id=go onclick=\\"box.innerHTML=1;document.title=1\\">Sign in</button>" }</script>'),
    '/spa': page('in', '<div id=box><input id=u name=user><input id=p type=password><button id=go>Sign in</button><p id=says></p></div><script>go.onclick = async () => { const ok = (await fetch("/api", { method: "POST", body: p.value })).ok; if (ok) box.innerHTML = "<h1>Hello</h1>"; else says.textContent = "Wrong"; }</script>'),
    '/api': ({ body }) => ({ status: body.includes('bad') ? 401 : 200, html: '{}' }),
    '/join': page('join', '<form action=/done method=post><h1>Create an account</h1><input id=u type=email name=email><input id=p type=password name=a><input id=q type=password name=b><button id=go>Sign up</button></form>'),
    '/change': page('change', '<form action=/changed method=post><input id=o type=password name=old_password><input id=p type=password name=new1><input id=q type=password name=new2><button id=go>Change</button></form>'), '/changed': page('changed', '<p>Saved'),
    '/frame': ({ url }) => page('outer', `<p>Outer</p><iframe id=f style="border:5px solid;padding:3px;width:420px;height:260px;margin-left:60px" src="${url.searchParams.get('src')}"></iframe>`),
    '/news': page('news', '<h2>Newsletter</h2><input id=u type=email placeholder="Your email"><input id=q type=search>'),
    '/shop': page('shop', '<form action=/done method=post><input id=n autocomplete=name><input id=a autocomplete=address-line1><input id=c name=city><input id=z name=zip><select id=s name=state><option></option><option value=GA>Georgia</option><option value=AL>Alabama</option></select><select id=l name=country><option value=DE>Germany</option><option value=US>United States</option></select><input id=e name=email type=email><input id=hidden name=phone style="position:absolute;top:-500px"><button id=go>Order</button></form>'),
    '/pay': page('pay', '<form action=/done method=post><input id=n autocomplete=cc-name><input id=c autocomplete=cc-number><input id=x autocomplete=cc-exp placeholder="MM/YY"><input id=v autocomplete=cc-csc name=cvc><button id=go>Pay</button></form>'),
  });
  k = await start();
  await k.run(async (_e, at) => { const v = globalThis.kudzu.vault; await v.save(at, 'robin', 'shop-pass'); await v.save(at, 'wren', 'other-pass'); }, new URL(w.at('shop')).origin);
});
after(async () => { await k?.end(); w?.stop(); });

const shop = (path, elsewhere = true) => k.go(w.at('shop', path), elsewhere);
/** The list as it is drawn, or null. */
const list = () => k.run(async () => { const v = globalThis.kudzu.front.root.children.at(-1); return v?.webContents?.getURL().endsWith('list.html') ? { rows: await v.webContents.executeJavaScript('[...document.querySelectorAll("#list button")].map(b => [b.querySelector("b").textContent, b.querySelector(".what span")?.textContent ?? "", b.classList.contains("at")])'), heads: await v.webContents.executeJavaScript('[...document.querySelectorAll(".head")].map(b => b.textContent)'), ...v.getBounds() } : null; });
const listed = async n => { for (let i = 0; i < 60; i++) { const l = await list(); if (l?.rows.length && (n === undefined || l.rows.length === n)) return l; await wait(40); } throw new Error(`no list of ${n ?? 'any'}: ${JSON.stringify(await list())}`); };
const gone = async () => { for (let i = 0; i < 40; i++) { if (!await list()) return; await wait(40); } throw new Error('the list is still up'); };
/** Press a row with the mouse, when a person could have. */
const pick = async (which, after = 550) => {
  await wait(after); const i = typeof which === 'number' ? which : (await list()).rows.findIndex(r => r[0] === which); assert.ok(i >= 0, `no ${which}`);
  await k.run(async (_e, i) => {
    const wc = globalThis.kudzu.front.root.children.at(-1).webContents, p = await wc.executeJavaScript(`(b => { const r = b.getBoundingClientRect(); return { x: r.x + 40, y: r.y + r.height / 2 }; })(document.querySelectorAll('#list button')[${i}])`);
    if (!wc.debugger.isAttached()) wc.debugger.attach();
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await wc.debugger.sendCommand('Input.dispatchMouseEvent', { type, ...p, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: 1 }).catch(() => {});
  }, i);
};
const is = async (code, want) => { let got; for (let i = 0; i < 50; i++) { got = await k.page(code); if (got === want) return; await wait(40); } assert.equal(got, want, code); };
const offer = () => k.until('an offer', () => globalThis.kudzu.front.state().current.offer);
const noOffer = async (ms = 1700) => { await wait(ms); assert.equal((await k.state()).current.offer, null); };

test('a press on a field shows who can be filled in, under the field; a press on one fills both', async () => {
  await shop('/login'); assert.equal(await list(), null);
  await k.click('#p'); const l = await listed(3);
  assert.deepEqual(l.rows.map(r => r[0]), ['robin', 'wren', 'Passwords…']);
  const at = await k.run(async () => { const t = globalThis.kudzu.front.active, b = t.view.getBounds(), r = await t.wc.executeJavaScript('(r => [r.x, r.bottom])(p.getBoundingClientRect())'); return { x: b.x + r[0], y: b.y + r[1] }; });
  assert.ok(Math.abs(l.x + 8 - at.x) < 3 && l.y - at.y >= -1 && l.y - at.y < 6, JSON.stringify([l, at]));
  assert.equal(await k.page('p.value'), ''); assert.doesNotMatch(await k.page('document.documentElement.outerHTML'), /robin|wren/);
  await pick('wren'); await is('u.value + "/" + p.value', 'wren/other-pass'); await gone();
  assert.equal(await k.page('document.activeElement.id'), 'p');
});
test('the keys work it too, and typing narrows it', async () => {
  await shop('/login'); await k.click('#u'); await listed(3);
  await k.type('ro'); await listed(2); await k.key('Down'); await k.until('a row', async () => { const v = globalThis.kudzu.front.root.children.at(-1); return v.webContents?.executeJavaScript('document.querySelector(".at b")?.textContent === "robin"'); });
  await wait(300); await k.key('Return'); await is('u.value + "/" + p.value', 'robin/shop-pass'); await gone();
  await k.key('Down'); await listed(3); await k.key('Escape'); await gone(); assert.equal(await k.page('p.value'), 'shop-pass');
  await k.key('Tab', 'shift'); await listed(2); await k.key('Tab'); await listed(3); await k.key('Tab'); await gone();
});
test('nothing shows without a press, and a press too soon after it shows does nothing', async () => {
  await shop('/login'); await k.page('p.focus(); p.click()'); await wait(250); assert.equal(await list(), null);
  await k.click('#p'); await listed(3); await pick(0, 0); await wait(200); assert.equal(await k.page('p.value'), '');
});
test('it goes when the page scrolls, the field goes, or another tab is shown', async () => {
  await shop('/login'); await k.page('document.body.style.height = "4000px"');
  await k.click('#p'); await listed(3); await k.page('scrollTo(0, 20)'); await gone();
  await k.click('#p'); await listed(3); await k.page('p.remove()'); await gone();
  await k.click('#u'); await listed(3); await k.act('new'); await gone();
});
test('fields nobody can see are left alone', async () => {
  await shop('/tricky'); await k.click('#p'); await listed(3); await pick('robin');
  await is('p.value', 'shop-pass'); assert.equal(await k.page('[h1, h2, h3, h4].map(f => f.value).join("")'), '');
});
test('shadow roots, forms that come later, and pages that watch their fields', async () => {
  await shop('/shadow'); const p = await k.page('(r => ({ x: r.x + 20, y: r.y + 10 }))(host.shadowRoot.querySelector("my-pass").shadowRoot.querySelector("input").getBoundingClientRect())');
  await k.mouse('page', p); await listed(3); await pick('robin'); await is('host.shadowRoot.querySelector("#u").value + "/" + host.shadowRoot.querySelector("my-pass").shadowRoot.querySelector("input").value', 'robin/shop-pass');
  await shop('/late'); await k.click('#more'); await wait(150); await k.click('#p'); await listed(3); await pick('robin'); await is('document.getElementById("u").value + "/" + document.getElementById("p").value', 'robin/shop-pass');
  await shop('/react'); await k.click('#u'); await listed(3); await pick('robin'); await is('kept.u + "/" + kept.p', 'robin/shop-pass');
});
test('a sign-in in two steps is filled step by step, and is offered whole', async () => {
  await shop('/two'); await k.click('#u'); await listed(3); await pick('wren'); await is('document.getElementById("u").value', 'wren'); await k.click('#go'); await wait(100);
  await k.click('#p'); const l = await listed(3); assert.equal(l.rows[0][0], 'wren', 'the one just used comes first'); await k.key('Escape');
  await k.go(w.at('steps', '/two'), true); await k.write('u', 'dove@x.example'); await k.click('#go'); await wait(100); await k.write('p', 'step-pass'); await k.click('#go');
  assert.equal((await offer()).username, 'dove@x.example'); await k.act('offer', false);
});
test('a login of another host of the site is offered apart, by the name of that host; of another site, never', async () => {
  await k.run(async (_e, at) => { await globalThis.kudzu.vault.save(at, 'ibis', 'port-pass'); }, 'http://shop.localhost:1');
  await shop('/login'); await k.click('#p'); const l = await listed(4);
  assert.deepEqual([l.heads, l.rows[2][1]], [['Saved for other parts of shop.localhost'], 'Saved for shop.localhost:1']); await pick(2); await is('p.value', 'port-pass');
  await k.go(w.at('phish', '/login'), true); await k.click('#p'); await wait(300); assert.equal(await list(), null);
  await k.run(() => { const v = globalThis.kudzu.vault; v.remove(v.list().find(l => l.username === 'ibis').id); });
});
test('in a frame of the same site it is just filled in; in one of another site the list says where it goes', async () => {
  const inFrame = code => k.run((_e, c) => globalThis.kudzu.front.active.wc.mainFrame.frames[0].executeJavaScript(c), code);
  const press = async () => { await wait(300); const o = await k.page('(r => ({ x: r.x, y: r.y }))(f.getBoundingClientRect())'), p = await inFrame('(r => ({ x: r.x, y: r.y, b: r.bottom }))(p.getBoundingClientRect())'); await k.mouse('page', { x: Math.round(o.x + 8 + p.x + 50), y: Math.round(o.y + 8 + p.y + 10) }); return { x: o.x + 8 + p.x, y: o.y + 8 + p.b }; };
  await shop(`/frame?src=/login`); const at = await press(), l = await listed(3), b = await k.run(() => globalThis.kudzu.front.active.view.getBounds());
  assert.deepEqual(l.heads, []); assert.ok(Math.abs(l.x + 8 - b.x - at.x) < 3 && Math.abs(l.y - b.y - at.y) < 6, JSON.stringify([l, b, at]));
  await pick('robin'); await wait(200); assert.equal(await inFrame('u.value + "/" + p.value'), 'robin/shop-pass');
  await k.go(w.at('mall', `/frame?src=${encodeURIComponent(w.at('shop', '/login'))}`), true); await press();
  assert.match((await listed(3)).heads[0], /^Into shop\.localhost:\d+, which is inside mall\.localhost$/);
  await k.key('Down'); await wait(300); await k.key('Return'); await wait(200); assert.equal(await inFrame('u.value + "/" + p.value'), 'robin/shop-pass');
});
test('fetch and no new page: offered once the form is gone, not when it stays', async () => {
  await k.go(w.at('spa', '/spa'), true); await k.write('u', 'finch'); await k.write('p', 'bad'); await k.click('#go'); await noOffer();
  await k.page('p.value = ""'); await k.write('p', 'good'); await k.click('#go'); assert.equal((await offer()).username, 'finch'); await k.act('offer', true);
  await k.until('it', () => globalThis.kudzu.vault.list().some(l => l.username === 'finch')); assert.equal(await k.run(async () => (await globalThis.kudzu.vault.get(globalThis.kudzu.vault.list().find(l => l.username === 'finch').id)).password), 'good');
});
test('a page that asks again has refused: nothing is offered', async () => {
  await k.go(w.at('strict', '/login'), true); await k.page('document.forms[0].action = "/refused"'); await k.write('u', 'finch'); await k.write('p', 'wrong'); await k.click('#go'); await k.at(w.at('strict', '/refused')); await noOffer(900);
});
test('never for this site', async () => {
  const go = async () => { await k.go(w.at('quiet', '/login'), true); await k.write('u', 'crow'); await k.write('p', 'caw'); await k.click('#go'); await k.at(w.at('quiet', '/done')); };
  await go(); await offer(); await k.press('#notice button:last-of-type'); await k.until('no offer', () => !globalThis.kudzu.front.state().current.offer);
  await go(); await noOffer(700); assert.deepEqual(await k.run(() => globalThis.kudzu.vault.nevers().length), 1);
});
test('the name can be put right before saving', async () => {
  await k.go(w.at('name', '/login'), true); await k.write('p', 'nameless'); await k.click('#go'); await k.at(w.at('name', '/done')); await offer();
  void k.act('offer', 'change'); await k.until('the dialog', () => globalThis.kudzu.front.dialog); await k.act('dialog', { username: 'kite', password: 'nameless' });
  await k.until('it', () => globalThis.kudzu.vault.list().some(l => l.username === 'kite'));
});
test('a new account: a strong password for both boxes, kept from then on under its name', async () => {
  await k.go(w.at('new', '/join'), true); await k.write('u', 'lark@x.example'); await k.click('#p');
  const l = await listed(2), made = l.rows[0][1]; assert.ok(made.length === 20 && /[a-z]/.test(made) && /[A-Z]/.test(made) && /\d/.test(made));
  await pick(0); await is('p.value === q.value && p.value', made);
  await k.until('it kept', () => globalThis.kudzu.vault.list().some(l => l.username === 'lark@x.example')); assert.equal(await k.run((_e, s) => !!globalThis.kudzu.store.kept(s), 'new.localhost'), true);
  await k.click('#go'); await k.at(w.at('new', '/done')); await noOffer(500);
});
test('a changed password goes to the login it belongs to', async () => {
  await shop('/change'); await k.write('o', 'other-pass'); await k.write('p', 'brand-new'); await k.write('q', 'brand-new'); await k.click('#go'); await k.at(w.at('shop', '/changed'));
  const o = await offer(); assert.deepEqual([o.username, o.update], ['wren', true]); await k.act('offer', true);
  await k.until('it changed', async () => (await globalThis.kudzu.vault.match(globalThis.kudzu.vault.list().find(l => l.username === 'wren').origin, 'wren')).password === 'brand-new');
});
test('an address: chosen once, filled where it belongs, and nowhere out of sight', async () => {
  await k.act('vault:saveAddress', { name: 'Robin Finch', street: '12 Vine St\nApt 3', city: 'Atlanta', state: 'GA', postal: '30307', country: 'US', phone: '4045550100', email: 'robin@x.example' });
  await shop('/shop'); await k.click('#n'); const l = await listed(2); assert.equal(l.rows[0][0], 'Robin Finch'); assert.match(l.heads[0], /^Fills in name, street, city/); assert.doesNotMatch(l.heads[0], /phone/); await pick(0);
  await is('[n, a, c, z, s, l, e].map(f => f.value).join("|") + "|" + hidden.value', 'Robin Finch|12 Vine St|Atlanta|30307|GA|US|robin@x.example|');
  await k.go(w.at('press', '/news'), true); await k.click('#u'); assert.equal((await listed(2)).rows[0][0], 'robin@x.example'); await k.click('#q'); await gone();
});
test('a card: offered after a form, without its code, and filled only on a press', async () => {
  await shop('/pay'); await k.write('n', 'R Finch'); await k.write('c', '4111 1111 1111 1111'); await k.write('x', '04/31'); await k.write('v', '123'); await k.click('#go'); await k.at(w.at('shop', '/done'));
  assert.equal((await offer()).label, 'Visa ending 1111'); await k.act('offer', true); await k.until('it', () => globalThis.kudzu.vault.cards().length === 1);
  assert.doesNotMatch(await k.run(() => JSON.stringify(globalThis.kudzu.store.all('select * from cards').map(c => ({ ...c, secret: 0 })))), /4111|123/);
  await k.go(w.at('till', '/pay'), true); await k.click('#c'); assert.equal((await listed(2)).rows[0][0], 'Visa ending 1111'); await pick(0);
  await is('[n, c, x, v].map(f => f.value).join("|")', 'R Finch|4111111111111111|04/31|');
  await k.click('#v'); await wait(200); assert.equal(await list(), null);
});
test('a private window fills in, and keeps nothing', async () => {
  const n = await k.run(() => globalThis.kudzu.vault.list().length); await k.run(() => { globalThis.kudzu.openWindow({ private: true }); });
  await shop('/login'); await k.click('#p'); await listed(3); await pick('robin'); await is('u.value', 'robin');
  await k.go(w.at('hush', '/login'), true); await k.write('u', 'owl'); await k.write('p', 'hoot'); await k.click('#go'); await k.at(w.at('hush', '/done')); await noOffer(600);
  await k.go(w.at('hush', '/join'), true); await k.click('#p'); await wait(250); assert.equal(await list(), null);
  assert.equal(await k.run(() => globalThis.kudzu.vault.list().length), n); await k.run(() => globalThis.kudzu.front.close());
});
