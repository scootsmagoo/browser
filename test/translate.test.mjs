import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { detect, languageOf } from '../src/shared/language.ts';
import { start, wait, web } from './harness.mjs';

const ES = 'La vid kudzu crece hasta treinta centímetros al día en verano y cubre los árboles, las casas y los coches que nadie mueve.';
const DE = 'Die Pflanze wächst im Sommer bis zu dreißig Zentimeter am Tag und überwuchert Bäume, Häuser und Autos, die niemand bewegt.';
let k, w;
before(async () => {
  w = await web({
    'diario/': `<!doctype html><html lang=es><title>Diario</title><h1 id=h>La vid que se comió el sur</h1><p id=p>${ES} <b id=b>Nadie</b> sabe <a id=a href="/otra">cómo pararla</a>.</p><p id=no translate=no>No se toca</p><code id=c>let vid = 1</code><input id=i placeholder="Busca aquí"><input type=submit id=s name=op value="Enviar carta"><p>${ES}</p><script>let n = 0; document.getElementById('a').onclick = e => { e.preventDefault(); document.title = 'pulsado ' + ++n; };</script>`,
    'diario/otra': `<!doctype html><html lang=es><title>Otra</title><h1 id=h>Otra página</h1><p>${ES}</p><p>${ES}</p>`,
    'zeitung/': `<!doctype html><title>Zeitung</title><p id=p>${DE}</p><p>${DE}</p>`, 'journal/': '<!doctype html><html lang=en><title>Journal</title><p>The vine grows a foot in a day and climbs over whatever does not move out of its way.</p>',
  });
  k = await start();
});
after(async () => { await k?.end(); w?.stop(); });
/** A translator that shouts: marks are kept, words become capitals. */
const stub = () => k.run(() => { const t = globalThis.kudzu.page.translator; globalThis.asked = []; t.has = () => true; t.run = async (from, to, texts) => { globalThis.asked.push([from, to, texts.length]); return texts.map(({ text, marked }) => marked ? text.replace(/(<[^>]*>)|([^<]+)/g, (_, tag, words) => tag ?? words.toUpperCase()) : text.toUpperCase()); }; });
const current = () => k.run(() => globalThis.kudzu.front.state().current.page);
const done = () => k.until('the translation', () => globalThis.kudzu.front.state().current.page.translated?.step === 'done');
const text = id => k.page(`document.getElementById('${id}').textContent`);

