import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { start, wait, web } from './harness.mjs';

const load = async f => { const r = await build({ entryPoints: [f], bundle: true, write: false, format: 'esm', platform: 'node' }); return import('data:text/javascript,' + encodeURIComponent(r.outputFiles[0].text)); };
let k, w;
before(async () => {
  const links = p => `<title>${p}</title>` + ['a', 'b', 'c'].map(l => `<a id=${l} href="/${l}" style="display:block;height:40px">${l}</a>`).join('');
  w = await web({ '/': links('root'), '/a': links('a'), '/b': links('b'), '/c': links('c'), '/bounce': '<title>bounce</title><script>location.href = "/c"</script>', '/new': '<title>new</title><a id=a target=_blank href=/b style="display:block;height:40px">b</a>' });
  k = await start();
});
after(async () => { await k?.end(); w?.stop(); });
const at = p => w.at('site', p);
const trail = async () => { const s = await k.state(); return s.trails.find(t => t.id === s.current.trail); };
const tree = async () => { const t = await trail(), name = id => t.nodes.find(n => n.id === id)?.url.replace(/.*:\d+/, '') ?? null; return t.nodes.map(n => `${name(n.parent)}>${name(n.id)}`); };

test('nothing is drawn until you start a trail; then what came before is on it', async () => {
  await k.go(at('/')); await k.click('#a'); await k.at(at('/a'));
  assert.equal((await k.state()).trails.length, 0); assert.equal(await k.ui('document.querySelectorAll(".trail").length'), 0);
  await k.act('track'); assert.deepEqual(await tree(), ['null>/', '/>/a']);
});
test('going back and choosing another way grows a branch', async () => {
  await k.act('back'); await k.at(at('/')); await k.click('#b'); await k.at(at('/b'));
  assert.deepEqual(await tree(), ['null>/', '/>/a', '/>/b']);
  await k.act('back'); await k.at(at('/')); await k.click('#a'); await k.at(at('/a'));
  assert.equal((await tree()).length, 3, 'the same way again is the same branch');
  await k.act('back'); await k.at(at('/')); await k.act('forward'); await k.at(at('/a'));
  await k.until('the vine', () => globalThis.kudzu.front.ui.webContents.executeJavaScript('document.querySelectorAll(".vine .row").length === 3'));
});
test('a new-tab link is a second leaf; stopping gives each tab back its own history', async () => {
  await k.go(at('/new'), true); await k.act('track'); await k.click('#a'); await k.at(at('/b')); await k.click('#c'); await k.at(at('/c'));
  assert.deepEqual(await tree(), ['null>/new', '/new>/b', '/b>/c']); assert.equal((await trail()).leaves.length, 2);
  const tabs = (await k.state()).tabs.length;
  await k.act('untrack', (await k.state()).current.trail);
  const s = await k.state(); assert.equal(s.current.trail, null); assert.equal(s.tabs.length, tabs);
  await k.act('back'); await k.at(at('/b'));
});
test('pages that move on by themselves are not stops, and apps grow by path', async () => {
  await k.go(at('/'), true); await k.act('track'); await k.go(at('/bounce')).catch(() => {}); await k.at(at('/c'));
  assert.deepEqual(await tree(), ['null>/', '/>/c']);
  await wait(1200); await k.page('history.pushState(0,"","/inbox")'); await k.at(at('/inbox')); await k.page('history.replaceState(0,"","/inbox?page=2#x")'); await k.at(at('/inbox?page=2#x'));
  assert.deepEqual(await tree(), ['null>/', '/>/c', '/c>/inbox?page=2#x']);
});
test('a page on the trail opens again from the vine, in this tab if it is in its history', async () => {
  const t = await trail(), n = (await k.state()).tabs.length;
  await k.act('revive', t.nodes[0].id); await k.at(at('/')); assert.equal((await k.state()).tabs.length, n);
  await k.act('back'); await k.act('show', (await k.state()).tabs[0].id); await k.act('revive', t.nodes[1].id); await k.at(at('/c'));
  assert.equal((await k.state()).tabs.length, n + 1, 'from another tab it is a new one');
});
test('a closed trail can be found and picked up again', async () => {
  await k.go(w.at('lost', '/a'), true); await k.act('track'); await k.act('closeTrail', (await k.state()).current.trail);
  const hit = await k.until('it', async () => (await globalThis.kudzu.act(globalThis.kudzu.front, 'ask', ['lost.localhost', 'search'])).find(f => f.kind === 'trail') ?? (await globalThis.kudzu.act(globalThis.kudzu.front, 'ask', ['a', 'search'])).find(f => f.kind === 'trail'));
  await k.act('trail', hit.id); await k.at(w.at('lost', '/a'));
});
test('trails come back after a restart', async () => {
  const before = (await k.state()).trails; await k.quit(); k = await start(k.profile); await k.at(w.at('lost', '/a'));
  assert.deepEqual((await k.state()).trails.map(t => [t.id, t.nodes.length, t.leaves.length]), before.map(t => [t.id, t.nodes.length, t.leaves.length]));
});
test('a page that cannot be reached says so and can be tried again', async () => {
  await k.act('visit', 'http://localhost:9/', true); await k.until('the error', () => globalThis.kudzu.front.state().current.error);
  await k.until('the words', () => globalThis.kudzu.front.ui.webContents.executeJavaScript('document.getElementById("ground").innerText.includes("did not load")'));
});
test('the vine: youngest child keeps the lane, long runs fold', async () => {
  const { layVine } = await load('src/ui/vine.ts');
  const n = (id, parent) => ({ id, parent, url: '', title: '', site: '', at: 0, dwell: 0 });
  const show = rows => rows.map(r => `${r.hidden ? `(${r.hidden.length})` : r.node?.id}@${r.lane}<${r.parentRow}`);
  assert.deepEqual(show(layVine({ id: 1, title: '', nodes: [n(1, null), n(2, 1), n(3, 1), n(4, 2)], leaves: [{ id: 9, node: 4 }] }, false)), ['1@0<null', '2@1<0', '4@1<1', '3@0<0']);
  const long = { id: 1, title: '', nodes: [n(1, null), n(2, 1), n(3, 2), n(4, 3), n(5, 4)], leaves: [{ id: 9, node: 5 }] };
  assert.deepEqual(show(layVine(long, false)), ['1@0<null', '(3)@0<0', '5@0<1']); assert.equal(layVine(long, true).length, 5);
});
test('what counts as an address', async () => {
  const { asUrl, siteOf } = await load('src/shared/site.ts');
  for (const [t, u] of [['example.com', 'https://example.com/'], ['localhost:3000/x', 'http://localhost:3000/x'], ['example.com:8080', 'https://example.com:8080/'], ['what is kudzu', null], ['node.js', null], ['javascript:alert(1)', null], ['file:///etc/passwd', null], ['192.168.1.1', 'http://192.168.1.1/']]) assert.equal(asUrl(t), u, t);
  assert.equal(siteOf('https://a.b.co.uk/x'), 'b.co.uk'); assert.notEqual(siteOf('https://a.github.io'), siteOf('https://b.github.io'));
});
