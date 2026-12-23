import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { newProfile, start, wait } from './harness.mjs';

const serve = async list => {
  const asked = [], s = createServer((req, res) => { asked.push(req.headers); res.writeHead(list.length ? 200 : 500, { 'content-type': 'application/json' }); res.end(JSON.stringify(list)); });
  await new Promise(r => s.listen(0, '127.0.0.1', r));
  return { asked, url: `http://127.0.0.1:${s.address().port}/`, stop: () => { s.closeAllConnections(); s.close(); } };
};
const day = n => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);

test('a newer Chromium is told of in the menu, asked for once a day, and not at all when switched off', async () => {
  const list = [{ version: '999.0.0-beta.1', date: day(0), chrome: '999.0.0.0' }, { version: '998.0.0', date: 'yesterday', chrome: '<b>' }, { version: '900.1.0', date: day(3), chrome: '900.0.1.2' }, { version: '900.0.0', date: day(9), chrome: '900.0.1.2' }];
  const v = await start(); const mine = await v.run(() => ({ electron: process.versions.electron, chrome: process.versions.chrome })); await v.end();
  list.push({ version: mine.electron, date: day(36), chrome: mine.chrome });
  const s = await serve(list), profile = newProfile();
  let k = await start(profile, { env: { KUDZU_RELEASES: s.url } });
  await k.until('the news', () => globalThis.kudzu.front.state().news);
  const major = parseInt(mine.chrome), news = `Chromium ${major} is 5 weeks old, a newer one is out`;
  assert.equal((await k.state()).news, news); await k.drawn(`!!document.querySelector('.ib.news')`);
  await k.act('menu'); await k.choose(news + '…');
  await k.says('over', /Electron 900\.1\.0/);
  await k.quit();
  k = await start(profile, { env: { KUDZU_RELEASES: s.url } });
  try {
    await wait(500);
    assert.equal((await k.state()).news, news); assert.equal(s.asked.length, 1); assert.equal(s.asked[0].cookie, undefined);
    await k.act('set', 'updates', false); await wait(100);
    assert.equal((await k.state()).news, null);
    await k.run(() => globalThis.kudzu.updates.look()); assert.equal(s.asked.length, 1);
  } finally { await k.end(); s.stop(); }
});

test('the newest there is, or a list that cannot be read: nothing is said', async () => {
  const s = await serve([]), k = await start(undefined, { env: { KUDZU_RELEASES: s.url } });
  try { await wait(500); assert.ok(s.asked.length); assert.equal((await k.state()).news, null); } finally { await k.end(); s.stop(); }
});