test('languages are told apart by their words, and a page’s own claim is weighed against them', () => {
  assert.equal(detect(ES), 'es'); assert.equal(detect(DE), 'de'); assert.equal(detect('The vine grows a foot in a day and climbs over whatever does not move out of its way in the summer.'), 'en');
  assert.equal(detect('葛はマメ科のつる性の多年草で、秋の七草の一つに数えられる。根を用いて食材の葛粉や漢方薬が作られる。'), 'ja'); assert.equal(detect('Кудзу растёт на тридцать сантиметров в день и покрывает деревья, которые никто не двигает.'), 'ru');
  assert.equal(detect('OK 12:30'), null);
  assert.equal(languageOf('en', DE.repeat(3)), 'de', 'many templates say English whatever they hold');
  assert.equal(languageOf('pt-BR', ''), 'pt');
});
test('a page in another language is offered to be translated, one in the person’s own is not', async () => {
  await k.go(w.at('journal')); await wait(400); assert.equal((await current()).offer, false);
  await k.go(w.at('zeitung')); await k.says('address', /German/);
  await k.go(w.at('diario')); await k.says('address', /Spanish/);
  await k.act('page:translate', 'es', 'en');
  assert.equal((await k.state()).overlay, 'translate', 'nothing is fetched before the person says yes');
  await k.drawn(`/not sent anywhere/.test(document.querySelector('.panel.translate')?.innerText)`); await k.act('overlay', null);
  await k.act('page:never', 'es', true); assert.equal((await current()).offer, false); await k.act('page:never', 'es', false);
});
test('only the words are changed, in place, and the original comes back', async () => {
  await stub();
  const was = await k.page('window.held = [...document.querySelectorAll("*")]; document.body.innerHTML');
  await k.act('page:translate', 'es', 'en'); await done();
  assert.equal(await text('h'), 'LA VID QUE SE COMIÓ EL SUR'); assert.match(await text('p'), /NADIE MUEVE\. NADIE SABE CÓMO PARARLA\.$/);
  assert.equal(await text('no'), 'No se toca'); assert.equal(await text('c'), 'let vid = 1');
  assert.deepEqual(await k.page('[document.getElementById("i").placeholder, document.getElementById("s").value]'), ['BUSCA AQUÍ', 'Enviar carta'], 'what a form sends is left alone');
  assert.equal(await k.page('[...document.querySelectorAll("*")].every((e, i) => e === held[i])'), true, 'the page keeps its own elements');
  await k.page('document.getElementById("a").click()'); assert.equal(await k.page('document.title'), 'pulsado 1');
  await k.page(`document.body.insertAdjacentHTML('beforeend', '<p id=late>Llega más tarde que lo demás</p>')`);
  await k.until('what came later', () => globalThis.kudzu.front.active.wc.executeJavaScript('document.getElementById("late").textContent === "LLEGA MÁS TARDE QUE LO DEMÁS"'));
  await k.page('document.getElementById("late").remove()');
  await k.act('page:original');
  await k.until('the original', () => globalThis.kudzu.front.active.wc.executeJavaScript('document.getElementById("h").textContent === "La vid que se comió el sur"'));
  assert.equal(await k.page('document.body.innerHTML'), was);
});
test('the translator’s words are never read as markup', async () => {
  await k.run(() => { globalThis.kudzu.page.translator.run = async (_f, _t, texts) => texts.map(() => '<img src=x onerror="window.bad=1"><b id="9">x</b><script>window.bad=1</script> &lt;img src=x&gt;'); });
  const before = await k.page('document.querySelectorAll("*").length');
  await k.act('page:translate', 'es', 'en'); await done(); await wait(100);
  assert.deepEqual(await k.page('[window.bad ?? null, document.querySelectorAll("*").length]'), [null, before]);
  await k.act('page:original'); await stub();
});
test('the next page of the site is translated as well, another site is not', async () => {
  await k.act('page:translate', 'es', 'en'); await done();
  await k.go(w.at('diario', '/otra')); await done(); assert.equal(await text('h'), 'OTRA PÁGINA');
  await k.go(w.at('zeitung')); await wait(500); assert.equal((await current()).translated, null); assert.match(await text('p'), /^Die Pflanze/);
  await k.act('page:always', 'de', true); await k.go(w.at('diario')); await k.go(w.at('zeitung')); await done(); assert.match(await text('p'), /^DIE PFLANZE/); await k.act('page:always', 'de', false);
});
test('what is remembered of a page is what it said itself', async () => {
  await k.until('the page to be remembered', () => globalThis.kudzu.store.search('Pflanze').length === 1);
  await k.go(w.at('zeitung') + '?2'); await k.act('page:translate', 'de', 'en'); await done();
  await k.until('it to be read', () => globalThis.kudzu.front.state().current.remembered);
  assert.equal(await k.run(() => { const { db } = globalThis.kudzu.store; return db.prepare("select name from sqlite_master where type='table'").all().some(t => { try { return db.prepare(`select * from "${t.name}"`).all().some(r => JSON.stringify(r).includes('DIE PFLANZE')); } catch { return false; } }); }), false);
});
test('what is fetched is kept only if it is what was asked for, and in a private window not at all', async () => {
  const model = gzipSync(Buffer.from('a model')), vocab = gzipSync(Buffer.from('its words')), sum = b => createHash('sha256').update(b).digest('hex'), seen = [];
  let hash = sum('a model'), md5 = null;
  const s = createServer((req, res) => {
    seen.push(req);
    if (req.url === '/db/models.json') return res.end(JSON.stringify({ models: { 'es-en': [{ architecture: 'base', releaseStatus: 'Release', files: { model: { path: 'models/es-en/model.bin.gz', uncompressedHash: hash }, vocab: { path: 'models/es-en/vocab.spm.gz' }, other: { path: '../../etc/passwd' } } }] } }));
    if (md5 && req.url.includes('vocab')) res.setHeader('x-goog-hash', `md5=${md5}`);
    res.end(req.url.endsWith('model.bin.gz') ? model : req.url.endsWith('vocab.spm.gz') ? vocab : 'alert(1)');
  });
  await new Promise(r => s.listen(0, '127.0.0.1', r));
  const get = (names, keep = true) => k.run(async (_e, [at, names, keep]) => { const t = globalThis.kudzu.page.translator; delete t.has; t.from = { files: at, glue: at }; try { await t.fetch(names, keep, () => {}, new AbortController().signal); return 'ok'; } catch (e) { return e.message; } }, [`http://127.0.0.1:${s.address().port}/`, names, keep]);
  const dir = join(k.profile, 'translate'), there = () => existsSync(dir) ? readdirSync(dir) : [];
  try {
    assert.match(await get(['engine']), /not what was asked for/); assert.deepEqual(there(), [], 'no code but the very build that was looked at');
    hash = sum('another'); assert.match(await get(['es_en']), /not what was asked for/); assert.deepEqual(there(), []);
    hash = sum('a model'); md5 = 'AAAAAAAAAAAAAAAAAAAAAA=='; assert.match(await get(['es_en']), /not what was asked for/); assert.deepEqual(there(), []); md5 = null;
    assert.match(await get(['xx_en']), /no model/);
    assert.equal(await get(['es_en'], false), 'ok'); assert.deepEqual(there(), []); assert.equal(await k.run(() => globalThis.kudzu.page.translator.has('es_en')), true);
    await k.run(() => globalThis.kudzu.page.endSecret()); assert.equal(await k.run(() => globalThis.kudzu.page.translator.has('es_en')), false);
    assert.equal(await get(['es_en']), 'ok'); assert.deepEqual(there(), ['es_en']); assert.deepEqual(readdirSync(join(dir, 'es_en')).sort(), ['model', 'vocab']); assert.deepEqual(readFileSync(join(dir, 'es_en', 'model')), model);
    assert.deepEqual((await k.act('page:models')).map(m => m.name), ['es_en']); await k.act('page:removeModel', '../../x'); await k.act('page:removeModel', 'es_en'); assert.deepEqual(there(), []);
    assert.ok(seen.every(r => !r.headers.cookie && !r.headers.referer));
  } finally { s.closeAllConnections(); s.close(); }
});
