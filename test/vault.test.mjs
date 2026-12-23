import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { start, wait, web } from './harness.mjs';

const form = '<title>in</title><form method=post action=/done><input id=u name=user autocomplete=username><input id=p name=pass type=password><button id=go style="width:90px;height:40px">Sign in</button></form>';
let k, w;
before(async () => { w = await web({ '/login': form, '/done': { headers: { 'set-cookie': 'session=1; max-age=9999' }, html: '<title>done</title>welcome' }, '/oauth': '<title>app</title><button id=go style="width:90px;height:40px" onclick="window.open(`//idp.localhost:${location.port}/ok`,`x`,`width=400,height=300`)">Go</button><script>onmessage = e => document.title = e.data</script>',
  '/ok': '<title>idp</title><script>opener.postMessage("token from idp", "*"); close()</script>', '/me': ({ req }) => `<title>${/session=1/.test(req.headers.cookie ?? '') ? 'in' : 'out'}</title>` }); k = await start(undefined, { env: { KUDZU_GRACE_MS: '500' } }); });
after(async () => { await k?.end(); w?.stop(); });
const signIn = async (site, pass) => {
  await k.go(w.at(site, '/login'), true);
  await k.page(`u.value='robin'; p.value=${JSON.stringify(pass)}`);
  await k.click('#go'); await k.at(w.at(site, '/done'));
};
/** The offer comes once the page has been looked at: a site that asks again has refused. */
const offered = () => k.until('the offer', () => globalThis.kudzu.front.state().current.offer);

test('signing in offers to keep the site; saying yes keeps the login that was just made', async () => {
  await signIn('shop', 's3cret,"x"');
  const { username, update, via, host } = await offered(), c = (await k.state()).current;
  assert.deepEqual({ username, update, via, host }, { username: 'robin', update: false, via: null, host: new URL(w.at('shop')).host }); assert.equal(c.kept, false);
  await k.says('notice', /Keep shop\.localhost\?/);
  await k.act('offer', true);
  assert.equal((await k.state()).current.kept, true);
  await k.go(w.at('shop', '/me'), true);
  assert.equal(await k.page('document.title'), 'in', 'another tab is signed in too');
});
test('saying no saves nothing and the site forgets', async () => {
  await signIn('news', 'pw');
  await offered(); await k.act('offer', false);
  await k.act('close'); await wait(900);
  assert.equal(await k.run(() => globalThis.kudzu.vault.list().filter(l => l.origin.includes('news')).length), 0);
  await k.go(w.at('news', '/me'), true);
  assert.equal(await k.page('document.title'), 'out');
});
test('a saved login is filled in only when asked, and only at its own origin', async () => {
  await k.go(w.at('shop', '/login'), true); await wait(200);
  assert.equal(await k.page('p.value'), '');
  const { logins } = (await k.state()).current;
  assert.equal(logins.length, 1);
  await k.act('fill', logins[0].id); await wait(200);
  assert.equal(await k.page('u.value + "/" + p.value'), 'robin/s3cret,"x"');
  await k.go(w.at('phish', '/login'), true);
  assert.equal((await k.state()).current.logins.length, 0);
  await k.act('fill', logins[0].id); await wait(200);
  assert.equal(await k.page('p.value'), '');
});
test('the same password is not offered again; a new one is offered as an update', async () => {
  await signIn('shop', 's3cret,"x"'); await wait(500);
  assert.equal((await k.state()).current.offer, null);
  await signIn('shop', 'newer');
  const { username, update } = await offered(); assert.deepEqual({ username, update }, { username: 'robin', update: true });
  await k.act('offer', true);
  assert.equal(await k.run(async () => { const v = globalThis.kudzu.vault; return (await v.get(v.list()[0].id)).password; }), 'newer');
});
test('a sign-in pop-up can talk back to the page that opened it', async () => {
  await k.go(w.at('app', '/oauth'), true);
  await k.click('#go');
  await k.until('the token', () => globalThis.kudzu.front.active.title === 'token from idp');
});
test('passwords are not in the database as text', async () => {
  const files = ['kudzu.db', 'kudzu.db-wal'].map(f => readFileSync(join(k.profile, f), 'latin1')).join('');
  assert.ok(files.includes('robin')); assert.ok(!files.includes('newer') && !files.includes('s3cret'));
});
test('Chrome\'s CSV comes in, quotes and all', async () => {
  const csv = 'name,url,username,password,note\r\nx,https://a.example/login,me,"p,""q""\nr",\r\ny,android://zz@app/,me,no,\r\nz,https://b.example/,,only,"a\nnote"\r\n';
  const got = await k.run((_e, t) => globalThis.kudzu.vault.importCsv(t), csv);
  assert.deepEqual(got, ['https://a.example', 'https://b.example']);
  assert.equal(await k.run(async () => (await globalThis.kudzu.vault.match('https://a.example', 'me')).password), 'p,"q"\nr');
});
test('signing in through another site offers to keep the first one', async () => {
  await k.go(w.at('club', '/me'), true);
  assert.equal(await k.run((_e, to) => globalThis.kudzu.sites.signedInVia(globalThis.kudzu.front.active, 'https://accounts.google.com/o/oauth2/x', to), w.at('club', '/me')), 'accounts.google.com');
  assert.equal(await k.run((_e, to) => globalThis.kudzu.sites.signedInVia(globalThis.kudzu.front.active, 'https://news.example/', to), w.at('club', '/me')), null);
});
test('the passwords page shows, copies and deletes', async () => {
  await k.act('inner', 'passwords'); await k.until('the list', () => globalThis.kudzu.front.ui.webContents.executeJavaScript('document.querySelectorAll(".login").length === 3'));
  await k.ui('[...document.querySelectorAll(".login")].find(r => r.innerText.includes("shop")).id = "shop"');
  assert.doesNotMatch(await k.ui('document.getElementById("ground").innerText'), /newer/);
  await k.press('#shop > button:nth-of-type(2)'); await k.until('it', () => globalThis.kudzu.front.ui.webContents.executeJavaScript('document.querySelector("#shop code").textContent === "newer"'));
  await k.press('#shop > button:last-of-type'); await k.press('.edit .danger'); await k.press('.edit .danger'); await k.until('it to go', () => globalThis.kudzu.vault.list().length === 2);
});
