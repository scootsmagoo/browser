// When something breaks: the interface, a page, the whole browser, its file, the disk.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { existsSync, openSync, readFileSync, rmSync, statSync, writeFileSync, writeSync, closeSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { newProfile, start, wait, web } from './harness.mjs';

let w;
before(async () => { w = await web({ '/': ({ site }) => `<title>${site}</title><h1>${site}</h1>` }); });
after(() => w.stop());

test('the interface comes back by itself, with everything in it', async () => {
  const k = await start();
  try {
    await k.go(w.at('one')); await k.go(w.at('two'), true);
    await k.run(() => globalThis.kudzu.front.ui.webContents.forcefullyCrashRenderer());
    await k.until('the interface', () => { const wc = globalThis.kudzu.front.ui.webContents; return !wc.isCrashed() && !wc.isLoading(); });
    await k.drawn(`document.querySelectorAll('#tabs .row').length === 2 && document.querySelector('#tabs .here').innerText.includes('two')`);
    await k.go(w.at('three'), true); await k.drawn(`document.querySelectorAll('#tabs .row').length === 3`);
    // A page that goes down says so, and can be had again.
    await k.run(() => globalThis.kudzu.front.active.wc.forcefullyCrashRenderer());
    await k.says('ground', /stopped working/);
    await k.act('reload'); await k.at(w.at('three'));
    assert.equal(await k.page('document.title'), 'three');
  } finally { await k.end(); }
});

test('what the interface is told is only what changed, and comes to the same', async () => {
  const k = await start();
  try {
    await k.go(w.at('a')); for (const s of ['b', 'c', 'd']) await k.go(w.at(s), true);
    await k.run(() => { const wc = globalThis.kudzu.front.ui.webContents, send = wc.send; globalThis.sent = []; wc.send = function (what, x) { if (what === 'state') globalThis.sent.push(x); return send.call(this, what, x); }; });
    const quiet = async () => { await wait(400); return k.run(() => globalThis.sent.splice(0)); };
    await quiet();
    await k.run(() => { globalThis.kudzu.pushAll(); }); assert.deepEqual(await quiet(), []);
    await k.page(`document.title = 'other'`);
    const said = await quiet(); assert.ok(said.length); assert.ok(!said.some(d => d.whole)); assert.deepEqual(said.flatMap(d => d.lists.tabs?.changed.map(t => t.title) ?? []), ['other']);
    const ids = (await k.state()).tabs.map(t => t.id);
    await k.act('close', ids[0]); await k.run((_e, id) => { const win = globalThis.kudzu.front; win.move(win.tabs.find(t => t.id === id), win.tabs[0], null); }, ids[3]);
    await k.drawn(`[...document.querySelectorAll('#tabs .row')].map(r => +r.dataset.tab).join() === ${JSON.stringify([ids[3], ids[1], ids[2]].join())}`);
  } finally { await k.end(); }
});

test('killed without warning: the tabs, their order and their places come back', async () => {
  const profile = newProfile(); let k = await start(profile);
  await k.go(w.at('a')); for (const s of ['b', 'c']) await k.go(w.at(s), true);
  await k.go(w.at('c', '/?2'));
  await wait(1000);
  await k.run(() => { const win = globalThis.kudzu.front; win.move(win.tabs[2], win.tabs[0], null); }); // only places change
  await wait(1000);
  const before = await k.urls(), gone = new Promise(r => k.app.process().once('exit', r));
  k.app.process().kill('SIGKILL'); await gone; await k.app.close().catch(() => {});
  k = await start(profile);
  try {
    assert.deepEqual(await k.urls(), before); assert.equal(before[0], w.at('c', '/?2'));
    await k.until('the way back', () => globalThis.kudzu.front.active.canBack);
  } finally { await k.end(); }
});

/** A profile with some of everything in it, not running. */
async function lived() {
  const profile = newProfile(), k = await start(profile);
  await k.go(w.at('a')); await k.go(w.at('b'), true);
  await k.run(() => { const { store } = globalThis.kudzu, now = Date.now(); store.addBookmark(1, 'Kept', 'https://kept.example/'); store.set('newTab', 'plain');
    store.tx(() => { for (let i = 0; i < 4000; i++) store.run('insert into visits(url, title, site, at) values(?,?,?,?)', `https://x.example/${i}`, `page ${i}`, 'x.example', now - i * 1e6); }); });
  await k.quit();
  return profile;
}
const db = profile => join(profile, 'kudzu.db');
const kept = k => k.run(() => { const { store } = globalThis.kudzu; return { marks: store.bookmarks().filter(b => b.title === 'Kept').length, visits: store.one('select count(*) n from visits').n, newTab: store.settings.newTab, ok: store.one('pragma quick_check').quick_check, dialog: globalThis.kudzu.front.dialog?.title ?? null }; });

