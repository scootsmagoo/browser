import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { start, web } from './harness.mjs';

const count = ({ req }) => { const n = Number(/n=(\d+)/.exec(req.headers.cookie ?? '')?.[1] ?? 0) + 1; return { headers: { 'set-cookie': `n=${n}; max-age=9999` }, html: `<title>${n}</title><script>localStorage.n = (+localStorage.n || 0) + 1</script>` }; };
const cookies = [`strict=1; SameSite=Strict`, `lax=1; SameSite=Lax`, `none=1; SameSite=None; Secure`];
let k, w;
before(async () => {
  w = await web({
    '/count': count,
    '/set': { headers: { 'set-cookie': cookies }, html: '<title>set</title>' },
    '/see': ({ req }) => `<title>see</title><pre>${req.headers.cookie ?? ''}</pre>`,
    '/to': ({ url }) => `<title>to</title><a id=a href="${url.searchParams.get('u')}" style="display:block;height:60px">go</a>`,
    '/post': ({ url }) => `<title>post</title><form id=f method=post action="${url.searchParams.get('u')}"><input name=q value="a b&c"><button id=a>go</button></form>`,
    '/hop': ({ url }) => ({ status: 302, headers: { location: url.searchParams.get('u'), 'set-cookie': 'hop=1' } }),
    '/file': { headers: { 'content-disposition': 'attachment; filename=x.bin', 'content-type': 'application/octet-stream' }, html: 'x' },
    '/embed': ({ url }) => `<title>embed</title><iframe src="${url.searchParams.get('u')}"></iframe>`,
  });
  k = await start();
});
after(async () => { await k?.end(); w?.stop(); });
const jarNow = () => k.run(() => globalThis.browser.current.pane.jar.name);
const last = path => w.seen.findLast(r => r.path === path);

const shut = () => k.run(() => { const b = globalThis.browser; for (const l of [...b.leaves.values()]) b.close(l); });

test('tabs share a throwaway site; it is forgotten when the last of them closes', async () => {
  await k.go(w.at('one', '/count'), true);
  assert.equal(await k.page('document.title'), '1');
  await k.act('reload'); await k.until('the second visit', () => globalThis.browser.state().current.title === '2');
  await k.go(w.at('one', '/count'), true);
  assert.equal(await k.page('document.title'), '3', 'another tab is the same visitor');
  const leaf = (await k.state()).current.leaf;
  await k.go(w.at('two', '/count')); // the tab has moved on, but its Back still leads there
  await k.act('close', (await k.state()).trails.flatMap(t => t.leaves).find(l => l.id !== leaf).id);
  await k.go(w.at('one', '/count'), true);
  assert.equal(await k.page('document.title'), '4');
  await shut();
  await k.go(w.at('one', '/count'), true);
  assert.equal(await k.page('document.title + localStorage.n'), '11');
});

test('a link to another site goes on in that site\'s own jar, and back returns', async () => {
  const b = w.at('beta', '/count'), a = w.at('alpha', '/to?u=' + encodeURIComponent(b));
  await k.go(a, true);
  const jarA = await jarNow();
  await k.click('#a'); await k.at(b);
  assert.notEqual(await jarNow(), jarA);
  assert.equal(last('/count').headers.referer, `http://alpha.localhost:${w.port}/`, 'only the origin is told');
  await k.act('back'); await k.at(a);
  assert.equal(await jarNow(), jarA);
  const nodes = (await k.state()).trails.find(t => t.nodes.some(n => n.url === a)).nodes;
  assert.deepEqual(nodes.map(n => n.parent === nodes[0].id), [false, true]);
});

