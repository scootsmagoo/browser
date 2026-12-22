// What a page, an extension or a private window must not be able to do.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { start, wait, web } from './harness.mjs';

const big = 'style="display:block;height:44px"', file = { headers: { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment; filename=f.bin' }, html: 'data' };
let k, w, tls, dir, tlsHits = 0;
before(async () => {
  w = await web({
    '/': ({ site }) => `<title>${site}</title>`, '/file': file, '/none': { status: 204 }, '/hold': `<title>hold</title><input id=i><script>onbeforeunload = e => e.preventDefault()</script>`,
    '/many': `<title>many</title><button id=b ${big} onclick="for (let i = 0; i < 12; i++) window.open('/')">b</button>`,
    '/blank': `<title>blank</title><button id=b ${big} onclick="w = window.open('about:blank'); w.eval('navigator.geolocation.getCurrentPosition(() => opener.document.title = 1, () => opener.document.title = \\'refused\\')')">b</button>`,
    '/picture': ({ url }) => `<title>picture</title><img src="${url.searchParams.get('u')}">`,
    '/locked': { status: 401, headers: { 'www-authenticate': 'Basic realm="Your bank session has expired"' }, html: '<title>locked</title>' },
    '/get': ({ url }) => `<title>get</title><a id=a target=_blank href="/file" ${big}>a</a>`,
  });
  dir = mkdtempSync(join(tmpdir(), 'kudzu-test-')); for (const d of ['x', 'down']) mkdirSync(join(dir, d));
  writeFileSync(join(dir, 'x/manifest.json'), JSON.stringify({ manifest_version: 3, name: 'Modest', version: '1', permissions: ['notifications'], options_page: 'o.html' })); writeFileSync(join(dir, 'x/o.html'), '<title>modest</title>');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '2', '-subj', '/CN=files.example', '-keyout', join(dir, 'k'), '-out', join(dir, 'c')], { stdio: 'ignore' });
  const { readFileSync } = await import('node:fs');
  tls = createServer({ key: readFileSync(join(dir, 'k')), cert: readFileSync(join(dir, 'c')) }, (_q, r) => { tlsHits++; r.writeHead(200, file.headers); r.end('data'); });
  await new Promise(r => tls.listen(0, '127.0.0.1', r));
  k = await start(undefined, { args: ['--ignore-certificate-errors', `--host-resolver-rules=MAP router.lan:80 127.0.0.1:${w.port}, MAP old-site.com:80 127.0.0.1:${w.port}, MAP old-site.com:443 127.0.0.1:9, MAP files.example:443 127.0.0.1:${tls.address().port}, MAP files.example:80 127.0.0.1:${w.port}`] });
  await k.act('set', 'downloads', join(dir, 'down'));
});
after(async () => { await k?.end(); w?.stop(); tls?.closeAllConnections(); tls?.close(); if (dir) rmSync(dir, { recursive: true, force: true }); });
const here = async () => (await k.state()).current, one = (sql, ...a) => k.run((_e, [sql, a]) => globalThis.kudzu.store.one(sql, ...a), [sql, a]);
const settled = () => k.until('it to settle', () => { const c = globalThis.kudzu.front.state().current; return !c.loading && !c.pending; });

