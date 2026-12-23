// The shield and the user's own blocker at work together: requests are looked at by an extension of Kudzu's own (src/guard) while others want to look too.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FiltersEngine } from '@ghostery/adblocker';
import { newProfile, start, wait, web } from './harness.mjs';

const js = name => ({ headers: { 'content-type': 'text/javascript' }, html: `(window.ran ??= []).push('${name}')` });
let k, w, dir, id;
before(async () => {
  w = await web({ '/': ({ url, site }) => `<title>${site}</title>${['tracker/t', 'listed/l', 'plain/p'].map(s => { const [host, name] = s.split('/'); return `<script src="http://${host}.localhost:${url.port}/${name}.js"></script>`; }).join('')}`, '/t.js': js('tracker'), '/l.js': js('listed'), '/p.js': js('plain'),
    '/get': ({ site }) => `<title>${site}</title>`, '/post': 'thanks' });
  dir = mkdtempSync(join(tmpdir(), 'kudzu-test-')); mkdirSync(join(dir, 'x'));
  for (const [name, body] of Object.entries({
    'manifest.json': JSON.stringify({ manifest_version: 3, name: 'Blocker', version: '1.0', permissions: ['declarativeNetRequest', 'webRequest'], host_permissions: ['<all_urls>'], action: {}, background: { service_worker: 'w.js' }, declarative_net_request: { rule_resources: [{ id: 'own', enabled: true, path: 'r.json' }] } }),
    'r.json': JSON.stringify([{ id: 1, action: { type: 'block' }, condition: { urlFilter: '||listed.localhost' } }]), 'w.js': `chrome.declarativeNetRequest.setExtensionActionOptions({ displayActionCountAsBadgeText: true }); globalThis.seen = []; chrome.webRequest.onBeforeRequest.addListener(d => { seen.push(d.url); }, { urls: ['<all_urls>'] });`,
  })) writeFileSync(join(dir, 'x', name), body);
  const profile = newProfile(); writeFileSync(join(profile, 'shield.bin'), FiltersEngine.parse('||tracker.localhost^\n||old-ads.com^').serialize());
  k = await start(profile, { env: { KUDZU_NO_SHIELD: '' }, args: [`--host-resolver-rules=MAP old-site.com:80 127.0.0.1:${w.port}, MAP old-site.com:443 127.0.0.1:9`] });
  await k.run(({ dialog }, at) => { dialog.showMessageBox = async () => ({ response: 0 }); dialog.showOpenDialog = async () => ({ filePaths: [at] }); }, join(dir, 'x'));
  await k.until('the filters', () => !!globalThis.kudzu.shield.engine);
});
after(async () => { await k?.end(); w?.stop(); if (dir) rmSync(dir, { recursive: true, force: true }); });
const ran = async site => { await k.go(w.at(site), true); return k.page('window.ran.join()'); };
const up = () => k.until('the guard', () => globalThis.kudzu.sites.guard.up);
const row = async site => (await k.state()).current.ledger.find(r => r.site === site);

