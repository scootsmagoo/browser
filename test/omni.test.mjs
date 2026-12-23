// The address bar: what it answers, how it learns, and how it is typed in.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { start, wait, web } from './harness.mjs';
import { answer } from '../src/shared/sums.ts';

let k, w;
before(async () => {
  w = await web({ '/': ({ url }) => `<title>${url.hostname}</title><link rel=search type="application/opensearchdescription+xml" href="/os.xml"><form action="/find"><input type=hidden name=in value="a b"><input id=q name=q type=search></form><form method=post><input id=p name=p></form>`,
    '/find': ({ url }) => `<title>found ${url.searchParams.get('q')}</title>`, '/os.xml': ({ url }) => ({ headers: { 'content-type': 'text/xml' }, html: `<x><Url type="application/json" template="${url.origin}/no?q={searchTerms}"/><Url type="text/html" template="${url.origin}/find?a=1&amp;q={searchTerms}&amp;p={startPage?}"/></x>` }) });
  k = await start();
});
after(async () => { await k?.end(); w?.stop(); });

const visits = rows => k.run((_e, rows) => { const { store } = globalThis.kudzu, day = 864e5; for (const [url, title, n, ago] of rows) { const site = new URL(url).hostname.replace(/^www\./, ''); store.run('insert into visits(url, title, site, at, n) values(?,?,?,?,?)', url, title, site, Date.now() - ago * day, n); store.run('insert into sites(site, visits, first_at, last_at) values(?,?,?,?) on conflict(site) do update set visits = visits + excluded.visits', site, n, Date.now() - ago * day, Date.now() - ago * day); } }, rows);
const ask = (text, mode = 'omni', scope) => k.act('ask', text, mode, scope);
const bar = async text => { await k.act('overlay', null); await k.drawn('!document.querySelector(".finder")'); await k.act('overlay', 'omni'); await k.drawn('document.activeElement === document.querySelector(".omni input")'); if (text) { await k.type(text); await k.drawn(`document.querySelector('.omni input').value.toLowerCase().startsWith(${JSON.stringify(text)})`); await wait(120); } };
const field = () => k.ui('(e => ({ value: e.value, from: e.selectionStart, to: e.selectionEnd }))(document.querySelector(".finder input"))');
const rows = () => k.ui('[...document.querySelectorAll(".hit b")].map(e => e.textContent)');

test('sums and measures', () => {
  for (const [q, a] of [['12*7+3', '87'], ['2^10', '1,024'], ['15% of 80', '12'], ['200 + 10%', '220'], ['(1+2)*3', '9'], ['-2^2', '-4'], ['1,000 / 8', '125'], ['sqrt 81', '9'], ['0.1+0.2', '0.3'], ['5 miles in km', '8.04672 km'], ['100 f to c', '37.78 °C'], ['1 gb in mb', '1,000 MB'], ['3 x 4', '12']]) assert.equal(answer(q), a, q);
  for (const q of ['2026', '404', '24/7', '555-0134', '12-10-2026', 'kudzu', 'c++', '1/0', '5 miles in kg', 'node 22', 'x = 3', '2 +', 'a-1', '((', '192.168.0.1', '3 of us']) assert.equal(answer(q), null, q);
});

test('a few letters mean the site you go to, before any search; an address is finished in the field', async () => {
  await visits([['https://github.com/', 'GitHub', 200, 1], ['https://github.com/kudzu/vine/issues', 'Issues', 40, 1], ['https://www.gutenberg.org/', 'Gutenberg', 3, 2], ['https://news.example/github-is-down', 'GitHub is down', 1, 0], ['https://old.example/', 'Gigantic', 500, 400]]);
  const got = await ask('gi');
  assert.deepEqual([got[0].url, got[0].fill, got[1].kind], ['https://github.com/', 'github.com', 'search']);
  assert.ok(got.findIndex(f => f.url.endsWith('/issues')) < got.findIndex(f => f.url.includes('is-down')), 'the start of an address counts for more than a word in a title');
  assert.equal((await ask('gu'))[0].url, 'https://www.gutenberg.org/');
  assert.equal((await ask('github.com/ku'))[0].url.startsWith('http'), true);
  await bar('gi');
  assert.deepEqual(await field(), { value: 'github.com', from: 2, to: 10 });
  await k.key('Backspace'); await wait(120);
  assert.equal((await field()).value, 'gi', 'what was filled in goes, and does not come back while deleting');
});

