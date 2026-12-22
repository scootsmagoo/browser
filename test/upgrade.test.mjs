import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { start, web } from './harness.mjs';

// A profile from the first version: a session for every site, and tabs that were trees of pages.
const jar = 'jar-0123456789abcdef';
let k, w;
before(async () => {
  w = await web({ '/': ({ req }) => `<title>${req.headers.cookie ?? 'nobody'}</title>` });
  k = await start();
  await k.run(async ({ session }, { jar, url }) => { const s = session.fromPartition('persist:' + jar); await s.cookies.set({ url, name: 'me', value: 'known', expirationDate: Date.now() / 1000 + 9999 }); await s.cookies.set({ url: url.replace('kept', 'tracker'), name: 'id', value: 'followed', expirationDate: Date.now() / 1000 + 9999 }); await s.cookies.flushStore(); }, { jar, url: w.at('kept') });
  await k.quit();
  for (const f of ['kudzu.db', 'kudzu.db-wal', 'kudzu.db-shm']) rmSync(join(k.profile, f), { force: true });
  const db = new DatabaseSync(join(k.profile, 'kudzu.db')); db.exec(readFileSync('test/v1.sql', 'utf8'));
  db.exec(`insert into sites values('kept.localhost', 3, 5, 1, 2, '${jar}', null, 1), ('loose.localhost', 1, 5, 1, 2, null, 0, 0);
    insert into trails values(1, 'Tab', 1, null, 0), (2, 'Digging', 1, null, 1), (3, 'Old tab', 1, 2, 0), (4, 'Old trail', 1, 2, 1);
    insert into nodes values(1, 1, null, '${w.at('loose')}', 'Loose', 'loose.localhost', 10, 0), (2, 1, 1, '${w.at('kept')}', 'Kept', 'kept.localhost', 20, 0), (3, 2, null, '${w.at('dig')}', 'Dig', 'dig.localhost', 30, 0), (4, 2, 3, '${w.at('dig', '/x')}', 'Deeper', 'dig.localhost', 40, 0),
      (5, 3, null, '${w.at('gone')}', 'Gone', 'gone.localhost', 5, 0), (6, 4, null, '${w.at('gone', '/t')}', 'Trail', 'gone.localhost', 6, 0);
    insert into leaves values(1, 1, 2, 99), (2, 2, 4, 50), (3, 2, 3, 40);
    insert into pages values(1, '${w.at('loose')}', 'loose.localhost', 'Loose', 1, 1, 'h', 'some words about herons'); insert into logins values(1, 'https://a.example', 'me', x'00', 1, null);`);
  db.close();
  // Cut off right after the database was brought up to date, before the cookies were: nothing may be lost by it.
  execFileSync(process.execPath, ['--input-type=module', '-e', `import { build } from 'esbuild'; await build({ entryPoints: ['src/main/store.ts'], bundle: true, platform: 'node', format: 'esm', outfile: process.argv[1], external: ['node:*'] }); const { Store } = await import(process.argv[1]); new Store(process.argv[2]).db.close();`, join(k.profile, 'store.mjs'), join(k.profile, 'kudzu.db')]);
  k = await start(k.profile);
});
after(async () => { await k?.end(); w?.stop(); });

test('tabs, trails, history, pages, logins and choices all come over', async () => {
  const s = await k.state(), path = u => u.replace(/^http:\/\/(\w+).*?(\/\w*)$/, '$1$2');
  assert.deepEqual(s.tabs.map(t => [path(t.url), t.trail]), [['kept/', null], ['dig/x', 2], ['dig/', 2]]);
  assert.deepEqual(s.trails.map(t => [t.title, t.nodes.length, t.leaves.length]), [['Digging', 2, 2]]);
  assert.equal((await k.act('history', '')).length >= 6, true);
  const q = (sql) => k.run((_e, sql) => globalThis.kudzu.store.all(sql), sql);
  assert.deepEqual(await q('select site, kept, remember, shield from sites where kept or not shield order by site'), [{ site: 'kept.localhost', kept: 1, remember: null, shield: 1 }, { site: 'loose.localhost', kept: 0, remember: 0, shield: 0 }]);
  assert.deepEqual((await q('select title from trails order by id')).map(t => t.title), ['Digging', 'Old trail']);
  assert.equal((await k.run(() => globalThis.kudzu.store.search('heron'))).length, 1);
  const copy = new DatabaseSync(join(k.profile, 'kudzu.db.before-upgrade'), { readOnly: true }); assert.equal(copy.prepare('select count(*) n from leaves').get().n, 3); copy.close(); assert.equal((await q('select * from logins')).length, 1);
});
test('a kept site still knows you, and Back works', async () => {
  await k.act('show', (await k.state()).tabs[0].id); await k.at(w.at('kept')); assert.equal(await k.page('document.title'), 'me=known');
  await k.act('back'); await k.at(w.at('loose'));
});
test('what others stored in its session does not come along', async () => { assert.deepEqual(await k.run(() => globalThis.kudzu.sites.main.cookies.get({ name: 'id' })), []); });
test('the old sessions are cleared away at the start after', async () => {
  const dir = join(k.profile, 'Partitions', jar);
  assert.ok(existsSync(dir)); await k.quit(); k = await start(k.profile); assert.ok(!existsSync(dir));
  await k.go(w.at('kept')); assert.equal(await k.page('document.title'), 'me=known');
});
