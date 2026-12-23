// The passwords page: by hand, files in and out, the check-up, the passphrase, and logins from before there was any of it.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { start, wait, web } from './harness.mjs';

const sum = s => createHash('sha1').update(s).digest('hex').toUpperCase(), LEAKED = 'summer2019';
let k, w;
before(async () => {
  w = await web({ '/login': '<!doctype html><title>in</title><style>input{display:block;width:240px;height:30px;margin:6px}</style><form><input id=u name=user><input id=p type=password></form>' });
  const leaks = await web({ ...Object.fromEntries(['tR_9x.kkQm2-ww!e', 'Zq8#fLw0.vNb3-Ty'].map(p => ['/range/' + sum(p).slice(0, 5), `${'0'.repeat(35)}:0`])), ['/range/' + sum(LEAKED).slice(0, 5)]: `${'0'.repeat(35)}:0\r\n${sum(LEAKED).slice(5)}:4210\r\n` }); w.leaks = leaks;
  k = await start();
  // Back to the table as it was, with a login the old way.
  const secret = Buffer.from(await k.run(({ safeStorage }) => safeStorage.encryptString('from-before').toString('base64')), 'base64'); await k.quit();
  const db = new DatabaseSync(join(k.profile, 'kudzu.db')); db.exec("drop table logins; drop table never; drop table passkeys; drop table cards; drop table addresses; create table logins(id integer primary key, origin text not null, username text not null, secret blob not null, created_at int not null, used_at int, unique(origin, username))");
  db.prepare("insert into logins values(7, 'https://old.example', 'elder', ?, 1000, 2000)").run(secret); db.close();
  k = await start(k.profile, { env: { KUDZU_LEAKS: `http://127.0.0.1:${leaks.port}/range/` } });
});
after(async () => { await k?.end(); w?.stop(); w?.leaks.stop(); });

const vault = (fn, arg) => k.run(fn, arg), names = () => k.run(() => globalThis.kudzu.vault.list().map(l => `${l.origin} ${l.username}`));
const of = (origin, name) => k.run((_e, [o, n]) => globalThis.kudzu.vault.match(o, n), [origin, name]);
const press = label => k.until(`"${label}"`, (_e, l) => globalThis.kudzu.front.ui.webContents.executeJavaScript(`(b => b && !b.disabled ? (b.click(), true) : false)([...document.querySelectorAll('#pages button, #page button, .page button, .sheet button')].find(b => b.textContent.trim() === ${JSON.stringify(l)}))`, true), label);
const fill = v => k.ui(`for (const [n, v] of Object.entries(${JSON.stringify(v)})) document.querySelector('.edit [name=' + n + ']').value = v; 0`);
const open = async () => { await k.act('new'); await k.drawn('!document.querySelector(".kinds")'); await k.act('inner', 'passwords'); await k.drawn('!!document.querySelector(".kinds button")'); };
const shown = re => k.drawn(`${re}.test(document.querySelector('.page').innerText)`);
const dialog = async v => { await wait(20); const d = await k.until('a dialog', () => { const d = globalThis.kudzu.front.dialog; return d && { id: d.id, title: d.title, text: d.text }; }); await k.act('dialog', v); await k.until('it gone', (_e, id) => globalThis.kudzu.front.dialog?.id !== id, d.id); return d; };
const file = (name, text) => { const f = join(k.profile, name); writeFileSync(f, text); return f; };
const bring = async (name, text) => { await k.run(({ dialog }, f) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] }); }, file(name, text)); return k.act('vault:import'); };