test('it learns what a few letters are for, and a search made on purpose stays a search', async () => {
  await k.act('face:picked', 'gi', 'https://www.gutenberg.org/'); await k.act('face:picked', 'gi', 'https://www.gutenberg.org/');
  assert.equal((await ask('gi'))[0].url, 'https://www.gutenberg.org/');
  assert.equal((await ask('gu'))[0].url, 'https://www.gutenberg.org/');
  for (let i = 0; i < 4; i++) await k.act('face:picked', 'gi', '');
  assert.equal((await ask('gi'))[0].kind, 'search');
  await k.act('face:drop', { kind: 'past', url: 'https://www.gutenberg.org/' });
  assert.equal((await ask('gu')).some(f => f.url?.includes('gutenberg')), false);
});

test('Shift+Delete takes a line off the list and out of the history', async () => {
  await visits([['https://zebra.example/one', 'Zebra one', 2, 1], ['https://zebra.example/two', 'Zebra two', 1, 1]]);
  await bar('zebra o');
  const at = (await rows()).findIndex(r => r === 'Zebra one');
  assert.ok(at > 0);
  for (let i = 0; i < at; i++) await k.key('Down');
  await k.drawn('document.querySelector(".hit.at b").textContent === "Zebra one"');
  await k.key('Delete', 'shift');
  await k.until('the visit to go', () => !globalThis.kudzu.store.one("select 1 from visits where url like '%zebra.example/one'"));
  assert.ok(await k.run(() => !!globalThis.kudzu.store.one("select 1 from visits where url like '%zebra.example/two'")));
  await k.drawn('![...document.querySelectorAll(".hit b")].some(b => b.textContent === "Zebra one")');
});

test('a word in front searches another site; Backspace takes it away again; Tab goes into it', async () => {
  await k.act('set', 'keywords', [{ key: 'n', name: 'Notes', url: w.at('notes', '/find?q=%s') }]);
  await bar(); await k.type('n red clay');
  await k.drawn('document.querySelector(".scope")?.textContent === "Notes" && document.querySelector(".finder input").value === "red clay"');
  await k.key('Return');
  await k.at(w.at('notes', '/find?q=red%20clay'));
  await bar(); await k.type('n'); await k.key('Tab');
  await k.drawn('document.querySelector(".scope")?.textContent === "Notes" && !document.querySelector(".scope").hidden');
  await k.key('Backspace');
  await k.drawn('document.querySelector(".scope").hidden && document.querySelector(".finder input").value === "n"');
  await bar(); await k.type('@history zebra');
  await k.drawn('document.querySelector(".scope")?.textContent === "History" && [...document.querySelectorAll(".hit")].length === 1');
  await k.act('overlay', null);
});

test('the search of a page can be added: from its field, or from what it says of itself', async () => {
  await k.go(w.at('shop'), true);
  const menu = id => k.click('#' + id, { button: 'right' }), dialog = () => k.until('a question', () => { const d = globalThis.kudzu.front.dialog; return d && { title: d.title, fields: d.fields }; });
  await k.run(() => { globalThis.kudzu.menus.last = []; }); await menu('q');
  await k.until('the menu', () => globalThis.kudzu.menus.last.some(i => /Search this site/.test(i.label)));
  await k.choose('Search this site from the address bar…');
  let d = await dialog();
  assert.equal(d.fields.find(f => f.name === 'url').value, w.at('shop', '/find?q=%s&in=a%20b'));
  await k.run(() => globalThis.kudzu.front.answerDialog({ key: 'S h', name: 'Shop', url: globalThis.kudzu.front.dialog.fields[2].value }));
  await k.until('the word', () => globalThis.kudzu.store.settings.keywords.some(x => x.key === 'sh' && x.name === 'Shop'));
  await k.run(() => { globalThis.kudzu.menus.last = []; }); await menu('p');
  await k.until('the menu', () => globalThis.kudzu.menus.last.some(i => /Search this site/.test(i.label)));
  await k.choose('Search this site from the address bar…');
  d = await dialog();
  assert.equal(d.fields.find(f => f.name === 'url').value, w.at('shop', '/find?a=1&q=%s&p='), 'a form that posts will not do; the site has a description');
  await k.run(() => globalThis.kudzu.front.answerDialog(null));
});

