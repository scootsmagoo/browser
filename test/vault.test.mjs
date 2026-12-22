import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { start, wait, web } from './harness.mjs';

const form = '<title>in</title><form method=post action=/done><input id=u name=user autocomplete=username><input id=p name=pass type=password><button id=go style="width:90px;height:40px">Sign in</button></form>';
let k, w;
before(async () => { w = await web({ '/login': form, '/done': { headers: { 'set-cookie': 'session=1; max-age=9999' }, html: '<title>done</title>welcome' }, '/oauth': '<title>app</title><button id=go style="width:90px;height:40px" onclick="window.open(`//idp.localhost:${location.port}/ok`,`x`,`width=400,height=300`)">Go</button><script>onmessage = e => document.title = e.data</script>',
  '/ok': '<title>idp</title><script>opener.postMessage("token from idp", "*"); close()</script>', '/me': ({ req }) => `<title>${/session=1/.test(req.headers.cookie ?? '') ? 'in' : 'out'}</title>` }); k = await start(); });
after(async () => { await k?.end(); w?.stop(); });
const signIn = async (site, pass) => {
  await k.go(w.at(site, '/login'), true);
  await k.page(`u.value='murphy'; p.value=${JSON.stringify(pass)}`);
  await k.click('#go'); await k.at(w.at(site, '/done'));
};

test('signing in offers to keep the site; saying yes keeps the login that was just made', async () => {
  await signIn('shop', 's3cret,"x"');
  const c = (await k.state()).current;
  assert.deepEqual(c.offer, { username: 'murphy', update: false }); assert.equal(c.jar, 'throwaway');
  assert.match(await k.ui('document.getElementById("notice").innerText'), /Keep shop\.localhost\?/);
  await k.act('offer', true);
  assert.equal((await k.state()).current.jar, 'kept');
  await k.go(w.at('shop', '/me'), true);
  assert.equal(await k.page('document.title'), 'in', 'another tab is signed in too');
});
test('saying no saves nothing and the site forgets', async () => {
  await signIn('news', 'pw');
  await k.act('offer', false);
  await k.act('close', (await k.state()).current.leaf);
  assert.equal(await k.run(() => globalThis.browser.vault.list().filter(l => l.origin.includes('news')).length), 0);
  await k.go(w.at('news', '/me'), true);
  assert.equal(await k.page('document.title'), 'out');
});
test('a saved login is filled in only when asked, and only at its own origin', async () => {
  await k.go(w.at('shop', '/login'), true); await wait(200);
  assert.equal(await k.page('p.value'), '');
  const { logins } = (await k.state()).current;
  assert.equal(logins.length, 1);
  await k.act('fill', logins[0].id); await wait(200);
  assert.equal(await k.page('u.value + "/" + p.value'), 'murphy/s3cret,"x"');
  await k.go(w.at('phish', '/login'), true);
  assert.equal((await k.state()).current.logins.length, 0);
  await k.act('fill', logins[0].id); await wait(200);
  assert.equal(await k.page('p.value'), '');
});
test('the same password is not offered again; a new one is offered as an update', async () => {
  await signIn('shop', 's3cret,"x"');
  assert.equal((await k.state()).current.offer, null);
  await signIn('shop', 'newer');
  assert.deepEqual((await k.state()).current.offer, { username: 'murphy', update: true });
  await k.act('offer', true);
  assert.equal(await k.run(() => { const v = globalThis.browser.vault; return v.get(v.list()[0].id).password; }), 'newer');
});
test('a sign-in pop-up can talk back to the page that opened it', async () => {
  await k.go(w.at('app', '/oauth'), true);
  await k.click('#go');
  await k.until('the token', () => globalThis.browser.state().current.title === 'token from idp');
});
test('passwords are not in the database as text', async () => {
  const files = ['kudzu.db', 'kudzu.db-wal'].map(f => readFileSync(join(k.profile, f), 'latin1')).join('');
  assert.ok(files.includes('murphy')); assert.ok(!files.includes('newer') && !files.includes('s3cret'));
});
test('Chrome\'s CSV comes in, quotes and all', async () => {
  const csv = 'name,url,username,password,note\r\nx,https://a.example/login,me,"p,""q""\nr",\r\ny,android://zz@app/,me,no,\r\nz,https://b.example/,,only,"a\nnote"\r\n';
  const got = await k.run((_e, t) => globalThis.browser.vault.importCsv(t), csv);
  assert.deepEqual(got, ['https://a.example', 'https://b.example']);
  assert.equal(await k.run(() => globalThis.browser.vault.match('https://a.example', 'me').password), 'p,"q"\nr');
});