test('a redirect through a third site leaves its cookie in a jar of its own', async () => {
  const end = w.at('gamma', '/see'), hop = w.at('tracker', '/hop?u=' + encodeURIComponent(end));
  await k.go(w.at('alpha', '/to?u=' + encodeURIComponent(hop)), true);
  await k.click('#a'); await k.at(end);
  assert.equal(await k.page('document.body.innerText.trim()'), '');
  const s = await k.state();
  assert.deepEqual(s.trails.find(t => t.id === s.current.trail).nodes.map(n => n.site), ['alpha.localhost', 'gamma.localhost']);
  await k.go(w.at('tracker', '/see'), true);
  assert.equal(await k.page('document.body.innerText.trim()'), '', 'and it is forgotten at once, with the tab still open');
});

test('SameSite holds across the swap: a link sends no Strict cookie, a form only None', async () => {
  await k.go(w.at('bank', '/set'), true);
  await k.act('keep');
  await k.go(w.at('bank', '/see'));
  assert.equal(last('/see').headers.cookie, 'strict=1; lax=1; none=1', 'going there yourself sends them all');
  await k.go(w.at('evil', '/to?u=' + encodeURIComponent(w.at('bank', '/see'))), true);
  await k.click('#a'); await k.at(w.at('bank', '/see'));
  assert.equal(last('/see').headers.cookie, 'lax=1; none=1');
  assert.equal(last('/see').headers['sec-fetch-site'], 'cross-site');
  await k.go(w.at('evil', '/post?u=' + encodeURIComponent(w.at('bank', '/see'))), true);
  await k.click('#a'); await k.at(w.at('bank', '/see'));
  const post = last('/see');
  assert.equal(post.method, 'POST'); assert.equal(post.body, 'q=a+b%26c');
  assert.equal(post.headers.cookie, 'none=1');
  assert.equal(post.headers.origin, `http://evil.localhost:${w.port}`);
});

test('an embedded site cannot reach the jar it has as a page', async () => {
  await k.go(w.at('widget', '/set'), true); await k.act('keep');
  await k.go(w.at('host', '/embed?u=' + encodeURIComponent(w.at('widget', '/see'))), true);
  await k.until('the frame', () => true);
  for (let i = 0; i < 50 && last('/see').site !== 'widget'; i++) await new Promise(r => setTimeout(r, 50));
  assert.equal(last('/see').site, 'widget'); assert.equal(last('/see').headers.cookie, undefined);
});

test('a download from another site leaves the page standing', async () => {
  const a = w.at('alpha', '/to?u=' + encodeURIComponent(w.at('files', '/file')));
  await k.go(a, true);
  await k.run(() => { globalThis.downloads = 0; const old = globalThis.browser.jars.setup; globalThis.browser.jars.setup = j => { old(j); j.session.on('will-download', e => { e.preventDefault(); globalThis.downloads++; }); }; });
  await k.click('#a');
  await k.until('the download', () => globalThis.downloads === 1);
  await k.until('quiet', () => !globalThis.browser.state().current.loading);
  assert.equal((await k.state()).current.url, a);
  assert.equal(await k.page('document.title'), 'to');
});

test('a kept site survives a restart, a throwaway one does not', async () => {
  await k.go(w.at('kept', '/count'), true); await k.act('keep');
  await k.go(w.at('loose', '/count'), true);
  await k.quit();
  k = await start(k.profile);
  await k.at(w.at('loose', '/count')); // the last tab comes back by itself
  assert.equal(await k.page('document.title'), '1');
  await k.go(w.at('kept', '/count'), true);
  assert.equal(await k.page('document.title'), '2');
  const keptJars = await k.run(() => globalThis.browser.store.all('select jar from sites where jar is not null').map(r => r.jar));
  const openJars = await k.run(() => [...globalThis.browser.leaves.values()].flatMap(l => l.pane?.jar ? [l.pane.jar.name] : []));
  const dir = join(k.profile, 'Partitions');
  assert.deepEqual(readdirSync(dir).filter(n => !keptJars.includes(n) && !openJars.includes(n)), [], 'left-over jars are swept');
  assert.ok(existsSync(dir));
});
