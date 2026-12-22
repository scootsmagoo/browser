import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { start, wait, web } from './harness.mjs';

const para = (...p) => p.map(t => `<p>${t}</p>`).join('');
const base = ['Pueraria montana was planted along the railway cuttings to hold the red clay in place.', 'It grows about a foot a day in July and climbs whatever does not move away from it.'];
let text = base, k, w;
before(async () => {
  w = await web({ '/vine': () => `<title>On vines</title><article><h1>On vines</h1>${para(...text)}</article><img src="/pic">`, '/pic': { headers: { 'content-type': 'image/svg+xml' }, html: '<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>' },
    '/bank': `<title>Bank</title>${para('Your marsupial balance is twelve thousand and nobody else should ever read this sentence.')}<input type=password>`,
    '/mail': `<title>Mail</title>${para('A private letter about wombats that is quite long enough to be remembered by the archive.')}`,
    '/ads': `<title>ads</title><script src="//tracker.localhost:PORT/t.js"></script>`,
    '/tidy': '<title>tidy</title><div id="banner" style="height:90px">Subscribe!</div><p>text</p>' });
  k = await start();
});
after(async () => { await k?.end(); w?.stop(); });
const search = q => k.run((_e, q) => globalThis.browser.store.search(q), q);

test('a page that was read can be found by its words and opened offline', async () => {
  await k.go(w.at('garden', '/vine'), true);
  assert.equal((await search('railway')).length, 0, 'not before it has been read');
  await k.until('the page to be remembered', () => globalThis.browser.state().current.remembered);
  assert.equal((await search('trains beside the railway cuttings')).length, 1, 'roughly the words is enough');
  const [hit] = await search('railw');
  assert.equal(hit.title, 'On vines');
  await k.until('the copy', (_e, f) => process.getBuiltinModule('fs').existsSync(f), join(k.profile, 'archive', `${hit.id}.mhtml`));
  const before = w.seen.length;
  await k.act('copy', hit.id, true);
  const c = await k.at(`kudzu://page/${hit.id}`);
  assert.equal(c.jar, 'copy'); assert.equal(c.copyOf.url, w.at('garden', '/vine'));
  await wait(300);
  assert.equal(w.seen.length, before, 'nothing was asked of the network');
});
test('coming back shows what is new', async () => {
  text = [base[0], 'The goats arrived in the spring and had cleared the whole bank by the end of May.'];
  await k.go(w.at('garden', '/vine'), true);
  const ch = await k.until('the change', () => globalThis.browser.state().current.changes);
  assert.deepEqual([ch.added, ch.removed], [[text[1]], [base[1]]]);
  await k.act('overlay', 'changes');
  await k.until('the panel', () => globalThis.browser.ui.webContents.executeJavaScript('document.getElementById("over").innerText.includes("goats arrived")'));
  await k.act('overlay', null);
});
test('pages with a password field, and pages of kept sites, are not remembered', async () => {
  await k.go(w.at('bank', '/bank'), true); await wait(2800);
  assert.equal((await search('marsupial')).length, 0);
  await k.go(w.at('post', '/mail'), true); await k.act('keep'); await wait(2800);
  assert.equal((await search('wombats')).length, 0);
  await k.act('remember', true);
  await k.until('the page, once allowed', () => globalThis.browser.store.search('wombats').length);
});
test('search takes anything without falling over', async () => {
  for (const q of ['"', 'a AND', 'x* OR (', '-', "it's", 'NEAR(']) await search(q);
});
test('the ledger counts who was talked to and what was stopped', async () => {
  await k.run(() => { globalThis.browser.shield.engine = { onBeforeRequest: (d, cb) => cb(d.url.includes('tracker') ? { cancel: true } : {}), onInjectCosmeticFilters: () => {}, onIsMutationObserverEnabled: () => false }; });
  await k.go(w.at('paper', '/tidy'), true);
  await k.page(`fetch('http://tracker.localhost:${w.port}/t', {mode:'no-cors'}).catch(()=>{}); fetch('/x', {method:'POST', body:'12345'}); 0`);
  const l = await k.until('both rows', () => { const l = globalThis.browser.state().current.ledger; return l.length > 1 && l; });
  assert.deepEqual(l.map(r => [r.site, r.blocked, r.sent]), [['tracker.localhost', 1, 0], ['paper.localhost', 0, 5]]);
  assert.ok(!w.seen.some(r => r.site === 'tracker'));
});
test('what is removed from a site stays removed', async () => {
  await k.go(w.at('paper', '/tidy'), true);
  await k.run(() => globalThis.browser.removeForGood(globalThis.browser.current, '#banner'));
  assert.equal(await k.page('getComputedStyle(banner).display'), 'none');
  await k.go(w.at('paper', '/tidy'), true); await wait(200);
  assert.equal(await k.page('getComputedStyle(banner).display'), 'none');
  await k.run(() => globalThis.browser.removeForGood(globalThis.browser.current, 'p { } * '));
  assert.equal((await k.state()).current.mods, 1, 'a selector that is not only a selector is refused');
});
test('the shell can list, search and close', async () => {
  const sh = c => execFileSync('sh', ['-c', c], { env: { ...process.env, KUDZU_DIR: k.profile }, encoding: 'utf8' });
  assert.equal(statSync(join(k.profile, 'kudzu.sock')).mode & 0o777, 0o600);
  assert.match(sh('bin/kudzu.mjs search railway'), /On vines\thttp/);
  const n = sh('bin/kudzu.mjs tabs').trim().split('\n').length;
  sh('bin/kudzu.mjs tabs | grep paper | bin/kudzu.mjs close');
  const left = sh('bin/kudzu.mjs tabs');
  assert.ok(left.trim().split('\n').length < n && !left.includes('paper'));
});
test('forgetting a site removes all of it', async () => {
  await k.go(w.at('garden', '/vine'), true);
  const ids = await k.run(() => globalThis.browser.store.all("select id from pages where site='garden.localhost'").map(r => r.id));
  await k.run(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 0 }); });
  await k.act('forget');
  assert.equal((await search('railway')).length, 0);
  assert.ok(ids.length && ids.every(id => !existsSync(join(k.profile, 'archive', `${id}.mhtml`))));
  assert.equal(await k.run(() => globalThis.browser.store.one("select (select count(*) from nodes where site='garden.localhost') + (select count(*) from sites where site='garden.localhost') n").n), 0);
});