test('a damaged file: what can be read goes into a new one, and it is said', async () => {
  const profile = await lived(), d = new DatabaseSync(db(profile)), size = d.prepare('pragma page_size').get().page_size;
  d.exec('pragma wal_checkpoint(truncate)');
  const root = d.prepare("select rootpage from sqlite_master where name='bookmarks_url'").get().rootpage; d.close();
  const f = openSync(db(profile), 'r+'); writeSync(f, Buffer.alloc(size, 0xa5), 0, size, (root - 1) * size); closeSync(f);
  let k = await start(profile);
  try {
    const got = await kept(k);
    assert.deepEqual([got.marks, got.newTab, got.ok], [1, 'plain', 'ok']); assert.ok(got.visits >= 4002, String(got.visits)); assert.match(got.dialog, /was damaged/);
    assert.deepEqual(await k.urls(), [w.at('a'), w.at('b')]);
    assert.ok(!existsSync(db(profile) + '.damaged')); // nothing was missing: nothing to keep
  } finally { await k.end(); }
});

test('damage found while running is mended at the next start', async () => {
  const profile = await lived(), d = new DatabaseSync(db(profile)), size = d.prepare('pragma page_size').get().page_size;
  d.exec('pragma wal_checkpoint(truncate)');
  const page = d.prepare("select pageno from dbstat where name='visits' and pagetype='leaf' order by pageno limit 1 offset 20").get().pageno; d.close();
  const f = openSync(db(profile), 'r+'); writeSync(f, Buffer.alloc(size, 0xa5), 0, size, (page - 1) * size); closeSync(f);
  let k = await start(profile);
  assert.equal((await kept(k).catch(() => ({ dialog: null }))).dialog, null);
  await k.run(() => { try { globalThis.kudzu.store.all('select title from visits not indexed'); } catch { /* as it should */ } });
  await k.until('the notice', () => /is damaged/.test(globalThis.kudzu.front.dialog?.title));
  await k.quit();
  k = await start(profile);
  try {
    const got = await kept(k);
    assert.equal(got.ok, 'ok'); assert.equal(got.marks, 1); assert.ok(got.visits > 3800 && got.visits < 4002, String(got.visits));
    assert.ok(existsSync(db(profile) + '.damaged'));
    await k.run(() => globalThis.kudzu.clear({ hours: 1, history: true })); assert.ok(!existsSync(db(profile) + '.damaged'));
  } finally { await k.end(); }
});

test('a file that is no database at all does not keep Kudzu from starting', async () => {
  const profile = newProfile(); writeFileSync(db(profile), 'x'.repeat(20000));
  const k = await start(profile);
  try { const got = await kept(k); assert.equal(got.ok, 'ok'); assert.match(got.dialog, /was damaged/); assert.equal(readFileSync(db(profile) + '.damaged').length, 20000); await k.act('overlay', null); await k.go(w.at('a')); } finally { await k.end(); }
});

test('a full disk: browsing goes on, it is said once, and what was asked for fails aloud', async () => {
  const k = await start();
  try {
    await k.go(w.at('a')); await wait(1000);
    await k.run(() => { const { db } = globalThis.kudzu.store; db.exec(`pragma max_page_count = ${db.prepare('pragma page_count').get().page_count}`); try { for (let i = 0; i < 500; i++) db.prepare('insert into icons values(?,?,0)').run('fill' + i, 'x'.repeat(3000)); } catch { /* full now */ } try { for (let i = 0; i < 2000; i++) db.prepare('insert into icons values(?,?,0)').run('bit' + i, 'x'); } catch { /* and now */ } });
    for (let i = 0; i < 12; i++) await k.go(w.at('b', `/?${'long'.repeat(200)}${i}`), i % 2 === 0);
    await k.until('the notice', () => /cannot write/.test(globalThis.kudzu.front.dialog?.title));
    await k.act('overlay', null); await k.go(w.at('c'), true);
    assert.equal(await k.page('document.title'), 'c');
    await assert.rejects(k.run(() => { for (let i = 0; i < 50; i++) globalThis.kudzu.store.addBookmark(1, 'x'.repeat(3000), 'https://x.example/' + i); }), /full/);
    await k.run(() => globalThis.kudzu.store.db.exec('pragma max_page_count = 100000'));
    await k.go(w.at('d'), true); await wait(1000);
    assert.ok(await k.run(() => globalThis.kudzu.front.tabs.every(t => globalThis.kudzu.store.one('select 1 from tabs where id=?', t.id))));
  } finally { await k.end(); }
});
