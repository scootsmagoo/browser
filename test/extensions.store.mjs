// Real extensions, fetched from the Chrome Web Store. Needs the network and other people's servers, so `npm test` leaves it out:
//   node --test --test-concurrency=4 test/extensions.store.mjs
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { start, wait } from './extensions.harness.mjs';
import { web } from './harness.mjs';

const ID = { ubol: 'ddkjiahejlhfcafbddmgiahcphecmpfh', bitwarden: 'nngceckbapebfimnlniiiahkandclblb', dark: 'eimadpbcbfnmbkopoojfekhnkhdbieeh', monkey: 'jinjaccalgkegednnccohejagnlnfdag', vimium: 'dbepggeogbaibhgnhhndojpepiihcmeb', sponsor: 'mnjggcdmjocbbbhaepdhchncahnbgone' };
const page = '<!doctype html><title>Page</title><style>body { background: #fff }</style><a href="/two">two</a> <a href="/three">three</a><form><input name=username><input type=password></form>';
const GTM = 'https://www.googletagmanager.com/gtm.js?id=GTM-ABC123', CRITEO = 'https://static.criteo.net/js/ld/publishertag.js';
const SCRIPT = `// ==UserScript==
// @name  Kit script
// @match http://*.localhost/*
// @grant GM_setValue
// @grant GM_getValue
// @grant GM_xmlhttpRequest
// ==/UserScript==
const n = (GM_getValue('n') || 0) + 1; GM_setValue('n', n);
GM_xmlhttpRequest({ url: location.origin.replace('//', '//far.') + '/data', onload: r => { document.title = 'scripted ' + n + ' ' + r.responseText; } });`;
const pages = { '/': page, '/two': '<title>two</title>', '/three': '<title>three</title>', '/data': { headers: { 'content-type': 'text/plain' }, html: 'data' }, '/kit.user.js': { headers: { 'content-type': 'text/javascript' }, html: SCRIPT },
  '/ads': `<!doctype html><title>Ads</title><script>addEventListener('securitypolicyviolation', () => {}); window.got = {}</script>${[GTM, CRITEO].map((u, i) => `<script src="${u}" onload="got[${i}] = 1" onerror="got[${i}] = 0"></script>`).join('')}` };

