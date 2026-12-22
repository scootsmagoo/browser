import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { start, wait, web } from './harness.mjs';

const load = async f => { const r = await build({ entryPoints: [f], bundle: true, write: false, format: 'esm', platform: 'node' }); return import('data:text/javascript,' + encodeURIComponent(r.outputFiles[0].text)); };
let k, w;
before(async () => {
  const links = p => `<title>${p}</title>` + ['a', 'b', 'c'].map(l => `<a id=${l} href="/${l}" style="display:block;height:40px">${l}</a>`).join('');
  w = await web({ '/': links('root'), '/a': links('a'), '/b': links('b'), '/c': links('c'), '/bounce': '<title>bounce</title><script>location.href = "/c"</script>', '/new': '<title>new</title><a id=a target=_blank href=/b style="display:block;height:40px">b</a>', '/popup': '<title>pop</title><script>window.open("/a")</script>' });
  k = await start();
});
after(async () => { await k?.end(); w?.stop(); });
const tree = async () => { const s = await k.state(), t = s.trails.find(t => t.id === s.current.trail), name = id => t.nodes.find(n => n.id === id)?.url.replace(/.*:\d+/, '') ?? null; return t.nodes.map(n => `${name(n.parent)}>${name(n.id)}`); };

test('going back and choosing another way grows a branch', async () => {
  const at = p => w.at('site', p);
  await k.go(at('/'), true); await k.click('#a'); await k.at(at('/a'));
  await k.act('back'); await k.at(at('/')); await k.click('#b'); await k.at(at('/b'));
  assert.deepEqual(await tree(), ['null>/', '/>/a', '/>/b']);
  await k.act('back'); await k.at(at('/')); await k.click('#a'); await k.at(at('/a'));
  assert.equal((await tree()).length, 3, 'the same way again is the same branch');
  await k.act('back'); await k.at(at('/')); await k.act('forward'); await k.at(at('/b'));
});
test('pages that move on by themselves are not stops', async () => {
  await k.go(w.at('site', '/'), true);
  await k.act('open', w.at('site', '/bounce')); await k.at(w.at('site', '/c'));
  assert.deepEqual(await tree(), ['null>/', '/>/c']);
});
test('single-page apps grow the vine by path, not by query or hash', async () => {
  await k.go(w.at('app', '/'), true);
  await wait(1300); // sooner than that and the app moved on by itself
  await k.page('history.pushState(0,"","/inbox")'); await k.at(w.at('app', '/inbox'));
  await k.page('history.replaceState(0,"","/inbox?page=2#x")'); await k.at(w.at('app', '/inbox?page=2#x'));
  assert.deepEqual(await tree(), ['null>/', '/>/inbox?page=2#x']);
});
test('a new-tab link is an ordinary tab, until you start a trail', async () => {
  await k.go(w.at('site', '/'), true); await k.click('#c'); await k.at(w.at('site', '/c'));
  await k.go(w.at('site', '/new')); await k.click('#a'); await k.at(w.at('site', '/b'));
  let s = await k.state();
  assert.deepEqual(await tree(), ['null>/b']); assert.ok(s.trails.every(t => !t.tracked && t.leaves.length === 1));
  await k.act('close', s.current.leaf); await k.at(w.at('site', '/new'));
  await k.act('track');
  assert.deepEqual(await tree(), ['null>/', '/>/c', '/c>/new'], 'what came before is on it');
  await k.click('#a'); await k.at(w.at('site', '/b'));
  s = await k.state();
  const trail = s.trails.find(t => t.tracked);
  assert.equal(trail.leaves.length, 2); assert.equal(s.current.trail, trail.id);
  await k.act('untrack', trail.id);
  s = await k.state();
  assert.ok(s.trails.every(t => !t.tracked && t.leaves.length === 1));
  assert.deepEqual(await tree(), ['null>/', '/>/c', '/c>/new', '/new>/b'], 'each tab takes the way it came');
  await k.act('back'); await k.at(w.at('site', '/new'));
});
test('on a trail a new-tab link is a second leaf; a pop-up nobody clicked for is not', async () => {
  await k.go(w.at('site', '/new'), true); await k.act('track'); await k.click('#a'); await k.at(w.at('site', '/b'));
  let s = await k.state();
  assert.equal(s.trails.find(t => t.id === s.current.trail).leaves.length, 2);
  assert.deepEqual(await tree(), ['null>/new', '/new>/b']);
  await k.go(w.at('site', '/popup'), true); await wait(400);
  s = await k.state();
  assert.equal(s.trails.find(t => t.id === s.current.trail).leaves.length, 1);
});
test('a closed trail can be found and picked up again; a closed tab is only history', async () => {
  await k.go(w.at('gone', '/a'), true); await k.act('close', (await k.state()).current.leaf);
  assert.deepEqual((await k.act('ask', 'gone.localhost')).map(f => f.kind).filter(f => f === 'trail' || f === 'past'), ['past']);
  await k.go(w.at('lost', '/a'), true); await k.act('track');
  await k.act('closeTrail', (await k.state()).current.trail);
  const hit = (await k.act('ask', 'lost.localhost')).find(f => f.kind === 'trail');
  await k.act('trail', hit.id); await k.at(w.at('lost', '/a'));
});
test('a page that cannot be reached says so and can be tried again', async () => {
  await k.act('open', 'http://localhost:9/', true);
  await k.until('the error', () => globalThis.browser.state().current.error);
  await k.until('the words', () => globalThis.browser.ui.webContents.executeJavaScript('document.getElementById("ground").innerText.includes("did not load")'));
});
test('trails come back after a restart, asleep but for the last one', async () => {
  await k.go(w.at('site', '/c'), true);
  const before = await k.state();
  await k.quit(); k = await start(k.profile);
  await k.at(w.at('site', '/c'));
  const s = await k.state();
  assert.equal(s.trails.length, before.trails.length);
  assert.equal(s.trails.flatMap(t => t.leaves).filter(l => l.awake).length, 1);
});
test('the vine: youngest child keeps the lane, long runs fold', async () => {
  const { layVine } = await load('src/ui/vine.ts');
  const n = (id, parent) => ({ id, parent, url: '', title: '', site: '', at: 0, dwell: 0 });
  const show = rows => rows.map(r => `${r.hidden ? `(${r.hidden.length})` : r.node?.id}@${r.lane}<${r.parentRow}`);
  assert.deepEqual(show(layVine({ id: 1, title: '', nodes: [n(1, null), n(2, 1), n(3, 1), n(4, 2)], leaves: [{ id: 9, node: 4 }] }, false)), ['1@0<null', '2@1<0', '4@1<1', '3@0<0']);
  const long = { id: 1, title: '', nodes: [n(1, null), n(2, 1), n(3, 2), n(4, 3), n(5, 4)], leaves: [{ id: 9, node: 5 }] };
  assert.deepEqual(show(layVine(long, false)), ['1@0<null', '(3)@0<0', '5@0<1']);
  assert.equal(layVine(long, true).length, 5);
});
test('what counts as an address', async () => {
  const { asUrl, siteOf } = await load('src/shared/site.ts');
  for (const [t, u] of [['example.com', 'https://example.com/'], ['localhost:3000/x', 'http://localhost:3000/x'], ['example.com:8080', 'https://example.com:8080/'], ['what is kudzu', null], ['node.js', null], ['javascript:alert(1)', null], ['file:///etc/passwd', null], ['192.168.1.1', 'http://192.168.1.1/']]) assert.equal(asUrl(t), u, t);
  assert.equal(siteOf('https://a.b.co.uk/x'), 'b.co.uk'); assert.notEqual(siteOf('https://a.github.io'), siteOf('https://b.github.io'));
});