test('the address is the page\'s own, whatever was asked for and did not come', async () => {
  const evil = w.at('evil', '/hold');
  await k.go(evil); await k.write('i', 'x');
  await k.run(({ dialog }) => { globalThis.asked = []; dialog.showMessageBoxSync = (_w, o) => { globalThis.asked.push(o.message); return 1; }; });
  await k.act('visit', w.at('bank')); await k.until('the question', () => globalThis.asked.length); await settled();
  assert.match((await k.run(() => globalThis.asked))[0], /^Leave evil\.localhost/); assert.deepEqual([(await here()).url, (await here()).site], [evil, 'evil.localhost']);
  await k.run(({ dialog }) => { dialog.showMessageBoxSync = () => 0; }); await k.go(w.at('evil'));
  for (const path of ['/none', '/file']) { await k.act('visit', w.at('bank', path)); await wait(150); await settled(); assert.equal((await here()).url, w.at('evil'), path); }
});
test('while it is on its way it is shown as that, and claims nothing', async () => {
  const seen = await k.run((_e, u) => { const k = globalThis.kudzu; void k.act(k.front, 'visit', [u, false]); const c = k.front.state().current; return [c.url, c.pending, c.site, c.secure, c.logins.length]; }, w.at('bank'));
  assert.deepEqual(seen, [w.at('bank'), true, '', false, 0]); await k.at(w.at('bank')); assert.equal((await here()).site, 'bank.localhost');
});
test('a tab opened for a download goes when the download has begun', async () => {
  await k.go(w.at('files', '/get')); const n = (await k.state()).tabs.length, had = readdirSync(join(dir, 'down')).length;
  await k.click('#a'); await k.until('it to be saved', () => !globalThis.kudzu.downloads.running() && globalThis.kudzu.downloads.recent(false).some(d => d.state === 'done')); await wait(200);
  assert.equal((await k.state()).tabs.length, n); assert.equal(readdirSync(join(dir, 'down')).length, had + 1);
});
test('a download asked for over http comes once, over https', async () => {
  await k.go(w.at('one')); const had = readdirSync(join(dir, 'down')).length, plain = w.seen.filter(r => r.site === 'files.example').length;
  await k.act('visit', 'http://files.example/file'); await k.until('it', () => globalThis.kudzu.downloads.recent(false).some(d => d.url.startsWith('https://files.example') && d.state === 'done')); await wait(5300);
  assert.deepEqual([tlsHits, w.seen.filter(r => r.site === 'files.example').length - plain, readdirSync(join(dir, 'down')).length - had], [1, 0, 1]); assert.equal((await here()).url, w.at('one'));
});
test('a name typed without a scheme reaches a site that has only http', async () => {
  await k.act('visit', 'old-site.com'); await k.at('http://old-site.com/'); await k.act('visit', 'router.lan'); await k.at('http://router.lan/');
  await k.act('overlay', 'omni'); await k.drawn('document.activeElement?.matches(".finder input")'); await k.type('old-si'); await k.drawn('document.querySelector(".finder input").value === "old-site.com"'); await k.key('Return'); await k.at('http://old-site.com/');
});
test('a long name in front of a site cannot push the site out of sight', async () => {
  const long = `http://accounts.google.com.signin.v2.identifier.continue.flow.entry.service.login.evil.localhost:${w.port}/${'x'.repeat(300)}`;
  await k.run(() => globalThis.kudzu.front.base.setSize(760, 500)); await k.act('visit', long); await k.until('the page', () => globalThis.kudzu.front.state().current.site === 'evil.localhost' && !globalThis.kudzu.front.state().current.loading);
  const box = await k.drawn('(() => { const b = document.querySelector("#address .text b span")?.getBoundingClientRect(), t = document.querySelector("#address .text").getBoundingClientRect(); return b && /evil/.test(document.querySelector("#address .text b").innerText) && { b: [b.left, b.right], t: [t.left, t.right], win: innerWidth, ok: b.width > 0 && b.left >= t.left && b.right <= t.right + 1 }; })()');
  assert.ok(box.ok, JSON.stringify(box)); await k.run(() => globalThis.kudzu.front.base.setSize(1440, 900));
});
test('one click opens one window', async () => {
  await k.go(w.at('many', '/many')); const n = (await k.state()).tabs.length; await k.click('#b'); await wait(400);
  assert.equal((await k.state()).tabs.length, n + 1); assert.equal(await k.run(() => globalThis.kudzu.front.tabs.find(t => t.title === 'many').popupsBlocked), 11);
});
test('a sign-in dialog is for the page in front, and for its own site only', async () => {
  await k.go(w.at('one')); const first = (await here()).id;
  await k.go(w.at('evil', '/picture?u=' + encodeURIComponent(w.at('other', '/locked'))), true); await wait(200); assert.equal((await k.state()).dialog, null, 'a picture from elsewhere');
  await k.run((_e, u) => { globalThis.kudzu.front.add({ url: u, show: false }); }, w.at('evil', '/locked')); await k.act('show', first); await wait(300);
  assert.equal((await k.state()).dialog, null, 'a tab behind'); assert.equal((await here()).id, first);
  await k.act('show', (await k.state()).tabs.at(-1).id); await k.until('the dialog', () => /Sign in to evil/.test(globalThis.kudzu.front.state().dialog?.title));
  await k.act('show', first); assert.equal((await k.state()).dialog, null, 'it stays with its tab'); await k.act('show', (await k.state()).tabs.at(-1).id); await k.until('it again', () => globalThis.kudzu.front.state().dialog);
  await k.act('dialog', null); await k.until('the page without it', () => globalThis.kudzu.front.active.title === 'locked');
});
test('a page without an address gets no permission, and no harm is done', async () => {
  await k.go(w.at('blank', '/blank')); await k.click('#b'); await k.until('the no', () => [...globalThis.kudzu.tabs()].some(t => t.title === 'refused')); assert.doesNotMatch(k.log.join(''), /Invalid URL/);
});
test('an extension gets what its manifest names, and asks for the rest', async () => {
  await k.run(({ dialog }, at) => { dialog.showMessageBox = async () => ({ response: 0 }); dialog.showOpenDialog = async () => ({ filePaths: [at] }); }, join(dir, 'x'));
  await k.act('ext:unpacked'); const [{ id }] = (await k.state()).extensions; await k.act('ext:options', id); await k.until('its page', () => globalThis.kudzu.front.active.title === 'modest' && !globalThis.kudzu.front.active.loading);
  const has = name => k.page(`navigator.permissions.query({ name: '${name}' }).then(p => p.state)`);
  assert.deepEqual([await has('notifications'), await has('geolocation'), await has('camera'), await has('clipboard-read')].map(s => s === 'granted'), [true, false, false, false]);
  await k.page('navigator.geolocation.getCurrentPosition(() => {}, () => {}); 0'); await k.until('the question', () => /^Let Modest know where you are/.test(globalThis.kudzu.front.state().current.ask?.text)); await k.act('answer', true);
  assert.equal(await has('geolocation'), 'granted'); assert.deepEqual((await k.state()).extensions[0].allowed.map(a => a.what), ['geolocation']);
  await k.act('ext:disallow', id, 'geolocation'); assert.notEqual(await has('geolocation'), 'granted');
});
test('a private window writes down no trail, no shield and no visit', async () => {
  await k.go(w.at('dig')); await k.act('track'); const trail = await one('select id from trails order by id desc'), tab = (await here()).id;
  await k.act('visit', w.at('one'), true); await k.act('close', tab); await k.until('the trail to close', () => globalThis.kudzu.store.one('select closed_at from trails order by id desc').closed_at);
  await k.key('n', 'control', 'shift'); await k.until('the window', () => globalThis.kudzu.front.private);
  assert.ok(!(await k.act('ask', 'dig', 'search')).some(f => f.kind === 'trail'));
  await k.go(w.at('hush')); await k.act('shield', false); await settled(); assert.equal((await here()).shield, false); assert.equal(await one("select 1 from sites where site like 'hush%'"), undefined);
  await k.run((_e, u) => { const t = globalThis.kudzu.front.active; globalThis.kudzu.menus.page(t, { linkURL: u, pageURL: '', srcURL: '', mediaType: 'none', selectionText: '', editFlags: {}, mediaFlags: {} }); }, w.at('hush', '/two')); await k.choose('Open link in a new window');
  await k.until('another private window', () => globalThis.kudzu.front.private && [...globalThis.kudzu.windows].filter(w => w.private).length === 2 && !globalThis.kudzu.front.active.loading); assert.equal(await one("select 1 from visits where site like 'hush%'"), undefined);
  await k.act('trail', trail.id); await k.until('it in an ordinary window', () => [...globalThis.kudzu.tabs()].some(t => t.trail !== null && !t.win.private)); assert.ok(await k.run(() => [...globalThis.kudzu.tabs()].every(t => !t.win.private || t.trail === null)));
  await k.run(() => { for (const w of [...globalThis.kudzu.windows]) if (w.private) w.close(); }); await k.until('them to go', () => globalThis.kudzu.windows.size === 1);
});
test('a forgotten site is not among the closed tabs, and one half forgotten is not lost sight of', async () => {
  await k.go(w.at('shame'), true); await k.run(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 0 }); }); await k.act('forget');
  assert.equal(await k.run(() => globalThis.kudzu.closed.some(c => c.saved.entries?.some(e => /shame/.test(e.url)))), false); assert.equal(await one("select 1 from origins where site like 'shame%'"), undefined);
  await k.go(w.at('stuck'), true); const rows = await k.run(async () => { const { sites, store } = globalThis.kudzu, real = sites.main.clearData; sites.main.clearData = async () => { throw new Error('cut off'); }; await sites.wipe('stuck.localhost'); sites.main.clearData = real; return store.one("select count(*) n from origins where site='stuck.localhost'").n; });
  assert.equal(rows, 1);
});