/** Install it, use it, start again with the same profile, use it once more, take it away. */
const real = (name, use, again) => test(name, { timeout: 120_000 }, async () => {
  const site = await web(pages), id = ID[name]; let t = await start();
  const tools = () => ({ t, id, site,
    popup: async () => { await t.run((_e, id) => globalThis.ext.click(id, globalThis.kit.tabs.find(t => t.active).contents), id); await wait(3000); const p = await t.run(() => { const v = globalThis.kit.popups[0].view; return { ...v.getBounds(), url: v.webContents.getURL() }; }); assert.ok(p.width > 100 && p.height > 60, JSON.stringify(p)); return { ...p, text: await t.inPage(p.url.replace(/[?#].*/, ''), `return document.body.innerText.replace(/\\s+/g, ' ')`) }; },
    options: async () => { await t.run((_e, url) => globalThis.host.openTab({ url }).then(() => {}), (await t.info(id)).optionsUrl); await wait(2500); return t.page('document.title + " " + document.body.innerText'); },
    key: i => t.run((_e, i) => globalThis.ext.shortcut({ type: 'keyDown', control: false, alt: false, shift: false, meta: false, ...i }, globalThis.kit.tabs.find(t => t.active).contents), i),
    set: async on => { await t.run((_e, [id, on]) => globalThis.ext.setEnabled(id, on), [id, on]); await wait(500); } });
  try {
    await t.run((_e, id) => globalThis.ext.installFromStore(id).then(() => {}), id);
    const i = await t.info(id); assert.equal(i.error, null); assert.match(i.icon, /^data:image/); assert.ok((await t.run(() => globalThis.kit.asked[0].detail)).includes('•'));
    await wait(3000); await use(tools());
    await t.run(() => globalThis.ext.flush()); await wait(800); const { profile } = t; await t.end(true); t = await start(profile);
    await wait(2000); await again?.(tools());
    await t.run((_e, id) => globalThis.ext.remove(id), id); assert.deepEqual(await t.run(() => globalThis.ext.list()), []);
  } finally { await t.end(); site.stop(); }
});
describe('from the store', { concurrency: 4 }, () => {
  // By the DevTools protocol: an extension's stand-in counts as loaded for the page.
  const fates = async ({ t, site }, host) => {
    const n = await t.run(() => globalThis.host.openTab({ url: 'about:blank' }).then(async w => { const seen = globalThis.seen = {}; w.debugger.attach(); w.debugger.on('message', (_e, m, p) => { if (m === 'Network.requestWillBeSent') { seen[p.requestId] ??= { url: p.request.url }; if (p.redirectResponse) seen[p.requestId].end = p.request.url; } if (m === 'Network.loadingFailed' && seen[p.requestId]) seen[p.requestId].end ??= p.errorText; }); await w.debugger.sendCommand('Network.enable'); return w.id; }));
    await t.run((_e, [n, url]) => { void globalThis.kit.tabs.find(t => t.contents.id === n).contents.loadURL(url).catch(() => {}); }, [n, site.at(host, '/ads')]); await wait(3500);
    const all = Object.values(await t.run(() => globalThis.seen)); return [GTM, CRITEO].map(u => all.find(r => r.url === u)?.end ?? 'loaded');
  };
  real('ubol', async o => {
    const [gtm, criteo] = await fates(o, 'one'); assert.match(gtm, /^chrome-extension:/); assert.match(criteo, /BLOCKED_BY_CLIENT/);
    await o.t.open(o.site.at('one')); assert.match((await o.popup()).text, /filtering mode/); assert.match(await o.options(), /Filter lists/);
    await o.set(false); assert.equal((await fates(o, 'two'))[1], 'loaded'); await o.set(true);
  }, async o => { const [gtm, criteo] = await fates(o, 'three'); assert.match(gtm, /^chrome-extension:/); assert.match(criteo, /BLOCKED_BY_CLIENT/); });
  const ground = 'getComputedStyle(document.body).backgroundColor', white = 'rgb(255, 255, 255)', D = { alt: true, shift: true, key: 'D', code: 'KeyD' };
  real('dark', async ({ t, site, popup, options, key }) => {
    await t.open(site.at('one')); await t.until('the page to be dark', async () => await t.page(ground) !== white);
    assert.match((await popup()).text, /Brightness/); assert.equal(await key(D), true); await t.until('it to be light again', async () => await t.page(ground) === white); assert.match(await options(), /Site list/);
  }, async ({ t, site, key }) => { await t.open(site.at('one')); await wait(1000); assert.equal(await t.page(ground), white); await key(D); await t.until('dark', async () => await t.page(ground) !== white); });
  let app;
  real('bitwarden', async ({ t, id, site, popup }) => {
    await t.open(site.at('one')); await wait(1500);
    assert.notEqual((await t.worker(id, `const [tab] = await chrome.tabs.query({ active: true, currentWindow: true }); return chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => typeof bitwardenAutofillInit })`))[0].result, 'undefined');
    assert.match((await popup()).text, /Bitwarden/); assert.equal((await t.info(id)).optionsUrl, null); // it has none
    app = (await t.worker(id, 'return chrome.storage.local.get("global_applicationId_appId")')).global_applicationId_appId; assert.ok(app);
  }, async ({ t, id }) => assert.deepEqual((await t.worker(id, 'return chrome.storage.local.get("global_applicationId_appId")')).global_applicationId_appId, app));
  real('monkey', async ({ t, id, site, popup, options }) => {
    await t.run((_e, url) => { void globalThis.host.openTab({ url }).catch(() => {}); }, site.at('one', '/kit.user.js')); await wait(3000);
    await t.inPage(`chrome-extension://${id}/confirm/`, `[...document.querySelectorAll('button')].find(b => /install/i.test(b.textContent)).click()`); await wait(1500);
    await t.open(site.at('one')); await t.until('the script', async () => await t.page('document.title') === 'scripted 1 data');
    assert.equal(await t.run((_e, id) => globalThis.ext.list(globalThis.kit.tabs.find(t => t.active).contents).find(i => i.id === id).badge.text, id), '1'); assert.match((await popup()).text, /Kit script/); assert.match(await options(), /Installed scripts/);
  }, async ({ t, site, set }) => { await t.open(site.at('two')); await t.until('the script again', async () => await t.page('document.title') === 'scripted 2 data'); await set(false); await t.open(site.at('three')); await wait(800); assert.equal(await t.page('document.title'), 'Page'); });
  real('vimium', async ({ t, id, site, popup, options }) => {
    await t.open(site.at('one')); await wait(1000); await t.run(() => { const w = globalThis.kit.tabs.find(t => t.active).contents; w.focus(); w.debugger.attach(); });
    const key = k => t.run(async (_e, k) => { const w = globalThis.kit.tabs.find(t => t.active).contents; for (const type of ['keyDown', 'keyUp']) await w.debugger.sendCommand('Input.dispatchKeyEvent', { type, key: k, code: 'Key' + k.toUpperCase(), windowsVirtualKeyCode: k.toUpperCase().charCodeAt(0), ...(type === 'keyDown' ? { text: k } : {}) }); }, k);
    await key('o'); await wait(1500); await key('h'); await key('i'); assert.equal(await t.inPage(`chrome-extension://${id}/pages/vomnibar_page.html`, 'return document.querySelector("input").value'), 'hi');
    assert.match((await popup()).text, /Vimium keys/); assert.match(await options(), /Vimium Options/);
  });
  real('sponsor', async ({ t, options }) => { assert.ok((await t.run(() => globalThis.kit.tabs.map(t => t.contents.getURL()))).some(u => u.includes('/help/'))); assert.match(await options(), /Behavior/); });

  test('Add to Chrome and Remove from Chrome, on the store\'s own page', { timeout: 60_000 }, async () => {
    const t = await start(), press = async words => { await t.until(words, () => t.page(`{ const b = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === '${words}' && !b.disabled); b?.click(); !!b }`), 15_000); };
    try {
      await t.open(`https://chromewebstore.google.com/detail/vimium/${ID.vimium}`); await press('Add to Chrome');
      await t.until('it to be there', () => t.run(() => globalThis.ext.list()[0]?.name === 'Vimium'), 15_000); assert.match(await t.run(() => globalThis.kit.asked[0].message), /Add Vimium/);
      await press('Remove from Chrome'); await t.until('it to be gone', () => t.run(() => !globalThis.ext.list().length)); await t.until('the button to be back', () => t.page(`[...document.querySelectorAll('button')].some(b => b.textContent.trim() === 'Add to Chrome')`));
    } finally { await t.end(); }
  });
});
