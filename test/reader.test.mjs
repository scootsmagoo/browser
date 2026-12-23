import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { articleHtml, readerHtml, spoken } from '../src/shared/reader.ts';
import { start, wait, web } from './harness.mjs';

const P = 'The vine was brought over to hold the red clay of the railway cuttings, and it has held them ever since, along with a good many barns, poles and parked cars. ';
const article = (title, inside = '') => `<!doctype html><html lang=en><title>${title}</title><nav><a href=/>Home</a></nav><article><h1>${title}</h1>${`<p>${P.repeat(3)}</p>`.repeat(8)}${inside}</article>`;
let k, w;
before(async () => {
  w = await web({
    'paper/vine': article('On the vine', '<p><a href="#note">See the note</a></p><p>It says more <a id=next href="/goats">about goats</a> and has <a href="javascript:alert(1)" onclick="alert(2)">a trap</a>.</p><p><img src="/pic" onerror="window.ran=1" width=40 height=40><script>window.ran=1</script></p>' + `<p>${P.repeat(3)}</p>`.repeat(12) + '<p id=note>The note itself, which is a long way down the page.</p>'),
    'paper/goats': article('On goats'), 'paper/secret': article('A secret'), 'paper/shop': '<title>Shop</title><button>Buy</button>', 'paper/set': { headers: { 'set-cookie': 'known=1' }, html: 'ok' },
    'paper/pic': { headers: { 'content-type': 'image/svg+xml' }, html: '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40"/></svg>' },
  });
  k = await start();
});
after(async () => { await k?.end(); w?.stop(); });
const reading = on => k.until(on ? 'the reader' : 'the page', (_e, on) => { const c = globalThis.kudzu.front.state().current; return c.page.reading === on && !c.loading; }, on);
/** What the reader's document is, as the engine has it; it runs no script to ask by. */
const inside = () => k.run(async () => { const wc = globalThis.kudzu.front.active.page.reader.view.webContents; if (!wc.debugger.isAttached()) wc.debugger.attach(); const { root } = await wc.debugger.sendCommand('DOM.getDocument'); return (await wc.debugger.sendCommand('DOM.getOuterHTML', { nodeId: root.nodeId })).outerHTML.replace(/<style>.*<.style>/s, ''); });

