import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:https';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { start, wait, web } from './harness.mjs';

const count = ({ req }) => { const n = Number(/n=(\d+)/.exec(req.headers.cookie ?? '')?.[1] ?? 0) + 1; return { headers: { 'set-cookie': `n=${n}; max-age=9999` }, html: `<title>${n}</title><script>localStorage.n = (+localStorage.n || 0) + 1</script>` }; };
let k, w, tls, keys;
before(async () => {
  w = await web({
    '/count': count, '/set': { headers: { 'set-cookie': ['strict=1; SameSite=Strict', 'lax=1; SameSite=Lax', 'none=1; SameSite=None; Secure'] }, html: '<title>set</title>' },
    '/see': ({ req }) => `<title>see</title><pre>${req.headers.cookie ?? ''}</pre><script>document.title = document.cookie || 'none'</script>`,
    '/to': ({ url }) => `<title>to</title><a id=a href="${url.searchParams.get('u')}" style="display:block;height:60px">go</a>`,
    '/hop': ({ url }) => ({ status: 302, headers: { location: url.searchParams.get('u'), 'set-cookie': 'hop=1; max-age=999' } }),
    '/embed': ({ url }) => `<title>embed</title><iframe src="${url.searchParams.get('u')}"></iframe>`,
    '/where': '<title>where</title><button id=b style="width:90px;height:40px" onclick="navigator.geolocation.getCurrentPosition(() => document.title = `yes`, e => document.title = `no ` + e.code)">b</button>',
    '/': ({ site }) => `<title>plain ${site}</title>`,
  });
  keys = mkdtempSync(join(tmpdir(), 'kudzu-test-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '2', '-subj', '/CN=bad.example', '-keyout', join(keys, 'k'), '-out', join(keys, 'c')], { stdio: 'ignore' });
  tls = createServer({ key: readFileSync(join(keys, 'k')), cert: readFileSync(join(keys, 'c')) }, (q, r) => { r.setHeader('content-type', 'text/html'); r.end('<title>behind a bad certificate</title>'); });
  await new Promise(r => tls.listen(0, '127.0.0.1', r));
  k = await start(undefined, { env: { KUDZU_GRACE_MS: '600' }, args: [`--host-resolver-rules=MAP plain.example:80 127.0.0.1:${w.port}, MAP plain.example:443 127.0.0.1:9, MAP bad.example:443 127.0.0.1:${tls.address().port}, MAP bad.example:80 127.0.0.1:${w.port}`] });
});
after(async () => { await k?.end(); w?.stop(); tls?.close(); tls?.closeAllConnections(); if (keys) rmSync(keys, { recursive: true }); });
const last = path => w.seen.findLast(r => r.path === path);
const title = () => k.page('document.title');
const closeAll = async () => { await k.run(() => { const w = globalThis.kudzu.front, old = [...w.tabs]; w.add(); for (const t of old) t.close(true); }); await k.until('them to go', () => globalThis.kudzu.front.tabs.length === 1); };

test('tabs share a site; it forgets you a little after the last of them closes', async () => {
  await k.go(w.at('one', '/count')); assert.equal(await title(), '1');
  await k.go(w.at('one', '/count'), true); assert.equal(await title(), '2');
  await k.go(w.at('two', '/count')); // the tab has moved on, but its Back still leads there
  await k.act('close', (await k.state()).tabs[0].id); await wait(900);
  await k.go(w.at('one', '/count'), true); assert.equal(await title(), '3');
  await closeAll(); await k.act('reopen'); await k.at(w.at('one', '/count')); await wait(900);
  await k.act('reload'); await k.until('4: reopened in time, nothing was lost', () => globalThis.kudzu.front.active.title === '4');
  await closeAll(); await wait(1000);
  await k.go(w.at('one', '/count')); assert.equal(await k.page('document.title + localStorage.n'), '11');
});
test('a kept site is not forgotten, and what is not kept is gone after a restart', async () => {
  await closeAll();
  await k.go(w.at('kept', '/count')); await k.press('.lock'); await k.press('.panel .switch');
  await k.until('it to be kept', () => globalThis.kudzu.store.kept('kept.localhost')); await k.act('overlay', null);
  await k.go(w.at('loose', '/count'), true); await closeAll(); await wait(900);
  await k.go(w.at('kept', '/count')); assert.equal(await title(), '2');
  await k.go(w.at('loose', '/count')); assert.equal(await title(), '1');
  await k.go(w.at('open', '/count'), true); await k.act('close', (await k.state()).tabs[0].id);
  const profile = k.profile;
  await k.quit(); k = await start(profile);
  await k.at(w.at('open', '/count')); await k.act('reload'); await k.until('2: a site whose tab is still open knows you', () => globalThis.kudzu.front.active.title === '2');
  await k.go(w.at('loose', '/count')); assert.equal(await title(), '1');
  await k.go(w.at('kept', '/count')); assert.equal(await title(), '3');
});
test('a site you were only sent through forgets you at once', async () => {
  const end = w.at('gamma', '/see'), hop = w.at('hopper', '/hop?u=' + encodeURIComponent(end));
  await k.go(w.at('alpha', '/to?u=' + encodeURIComponent(hop))); await k.click('#a'); await k.at(end); await wait(300);
  await k.go(w.at('hopper', '/see')); assert.equal(last('/see').headers.cookie, undefined);
});
test('a site embedded in another gets none of its cookies', async () => {
  await k.go(w.at('widget', '/set')); await k.act('keep', true);
  await k.go(w.at('widget', '/see')); assert.equal(last('/see').headers.cookie, 'strict=1; lax=1; none=1');
  await k.go(w.at('host', '/embed?u=' + encodeURIComponent(w.at('widget', '/see'))));
  assert.equal(last('/see').headers['sec-fetch-dest'], 'iframe'); assert.equal(last('/see').headers.cookie, undefined);
  assert.equal(await k.run(() => globalThis.kudzu.front.active.wc.mainFrame.frames[0].executeJavaScript('document.title')), 'none');
});
test('a private window shares nothing, writes nothing down, and forgets everything', async () => {
  await k.go(w.at('kept', '/count')); const seen = Number(await title()), visits = () => k.run(() => globalThis.kudzu.store.one('select count(*) n from visits').n), before = await visits();
  await k.key('n', 'control', 'shift'); await k.until('the window', () => globalThis.kudzu.front.private);
  await k.go(w.at('kept', '/count')); assert.equal(await title(), '1');
  await k.go(w.at('secret', '/count')); assert.equal(await k.ui('getComputedStyle(document.getElementById("bar")).backgroundColor'), 'rgb(36, 28, 43)');
  assert.equal(await visits(), before);
  assert.equal(await k.run(() => globalThis.kudzu.store.one("select count(*) n from tabs where data like '%secret%'").n + globalThis.kudzu.store.one("select count(*) n from sites where site like 'secret%'").n), 0);
  await k.run(() => globalThis.kudzu.front.close()); await k.until('it to close', () => !globalThis.kudzu.front.private); await wait(200);
  await k.key('n', 'control', 'shift'); await k.until('another', () => globalThis.kudzu.front.private);
  await k.go(w.at('secret', '/count')); assert.equal(await title(), '1');
  await k.run(() => globalThis.kudzu.front.close()); await k.until('it to close', () => !globalThis.kudzu.front.private);
  await k.go(w.at('kept', '/count')); assert.equal(await title(), String(seen + 1));
});
test('permissions are asked for once, shown, and can be taken back', async () => {
  await k.go(w.at('map', '/where')); await k.click('#b');
  await k.until('the question', () => globalThis.kudzu.front.state().current.ask);
  await k.says('notice', /Let map\.localhost:\d+ know where you are\?/);
  await k.press('#notice button:last-child'); await k.until('the no', () => globalThis.kudzu.front.active.title === 'no 1');
  await k.act('reload'); await k.at(w.at('map', '/where')); await k.click('#b'); await k.until('no again, unasked', () => globalThis.kudzu.front.active.title === 'no 1');
  assert.deepEqual((await k.state()).current.allowed, [{ what: 'geolocation', allow: false }]);
  await k.act('allow', 'geolocation', true);
  assert.equal(await k.page('navigator.permissions.query({name:"geolocation"}).then(p => p.state)'), 'granted');
});
test('http becomes https where that answers, and is http again where it does not', async () => {
  profileRules: { await k.end(); k = await start(undefined, { args: [`--host-resolver-rules=MAP plain.example:80 127.0.0.1:${w.port}, MAP plain.example:443 127.0.0.1:9, MAP bad.example:443 127.0.0.1:${tls.address().port}`] }); break profileRules; }
  await k.act('visit', 'http://plain.example/'); await k.at('http://plain.example/');
  assert.equal(await title(), 'plain plain.example');
  assert.match(await k.ui('document.querySelector(".lock").innerText'), /Not encrypted/);
});
test('a bad certificate stops the page, and going on is your own doing', async () => {
  await k.act('visit', 'https://bad.example/');
  await k.until('the stop', () => { const c = globalThis.kudzu.front.state().current; return /CERT/.test(c.error) && c.certificate; });
  await k.press('.lost .danger'); await k.at('https://bad.example/');
  await k.until('its title', () => globalThis.kudzu.front.active.wc.executeJavaScript('document.title === "behind a bad certificate"'));
});
test('the ledger counts who was talked to and what was stopped', async () => {
  await k.run(() => { globalThis.kudzu.shield.engine = { onBeforeRequest: (d, cb) => cb(d.url.includes('tracker') ? { cancel: true } : {}), onInjectCosmeticFilters: () => {}, onIsMutationObserverEnabled: () => false }; });
  await k.go(w.at('paper', '/'));
  await k.page(`fetch('http://tracker.localhost:${w.port}/t', {mode:'no-cors'}).catch(()=>{}); fetch('/x', {method:'POST', body:'12345'}); 0`);
  const l = await k.until('both rows', () => { const l = globalThis.kudzu.front.state().current.ledger; return l.length > 1 && l; });
  assert.deepEqual(l.map(r => [r.site, r.blocked, r.sent]), [['tracker.localhost', 1, 0], ['paper.localhost', 0, 5]]);
  assert.ok(!w.seen.some(r => r.site === 'tracker'));
  assert.equal(last('/').headers['sec-gpc'], '1');
});