test('alone, the shield looks at requests itself', async () => {
  assert.equal(await ran('one'), 'listed,plain'); assert.equal(await k.run(() => globalThis.kudzu.sites.guard.up), false);
});
test('beside a blocker both stop what they know, and both are counted', async () => {
  await k.act('ext:unpacked'); [{ id }] = (await k.state()).extensions; await up();
  assert.equal(await ran('two'), 'plain');
  await k.until('the counts', () => { const l = globalThis.kudzu.front.state().current.ledger; return ['tracker.localhost', 'listed.localhost'].every(s => l.find(r => r.site === s)?.blocked === 1); });
  assert.deepEqual([(await row('plain.localhost')).requests, (await row('plain.localhost')).blocked], [1, 0]);
  await k.until('the number on its button', () => globalThis.kudzu.front.state().extensions[0].badge?.text === '1'); // the shield's own is not its doing
  assert.equal(w.seen.filter(r => r.site === 'plain').at(-1).headers['sec-gpc'], '1');
  assert.ok(await k.run(() => globalThis.kudzu.front.state().filters.includes('Blocker')));
});
test('the shield can be down for one site, and the signal off, while the blocker goes on', async () => {
  await k.act('shield', false); await k.at(w.at('two')); await k.until('it to have run', () => globalThis.kudzu.front.active.wc.executeJavaScript('window.ran?.join() === "tracker,plain"'));
  assert.equal(await ran('three'), 'plain');
  await k.act('set', 'gpc', false); await ran('four'); assert.equal(w.seen.filter(r => r.site === 'plain').at(-1).headers['sec-gpc'], undefined); await k.act('set', 'gpc', true);
  await k.act('set', 'filter', 'extensions'); assert.equal(await ran('five'), 'tracker,plain'); await k.act('set', 'filter', 'shield'); assert.equal(await ran('six'), 'plain');
});
test('https is tried first and http taken where there is none; what is posted is counted', async () => {
  await k.act('visit', 'http://old-site.com/get', true); await k.at('http://old-site.com/get'); assert.ok(await k.run(() => globalThis.kudzu.sites.plainHttp.has('old-site.com')));
  await k.go(w.at('seven', '/get')); await k.page('fetch("/post", { method: "POST", body: "x".repeat(5000) }).then(() => 0)');
  await k.until('the count', () => globalThis.kudzu.front.state().current.ledger.find(r => r.site === 'seven.localhost')?.sent === 5000);
});
test('it asks before a page from the web reaches this computer, and says what browser this is', async () => {
  const reach = () => k.page(`fetch('${w.at('mine', '/post')}', { mode: 'no-cors' }).then(() => 'reached', () => 'stopped')`), hits = () => w.seen.filter(s => s.site === 'mine').length, asked = () => globalThis.kudzu.front.asker?.asks[0]?.text;
  await k.act('visit', 'http://old-site.com/get', true); await k.at('http://old-site.com/get');
  assert.equal(await reach(), 'stopped'); assert.match(await k.until('the question', asked), /^Let old-site\.com reach devices/); assert.equal(hits(), 0);
  await wait(550); await k.act('answer', true); await k.until('the yes', () => globalThis.kudzu.sites.allowed('http://old-site.com', 'local-network', false)); await wait(100);
  assert.equal(await reach(), 'reached'); assert.equal(hits(), 1);
  await k.act('allow', 'local-network', false); await wait(100); assert.equal(await reach(), 'stopped'); await wait(200); assert.ok(!await k.run(asked)); assert.equal(hits(), 1);
  await k.go(w.at('seven', '/get')); assert.match(w.seen.filter(s => s.site === 'seven' && s.path === '/get').at(-1).headers['sec-ch-ua'], /Chromium/);
});
test('a page that is gone back to is judged as itself', async () => {
  await k.go(w.at('two')); await k.go(w.at('eight')); await k.act('back'); await k.at(w.at('two')); await wait(200);
  assert.equal(await k.page('fetch("//tracker.localhost:" + location.port + "/t.js", { mode: "no-cors" }).then(() => "loaded", () => "stopped")'), 'loaded'); // its shield is down
  await k.act('forward'); await k.at(w.at('eight')); await wait(200);
  assert.equal(await k.page('fetch("//tracker.localhost:" + location.port + "/t.js", { mode: "no-cors" }).then(() => "loaded", () => "stopped")'), 'stopped');
});
test('if its process dies the browser takes over at once, then it comes back', async () => {
  await k.run(async ({ webContents }) => { const g = globalThis.kudzu.sites.guard; webContents.getAllWebContents().find(c => c.getURL().includes(g.id)).forcefullyCrashRenderer(); });
  await k.until('it to be noticed', () => !globalThis.kudzu.sites.guard.up); assert.equal(await ran('nine'), 'listed,plain');
  await up(); await wait(100); assert.equal(await ran('ten'), 'plain');
});
test('it is at work before the first page after a restart, and out of the way when the blocker goes', async () => {
  await k.quit(); w.seen.length = 0; k = await start(k.profile, { env: { KUDZU_NO_SHIELD: '' } }); await k.until('the page', () => !globalThis.kudzu.front.active.loading); await wait(300);
  assert.equal(await k.page('window.ran.join()'), 'plain'); assert.ok(!w.seen.some(r => ['tracker', 'listed'].includes(r.site)));
  await k.run(({ dialog }, at) => { dialog.showMessageBox = async () => ({ response: 0 }); dialog.showOpenDialog = async () => ({ filePaths: [at] }); }, join(dir, 'x'));
  await k.act('ext:remove', id); await k.until('the guard to go', () => !globalThis.kudzu.sites.guard.up); assert.equal(await ran('eleven'), 'listed,plain');
});
test('neither pages nor other extensions can reach it', async () => {
  await k.act('ext:unpacked'); await up(); const guard = await k.run(() => globalThis.kudzu.sites.guard.id); await k.go(w.at('one'), true);
  assert.equal(await k.page(`fetch('chrome-extension://${guard}/manifest.json').then(() => 'read', () => 'refused')`), 'refused'); assert.equal(await k.page('typeof kudzuGuard'), 'undefined');
  assert.deepEqual((await k.state()).extensions.map(x => x.name), ['Blocker']);
});