const click = async selector => {
  const at = await k.run(async (_e, selector) => { const wc = globalThis.kudzu.front.active.page.reader.view.webContents, d = wc.debugger, { root } = await d.sendCommand('DOM.getDocument'), { nodeId } = await d.sendCommand('DOM.querySelector', { nodeId: root.nodeId, selector }); await d.sendCommand('DOM.scrollIntoViewIfNeeded', { nodeId }); const { model: { content: c } } = await d.sendCommand('DOM.getBoxModel', { nodeId }); return { x: Math.round((c[0] + c[2]) / 2), y: Math.round((c[1] + c[5]) / 2) }; }, selector);
  await k.run(async (_e, p) => { const d = globalThis.kudzu.front.active.page.reader.view.webContents.debugger; for (const type of ['mousePressed', 'mouseReleased']) await d.sendCommand('Input.dispatchMouseEvent', { type, ...p, button: 'left', clickCount: 1 }); }, at);
};
test('an article is written again from an allow-list, whatever is claimed for it', () => {
  const html = bits => articleHtml(bits).html;
  assert.equal(html([['p', {}, 'a < b & "c"', ['b', {}, 'bold']]]), '<p>a &#60; b &#38; &#34;c&#34;<b>bold</b></p>');
  assert.equal(html([['script', {}, 'alert(1)'], ['style', {}, 'x{}'], ['iframe', { src: 'https://a.example/' }], ['svg', { onload: 'x' }, ['p', {}, 'kept']]]), 'alert(1)x{}<p>kept</p>', 'an unknown element leaves only its words');
  assert.equal(html([['p', { onclick: 'x', style: 'position:fixed', class: 'c', id: 'ok', 'id="x" onclick': 'y' }, 'x']]), '<p id="ok">x</p>');
  for (const href of ['javascript:alert(1)', ' javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html,x', 'vbscript:x', 'file:///etc/passwd', 'kudzu:settings', 'blob:https://a/b']) assert.equal(html([['a', { href }, 'x']]), '<a>x</a>', href);
  assert.equal(html([['a', { href: 'https://a.example/"><script>' }, 'x']]).includes('<script'), false);
  assert.equal(html([['img', { src: 'data:image/svg+xml;base64,AAAA' }], ['img', { src: 'javascript:1' }], ['img', { src: 'x" onerror="1' }]]), '');
  assert.equal(html([['p><script>alert(1)</script', {}, 'x']]), 'x');
  assert.equal(html([['__proto__', { constructor: 'x' }, 'x'], ['a', { __proto__: { href: 'https://a.example' }, toString: 'x' }, 'y']]), 'x<a>y</a>');
  for (const odd of [null, 5, 'text', {}, [null, 5, [], [5], [[]], ['p'], ['p', null], ['p', {}, null]]]) assert.equal(typeof articleHtml(odd).html, 'string');
  let deep = 'x'; for (let i = 0; i < 5000; i++) deep = ['div', {}, deep];
  assert.ok(html([deep]).length < 2000);
  const long = articleHtml(Array.from({ length: 4000 }, () => ['p', {}, 'x'.repeat(1000)]));
  assert.equal(long.whole, false); assert.ok(long.html.length < 1_400_000);
  const all = readerHtml({ url: 'https://a.example/x', title: '</title><script>1</script>', byline: '<img src=x>', lang: 'en"><script>', rtl: 'yes', body: [] }, '');
  assert.ok(!/<script|<img/.test(all)); assert.match(all, /default-src 'none'; img-src http: https: data:; style-src 'unsafe-inline'; font-src data:/);
});
test('what is read aloud leaves out what is for the eye', () => {
  assert.deepEqual(spoken([['h1', {}, 'On vines'], ['p', {}, 'It grows', ['sup', {}, '[1]'], ' fast. ', ['b', {}, 'Very'], ' fast.'], ['pre', {}, 'npm i'], ['table', {}, ['tr', {}, ['td', {}, '12']]], ['ul', {}, ['li', {}, 'one'], ['li', {}, 'two']], '…']), ['On vines', 'It grows fast. Very fast.', 'one', 'two']);
  const parts = spoken([['p', {}, P.repeat(20)]]);
  assert.ok(parts.length > 5 && parts.every(p => p.length < 500)); assert.equal(parts.join('').trim(), P.repeat(20).trim());
});
test('the reader is offered for an article, and opens over the page', async () => {
  await k.go(w.at('paper', '/shop')); await wait(400);
  assert.equal((await k.state()).current.page.article, false);
  assert.equal(await k.act('page:read'), false);
  await k.go(w.at('paper', '/set')); await k.go(w.at('paper', '/vine'));
  await k.drawn(`!!document.querySelector('#address [aria-label^="Reader view"]')`);
  w.seen.length = 0;
  await k.key('F9'); await reading(true); await wait(300);
  const html = await inside();
  assert.match(html, /<h1[^>]*>On the vine<\/h1>/); assert.match(html, /hold the red clay/); assert.ok(!/<nav|<script|onclick|onerror|javascript:|<iframe/.test(html));
  const pic = w.seen.find(r => r.path === '/pic');
  assert.equal(pic?.headers.cookie, 'known=1', 'pictures load as they do for the page');
  assert.equal((await k.state()).current.url, w.at('paper', '/vine'), 'the address stays the page’s');
  assert.equal(await k.page('document.title'), 'On the vine');
  const locked = await k.run(async () => { const p = globalThis.kudzu.front.active.page.reader.view.webContents.getLastWebPreferences(); return [p.javascript, p.sandbox, p.contextIsolation, p.nodeIntegration, p.preload ?? null]; });
  assert.deepEqual(locked, [false, true, true, false, null]);
});
test('its links go to the live web, and Back comes to the reader again', async () => {
  await click('a[href="#note"]'); await k.until('the note', async () => { const wc = globalThis.kudzu.front.active.page.reader.view.webContents; return (await wc.debugger.sendCommand('Page.getLayoutMetrics')).cssLayoutViewport.pageY > 500; }); assert.equal((await k.state()).current.page.reading, true);
  await k.act('page:picture', 'whole'); const pic = await k.act('page:shot'); assert.ok(pic.height > 2500, 'a picture of it is of all of it'); await k.act('overlay', null);
  await click('a[href$="/goats"]');
  await k.at(w.at('paper', '/goats'));
  assert.equal((await k.state()).current.page.reading, false, 'a link leads to the page as it is');
  await k.act('back'); await k.at(w.at('paper', '/vine')); await reading(true);
  await k.act('back'); await reading(false);
  assert.equal((await k.state()).current.url, w.at('paper', '/vine'), 'Back closes the reader first');
  await k.act('page:read'); await reading(true); await k.act('reload'); await wait(300); await k.at(w.at('paper', '/vine')); await reading(true);
});
test('how it looks is remembered, and its size is what zoom changes', async () => {
  await k.act('page:look', { face: 'sans', paper: 'sepia', width: 'wide' }); await k.key('=', 'control');
  await k.until('the size', () => globalThis.kudzu.store.settings.reader.size === 21);
  assert.deepEqual(await k.run(() => globalThis.kudzu.store.settings.reader), { face: 'sans', size: 21, width: 'wide', paper: 'sepia' });
  await k.act('page:look', { face: 'x; } body{', size: 9999, paper: 'constructor' });
  assert.deepEqual(await k.run(() => globalThis.kudzu.store.settings.reader), { face: 'serif', size: 34, width: 'wide', paper: 'kudzu' });
  await k.act('page:look', { size: 20, width: 'medium' });
  await k.until('its own zoom again', () => globalThis.kudzu.front.state().current.zoom === 100);
});
test('reading aloud says so when the computer has no voice, and stops with the reader', async () => {
  await k.ui(`window.said = []; Object.defineProperty(window, 'speechSynthesis', { value: { getVoices: () => [{ name: 'English+whisper', lang: 'en-US' }], speak: u => said.push(u), cancel() {} } }); window.SpeechSynthesisUtterance = class { constructor(t) { this.text = t; } }; 0`);
  await k.press('#address .aloud'); await k.says('address', /No voice for English/);
  await k.ui(`speechSynthesis.getVoices = () => [{ name: 'German', lang: 'de' }, { name: 'English+whisper', lang: 'en-US' }, { name: 'English', lang: 'en-GB' }]; 0`);
  await k.press('#address .aloud'); await k.drawn('said.length === 1');
  assert.deepEqual(await k.ui('[said[0].text, said[0].voice.name]'), ['On the vine', 'English']);
  await k.ui('said[0].onend()'); await k.drawn('said.length === 2');
  await k.press('#address .aloud'); await k.ui('said[1].onend()'); assert.equal(await k.ui('said.length'), 2, 'stopped');
  await k.press('#address .aloud'); await k.drawn('said.length === 3'); assert.equal(await k.ui('said[2].text === said[1].text'), true, 'and goes on from there');
  await k.act('page:read'); await reading(false); await wait(100); await k.ui('said[2].onend()'); assert.equal(await k.ui('said.length'), 3);
});
test('it comes back with the tab after a restart, and leaves nothing behind in a private window', async () => {
  await k.act('page:read'); await reading(true);
  await k.quit(); k = await start(k.profile);
  await k.until('the page', () => globalThis.kudzu.front.state().current?.url?.endsWith('/vine'));
  await reading(true);
  await k.key('n', 'control', 'shift'); await k.until('a private window', () => globalThis.kudzu.front.private);
  await k.go(w.at('paper', '/secret')); await wait(400); await k.act('page:read'); await reading(true);
  assert.equal(await k.run(() => globalThis.kudzu.front.active.page.reader.view.webContents.session.isPersistent()), false);
  assert.equal(await k.run(() => { const { db } = globalThis.kudzu.store; return db.prepare("select name from sqlite_master where type='table' and sql not like '%VIRTUAL%'").all().filter(t => { try { return db.prepare(`select * from "${t.name}"`).all().some(r => JSON.stringify(r).includes('/secret')); } catch { return false; } }).map(t => t.name).join(); }), '');
});