test('logins from before still open, and know when they were made', async () => {
  assert.equal((await of('https://old.example', 'elder')).password, 'from-before'); assert.deepEqual(await vault(() => globalThis.kudzu.vault.list().map(l => [l.id, l.used, l.changed])), [[7, 2000, 1000]]);
});
test('added by hand, with a note; found again; edited; the name copied', async () => {
  await open(); await press('Add…'); await fill({ url: 'jelly.example/login', username: 'robin', password: 'plain-first', note: 'the red book' }); await press('Save');
  await k.until('it', () => globalThis.kudzu.vault.list().length === 2); assert.equal((await of('https://jelly.example', 'robin')).note, 'the red book'); await shown("/jelly\\.example[^]*with a note/");
  await k.ui('(i => { i.value = "jelly"; i.dispatchEvent(new Event("input", { bubbles: true })); })(document.querySelector(".page input[type=search], .page header input"))'); await k.drawn('document.querySelectorAll(".login").length === 1');
  await press('Copy name'); await k.until('it copied', async ({ clipboard }) => await clipboard.readText() === 'robin');
  await press('Edit'); await k.drawn('document.querySelector(".edit [name=password]")?.value === "plain-first"'); await fill({ username: 'wren' }); await press('Make one'); await k.drawn('document.querySelector(".edit [name=password]").value.length === 20'); await press('Save');
  await k.until('the change', () => globalThis.kudzu.vault.list().some(l => l.username === 'wren')); assert.equal((await of('https://jelly.example', 'wren')).password.length, 20); assert.equal(await of('https://jelly.example', 'robin'), undefined);
  await assert.rejects(k.act('vault:save', { url: "javascript:alert(1)", username: 'a', password: 'b' }), /not the address of a site/); await assert.rejects(k.act('vault:save', { url: 'jelly.example', username: 'wren', password: 'b' }), /already/);
});
test('files from Firefox, Bitwarden, 1Password and LastPass', async () => {
  await bring('firefox.csv', '"url","username","password","httpRealm","formActionOrigin","guid","timeCreated","timeLastUsed","timePasswordChanged"\r\n"https://ff.example","fox","ff-pass",,"","{1}","1500000000000","1600000000000","1550000000000"\r\n"chrome://FirefoxAccounts","x","y",,,,,,\r\n');
  assert.deepEqual(await vault(() => { const l = globalThis.kudzu.vault.list().find(l => l.origin === 'https://ff.example'); return [l.used, l.changed]; }), [1600000000000, 1550000000000]);
  const says = await bring('bitwarden.csv', 'folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp\n,,login,Two,"a, b\nc",,0,"https://one.bw.example/x,https://two.bw.example",bit,"p,""w",\n,,note,Secret,words,,0,,,,\n');
  assert.match(says, /^2 logins are new\. 1 row has no site address/); assert.deepEqual([(await of('https://two.bw.example', 'bit')).password, (await of('https://one.bw.example', 'bit')).note], ['p,"w', 'a, b\nc']);
  await bring('1password.csv', 'Title,Url,Username,Password,OTPAuth,Favorite,Archived,Tags,Notes\nOp,op.example,one,op-pass,,false,false,,hm\n'); assert.equal((await of('https://op.example', 'one')).note, 'hm');
  await bring('lastpass.csv', 'url,username,password,totp,extra,name,grouping,fav\nhttp://sn,,,,only a note,Note,,0\nhttps://lp.example/,last,lp-pass,,,Lp,,0\n'); assert.equal((await of('https://lp.example', 'last')).password, 'lp-pass');
  await assert.rejects(bring('wrong.csv', 'a,b\n1,2\n'), /no url, username and password/);
});
test('one that is here with another password is asked about', async () => {
  const text = 'name,url,username,password\nx,https://lp.example/,last,newer\n'; let done = bring('again.csv', text); const d = await dialog(null); assert.match(d.title, /^1 login is here already/); assert.match(d.text, /lp\.example \(last\)/);
  assert.match(await done, /left as they were/); assert.equal((await of('https://lp.example', 'last')).password, 'lp-pass');
  done = bring('again.csv', text); await dialog({}); await done; assert.equal((await of('https://lp.example', 'last')).password, 'newer');
});
test('out to a file: warned first, readable by nobody else, and it comes back whole', async () => {
  const f = file('out.csv', 'was here'); await k.run(({ dialog }, f) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: f }); }, f);
  let done = k.act('vault:export'); assert.match((await dialog(null)).text, /plain text/); assert.equal(await done, null); assert.equal(readFileSync(f, 'utf8'), 'was here');
  done = k.act('vault:export'); await dialog({}); await done; assert.equal(statSync(f).mode & 0o777, 0o600);
  const before = await names(), all = () => vault(async () => JSON.stringify((await globalThis.kudzu.vault.all()).map(l => [l.origin, l.username, l.password, l.note]).sort())), was = await all();
  await vault(() => { for (const l of globalThis.kudzu.vault.list()) globalThis.kudzu.vault.remove(l.id); }); await bring('back.csv', readFileSync(f, 'utf8')); assert.deepEqual([await names(), await all()], [before, was]);
});
test('the check-up finds the weak, the reused and the old; asking about leaks sends five characters', async () => {
  await vault(async () => { const { vault, store } = globalThis.kudzu; for (const l of vault.list()) vault.remove(l.id); await vault.save('https://a.example', 'x', 'summer2019'); await vault.save('https://b.example', 'x', 'tR_9x.kkQm2-ww!e'); await vault.save('https://c.example', 'x', 'tR_9x.kkQm2-ww!e'); await vault.save('https://d.example', 'x', 'Zq8#fLw0.vNb3-Ty'); store.run("update logins set changed_at = 1000 where origin = 'https://d.example'"); });
  const by = Object.fromEntries((await k.act('vault:check')).map((v, i) => ['abcd'[i], v])); assert.deepEqual([by.a.weak, by.b.weak, by.d.weak], [true, false, false]); assert.deepEqual([by.b.reused, by.a.reused], [['c.example'], []]); assert.deepEqual([by.d.old, by.a.old], [true, false]);
  await open(); await press('Check-up'); await shown('/Easy to guess \\(1\\)[^]*Old \\(1\\)/'); assert.equal(w.leaks.seen.length, 0, 'nothing is sent before it is pressed');
  await press('Ask Have I Been Pwned'); await shown('/Seen 4.210 times/');
  assert.ok(w.leaks.seen.every(r => /^\/range\/[0-9A-F]{5}$/.test(r.path) && !r.headers.cookie && !r.body), JSON.stringify(w.leaks.seen.map(r => r.path)));
});
test('passphrase: nothing opens without it, not even from the file', async () => {
  await vault((_e, at) => globalThis.kudzu.vault.save(at, 'robin', 'field-pass', 'a note'), new URL(w.at('lock')).origin);
  let done = k.act('vault:passphrase'); await dialog({ word: 'short', again: 'short' }); assert.match((await dialog({ word: 'three wild geese', again: 'three wild goose' })).text, /Eight/); assert.match((await dialog({ word: 'three wild geese', again: 'three wild geese' })).text, /not the same/); await done;
  assert.equal(await vault(() => globalThis.kudzu.vault.shut), false); await k.act('vault:lock'); assert.equal(await vault(() => globalThis.kudzu.vault.shut), true);
  // The keyring alone gives nothing but wrapped text; neither does what is left in the files.
  assert.ok((await k.run(({ safeStorage }) => globalThis.kudzu.store.all('select secret, note from logins').flatMap(r => [r.secret, r.note]).filter(Boolean).map(s => safeStorage.decryptString(Buffer.from(s))))).every(s => s.startsWith('\x01') && !/field-pass|a note|summer/.test(s)));
  const id = await vault(() => globalThis.kudzu.vault.list().find(l => l.username === 'robin').id);
  done = assert.rejects(k.act('vault:reveal', id), /stay locked/); assert.equal((await dialog({ word: 'wrong words' })).title, 'Unlock your passwords'); assert.match((await dialog(null)).text, /not it/); await done;
  done = k.act('vault:reveal', id); await dialog({ word: 'three wild geese' }); assert.equal(await done, 'field-pass');
});
test('filling in asks for it, and it is there after a restart', async () => {
  await k.quit(); k = await start(k.profile); assert.equal(await vault(() => globalThis.kudzu.vault.shut), true);
  await k.go(w.at('lock', '/login'), true); await k.click('#p'); await k.until('the list', () => globalThis.kudzu.front.root.children.at(-1).webContents?.getURL().endsWith('list.html')); await wait(600); await k.key('Down'); await k.key('Return');
  await dialog({ word: 'three wild geese' }); for (let i = 0; i < 40 && !await k.page('p.value'); i++) await wait(40); assert.equal(await k.page('u.value + "/" + p.value'), 'robin/field-pass');
});
test('changed, and taken away again: everything still opens', async () => {
  let done = k.act('vault:passphrase'); await dialog({ word: 'four tame ducks', again: 'four tame ducks' }); await done; await k.act('vault:lock');
  assert.deepEqual(await vault(async () => [await globalThis.kudzu.vault.unlock('three wild geese'), await globalThis.kudzu.vault.unlock('four tame ducks')]), [false, true]);
  done = k.act('vault:passphrase', false); await dialog({}); await done; assert.deepEqual(await vault(() => [globalThis.kudzu.vault.hasPassphrase, globalThis.kudzu.vault.shut]), [false, false]);
  const l = await of(new URL(w.at('lock')).origin, 'robin'); assert.deepEqual([l.password, l.note], ['field-pass', 'a note']);
});
test('it locks itself after a while', async () => {
  const done = k.act('vault:passphrase'); await dialog({ word: 'four tame ducks', again: 'four tame ducks' }); await done;
  await vault(() => { globalThis.kudzu.store.settings.vaultMinutes = 0.01; globalThis.kudzu.vault.touch(); }); await k.until('it shut', () => globalThis.kudzu.vault.shut);
});
