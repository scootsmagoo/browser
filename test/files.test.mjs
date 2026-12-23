// Files on this computer, opened by another program: they are shown, and cannot look around.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import electron from 'electron';
import { newProfile, start, web } from './harness.mjs';

test('a file opens in a tab of its own, uses what lies beside it, and reads nothing', async () => {
  const home = mkdtempSync(join(tmpdir(), 'kudzu-files-')), there = join(home, 'a page'); mkdirSync(there);
  const w = await web({ '/': '<title>web</title>hello', '/open': { headers: { 'access-control-allow-origin': '*' }, html: 'yes' } });
  writeFileSync(join(home, 'secret.txt'), 'secret'); writeFileSync(join(home, 'secret.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>'); writeFileSync(join(there, 'near.txt'), 'near');
  writeFileSync(join(there, 'near.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="7" height="7"/>'); writeFileSync(join(there, 's.js'), 'globalThis.ran = true');
  writeFileSync(join(there, 'index.html'), `<title>mine</title><script src="s.js"></script><img id="near" src="near.svg"><img id="far" src="../secret.svg"><a id="out" href="${w.at('a')}">out</a>`);
  const profile = newProfile(); let k = await start(profile, { args: [join(there, 'index.html')] });
  try {
    await k.until('the file', () => { const t = globalThis.kudzu.front.active; return t.title === 'mine' && !t.loading; });
    assert.equal(await k.page('globalThis.ran'), true);
    const read = url => k.page(`Promise.race([fetch(${JSON.stringify(String(url))}).then(r => r.text(), () => 'no'), new Promise(r => setTimeout(r, 1500, 'late'))])`);
    for (const f of ['near.txt', '../secret.txt']) assert.equal(await read(new URL(f, pathToFileURL(there + '/'))), 'no', f);
    assert.equal(await read(w.at('a', '/open')), 'yes');
    const looks = await k.page(`(async () => {
      const seen = id => document.getElementById(id).naturalWidth, frame = await new Promise(r => { const f = document.createElement('iframe'); f.src = '../secret.txt'; f.onload = f.onerror = () => { try { r(f.contentDocument.body.innerText); } catch { r('no'); } }; setTimeout(r, 1500, 'late'); document.body.append(f); });
      return { near: seen('near'), far: seen('far'), frame, asks: await Notification.requestPermission() }; })()`);
    assert.equal(looks.near, 7); assert.equal(looks.far, 0); assert.ok(!/secret/.test(looks.frame), looks.frame); assert.notEqual(looks.asks, 'granted');
    // A web page cannot get to one.
    await k.click('#out'); await k.at(w.at('a')); assert.equal((await k.state()).tabs.length, 3);
    await k.page(`location.href = ${JSON.stringify(pathToFileURL(join(home, 'secret.txt')).href)}`).catch(() => {});
    await new Promise(r => setTimeout(r, 500)); assert.equal((await k.state()).current.url, w.at('a'));
    // Another program opens one while Kudzu runs: a tab here, not a new window.
    const second = spawn(electron, ['.', '--no-sandbox', '--ozone-platform=headless', `--user-data-dir=${profile}`, pathToFileURL(join(there, 'near.txt')).href], { stdio: 'ignore' });
    await k.until('the second file', () => globalThis.kudzu.windows.size === 1 && globalThis.kudzu.front.active.url.endsWith('near.txt') && !globalThis.kudzu.front.active.loading);
    assert.equal(await k.page('document.body.innerText'), 'near');
    await new Promise(r => second.exitCode === null ? second.once('exit', r) : r());
    await k.quit(); k = await start(profile);
    await k.until('the file again', () => globalThis.kudzu.front.active.url.endsWith('near.txt') && globalThis.kudzu.front.active.wc && !globalThis.kudzu.front.active.loading);
    assert.equal(await k.page('document.body.innerText'), 'near');
  } finally { await k.end(); w.stop(); rmSync(home, { recursive: true, force: true }); }
});