test('paste and go; copying gives the whole address; Enter with nothing typed stays', async () => {
  await k.go(w.at('copy'));
  await bar();
  assert.deepEqual(await k.ui('(() => { const d = new DataTransfer(), e = new ClipboardEvent("copy", { clipboardData: d, bubbles: true, cancelable: true }); document.querySelector(".finder input").dispatchEvent(e); return d.getData("text/plain"); })()'), w.at('copy'));
  await k.run(({ clipboard }) => clipboard.writeText('  some words\nto find '));
  await k.act('set', 'engine', 'custom'); await k.act('set', 'engineUrl', w.at('engine', '/find?q=%s'));
  await k.run(() => globalThis.kudzu.menus.field(globalThis.kudzu.front));
  await k.until('the menu', () => globalThis.kudzu.menus.last.some(i => i.label === 'Paste and search'));
  await k.choose('Paste and search');
  await k.at(w.at('engine', '/find?q=some%20words%20to%20find'));
  await bar(); await k.run(({ clipboard }, u) => clipboard.writeText(u), w.at('pasted'));
  await k.run(() => { globalThis.kudzu.menus.last = []; return globalThis.kudzu.menus.field(globalThis.kudzu.front); });
  await k.until('the menu', () => globalThis.kudzu.menus.last.some(i => i.label === 'Paste and go'));
  await k.choose('Paste and go');
  await k.at(w.at('pasted'));
});

test('Alt+Enter opens a tab; Enter does not wait for the list to catch up', async () => {
  const before = (await k.state()).tabs.length;
  await bar(); await k.type(w.at('beside').slice(7)); await k.key('Return', 'alt');
  await k.at(w.at('beside'));
  assert.equal((await k.state()).tabs.length, before + 1);
  await bar(); await k.type('blue heron'); await k.key('Return');
  await k.at(w.at('engine', '/find?q=blue%20heron'));
});

test('a press on the address selects it all; a drag selects a part', async () => {
  await k.go(w.at('drag', '/find?q=abcdef'));
  await k.press('#address .where, #address .text, #address');
  await k.drawn('document.querySelector(".omni input")?.selectionEnd > 10');
  const f = await field(); assert.deepEqual([f.from, f.to], [0, f.value.length]);
  await k.key('End'); await k.key('l', 'control');
  await k.drawn('(e => e.selectionStart === 0 && e.selectionEnd === e.value.length)(document.querySelector(".omni input"))');
  await k.act('overlay', null); await k.drawn('!document.querySelector(".finder")');
  const box = await k.ui('(r => ({ x: Math.round(r.x), y: Math.round(r.y + r.height / 2), w: Math.round(r.width) }))((n => { const t = document.createTreeWalker(document.getElementById("address"), NodeFilter.SHOW_TEXT); for (let x; x = t.nextNode();) if (x.data.includes("abcdef")) { const r = document.createRange(); r.setStart(x, x.data.indexOf("abcdef")); r.setEnd(x, x.data.length); return r.getBoundingClientRect(); } })())');
  await k.run(async (_e, { x, y, w }) => {
    const wc = globalThis.kudzu.front.ui.webContents, send = (type, x, buttons) => wc.debugger.sendCommand('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons, clickCount: 1 });
    if (!wc.debugger.isAttached()) wc.debugger.attach();
    await send('mousePressed', x + 1, 1); for (const at of [8, 14]) await send('mouseMoved', x + at, 1); await new Promise(r => setTimeout(r, 300));
    await send('mouseMoved', x + w + 30, 1); await send('mouseReleased', x + w + 30, 0);
  }, box);
  await k.drawn('(e => e && e.value.slice(e.selectionStart, e.selectionEnd) === "abcdef")(document.querySelector(".omni input"))');
  await k.act('overlay', null);
});

test('nothing is learned in a private window, and clearing the history takes along what was typed', async () => {
  await k.run(() => globalThis.kudzu.store.run('delete from typed'));
  await k.act('face:picked', 'ab', 'https://ab.example/');
  assert.equal(await k.run(() => globalThis.kudzu.store.all('select * from typed').length), 1);
  await k.run(() => globalThis.kudzu.openWindow({ private: true })); await k.until('the window', () => globalThis.kudzu.front.private && globalThis.kudzu.front.active);
  await k.act('face:picked', 'cd', 'https://cd.example/');
  assert.equal(await k.run(() => globalThis.kudzu.store.all('select * from typed').length), 1);
  assert.deepEqual(await k.act('suggest', 'words'), []);
  await k.run(() => globalThis.kudzu.front.close()); await k.until('it to close', () => !globalThis.kudzu.front.private);
  await k.run(() => globalThis.kudzu.face.forget('ab.example'));
  assert.equal(await k.run(() => globalThis.kudzu.store.all('select * from typed').length), 0);
});
