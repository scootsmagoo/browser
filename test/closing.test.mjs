// What is open, half written or still loading when a window closes or Kudzu quits.
import test, { afterEach, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newProfile, start, wait, web } from './harness.mjs';

let k, w, saved;
before(async () => {
  saved = mkdtempSync(join(tmpdir(), 'kudzu-test-'));
  w = await web({ '/': ({ site }) => `<title>${site}</title><input id=i autofocus>`, '/form': '<title>form</title><textarea id=t></textarea><script>onbeforeunload = e => e.preventDefault()</script>',
    '/count': ({ req }) => { const n = Number(/n=(\d+)/.exec(req.headers.cookie ?? '')?.[1] ?? 0) + 1; return { headers: { 'set-cookie': `n=${n}; max-age=9999` }, html: `<title>${n}</title>` }; },
    '/slow': ({ req }) => { req.socket.write('HTTP/1.1 200 OK\r\ncontent-type: application/octet-stream\r\ncontent-disposition: attachment; filename=big.bin\r\ncontent-length: 9999\r\n\r\nxxxx'); return { headers: {} }; } });
});
afterEach(async () => { await k?.end(); k = null; });
after(() => { w?.stop(); rmSync(saved, { recursive: true, force: true }); });
/** Close as a person does; the program ends by itself when that was the last window. */
const gone = () => new Promise(r => { const p = k.app.process(); if (p.exitCode !== null) r(); else p.once('exit', r); });
const closeWindow = () => k.run(() => { setTimeout(() => globalThis.kudzu.front.base.close(), 10); }).catch(() => {});
const answer = n => k.run(({ dialog }, n) => { globalThis.asked = []; dialog.showMessageBoxSync = (_w, o) => { globalThis.asked.push(o.message); return n; }; }, n);
const again = async () => { await gone(); k = await start(k.profile); };
const paths = async () => (await k.urls()).map(u => u.replace(/^http:\/\/(\w+)\.\D+\d+/, '$1'));

test('closing the window keeps every tab, also those typed in', async () => {
  k = await start(); await k.go(w.at('one')); await k.go(w.at('two'), true); await k.write('i', 'hi'); await k.go(w.at('three'), true);
  await k.until('the typing to be known', () => globalThis.kudzu.front.tabs[1].dirty);
  await closeWindow(); await again();
  assert.deepEqual(await paths(), ['one/', 'two/', 'three/']);
});
test('Stay means stay: the window, its tabs, and no trap for later', async () => {
  k = await start(); await k.go(w.at('one')); await k.write('i', 'hi'); await k.go(w.at('two', '/form'), true); await k.write('t', 'half');
  await k.until('the typing to be known', () => globalThis.kudzu.front.tabs.every(t => t.dirty));
  await answer(1); await closeWindow(); await k.until('the question', () => globalThis.asked.length); await wait(150);
  assert.deepEqual(await k.run(() => globalThis.asked), [`Leave ${new URL(w.at('two')).host}?`]);
  assert.deepEqual(await paths(), ['one/', 'two/form']); assert.equal(await k.page('t.value'), 'half');
  await k.act('show', (await k.state()).tabs[0].id); await k.at(w.at('one'));
  await answer(0); await k.act('close', (await k.state()).tabs[1].id); await k.until('one tab', () => globalThis.kudzu.front.tabs.length === 1); await wait(150);
  assert.deepEqual(await paths(), ['one/'], 'closing that tab later closes that tab');
});
test('Quit asks as well, and what was written is there afterwards', async () => {
  k = await start(); await k.go(w.at('two', '/form')); await k.write('t', 'half'); await k.until('the typing to be known', () => globalThis.kudzu.front.tabs[0].dirty);
  await answer(1); await k.key('q', 'control'); await k.until('the question', () => globalThis.asked.length); await wait(150); assert.equal(await k.page('t.value'), 'half');
  await wait(1100); // the engine hands over what is in a form about once a second
  await answer(0); await k.key('q', 'control').catch(() => {}); await again();
  await k.at(w.at('two', '/form')); assert.equal(await k.page('t.value'), 'half');
});
test('the last ordinary window comes back, though a private one outlived it, and its sites still know you', async () => {
  k = await start(newProfile(), { env: { KUDZU_GRACE_MS: '300' } }); await k.go(w.at('one', '/count')); await k.go(w.at('one', '/count'), true); await k.act('close'); await k.until('one tab', () => globalThis.kudzu.front.tabs.length === 1);
  await k.act('visit', w.at('two'), true); await k.at(w.at('two'));
  await k.run(() => { const k = globalThis.kudzu, w = k.front; k.openWindow({ private: true }); w.close(); }); await wait(600);
  assert.equal(await k.run(() => globalThis.kudzu.windows.size), 1);
  await closeWindow(); await again();
  assert.deepEqual(await paths(), ['one/count', 'two/']);
  await k.act('show', (await k.state()).tabs[0].id); await k.at(w.at('one', '/count')); await k.act('reload'); await k.until('3', () => globalThis.kudzu.front.active.title === '3');
});
test('a second ordinary window that is closed stays closed', async () => {
  k = await start(); await k.go(w.at('one')); await k.run(() => globalThis.kudzu.openWindow({})); await k.go(w.at('two'));
  await closeWindow(); await k.until('one window', () => globalThis.kudzu.windows.size === 1); await k.quit(); k = await start(k.profile);
  assert.deepEqual(await paths(), ['one/']);
});
test('Kudzu can be quit though nothing can be written', async () => {
  k = await start(); await k.go(w.at('one')); await k.run(() => { globalThis.kudzu.store.tx = () => { throw new Error('disk full'); }; });
  await k.key('q', 'control').catch(() => {}); await gone();
});
test('closing the last window during a download asks', async () => {
  k = await start(); await k.act('set', 'downloads', saved); await k.go(w.at('one')); await k.run((_e, u) => { globalThis.kudzu.front.active.wc.downloadURL(u); }, w.at('one', '/slow')); await k.until('it to start', () => globalThis.kudzu.downloads.running());
  await answer(1); await closeWindow(); await k.until('the question', () => globalThis.asked.length); await wait(100);
  assert.match((await k.run(() => globalThis.asked))[0], /still going/); assert.equal(await k.run(() => globalThis.kudzu.windows.size), 1);
});
