// Starts Kudzu off screen with a profile of its own, and a small web of *.localhost sites for it to visit.
import { _electron } from 'playwright-core';
import electron from 'electron';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

export async function web(routes) {
  const seen = [];
  const server = createServer(async (req, res) => {
    let body = ''; for await (const c of req) body += c;
    const url = new URL(req.url, `http://${req.headers.host}`), site = url.hostname.replace(/\.localhost$/, '');
    seen.push({ site, path: url.pathname, method: req.method, headers: req.headers, body });
    const r = routes[site + url.pathname] ?? routes[url.pathname];
    const out = typeof r === 'function' ? r({ url, req, body, site }) : r;
    if (out == null) { res.writeHead(404, { 'content-type': 'text/html' }); return res.end('<title>404</title>nothing here'); }
    const { status = 200, headers = {}, html = '' } = typeof out === 'string' ? { html: out } : out;
    res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', ...headers }); res.end(html);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  return { port, seen, at: (site, path = '/') => `http://${site}.localhost:${port}${path}`, stop: () => { server.closeAllConnections(); server.close(); } };
}
/** The packaged app instead, made with `npm run package -- --folder --inspectable`. */
const APP = process.env.KUDZU_APP;
export const newProfile = () => mkdtempSync(join(tmpdir(), 'kudzu-test-'));

export async function start(profile = newProfile(), { args = [], env = {} } = {}) {
  const app = await _electron.launch({ colorScheme: null, executablePath: APP ? resolve(APP) : electron, cwd: resolve('.'),
    // No sandbox here only because Ubuntu refuses it to a freshly installed Electron; these pages are all our own.
    args: [...(APP ? [] : ['.']), '--no-sandbox', '--ozone-platform=headless', '--password-store=basic', '--ozone-override-screen-size=1440,900', `--user-data-dir=${profile}`, ...args],
    env: { ...process.env, KUDZU_TEST: '1', KUDZU_READ_MS: '1500', KUDZU_NO_SHIELD: '1', ...env } });
  const log = [];
  app.process().stderr.on('data', d => log.push(String(d)));
  // The inspector runs what it is given at once, even in the middle of Node's own work on its timers, which breaks their queue: the browser then spins for ever. So each call waits for a turn of its own.
  const run = (fn, arg) => app.evaluate((electron, { code, arg }) => new Promise((ok, no) => setImmediate(async () => { try { ok(await (0, eval)(`(${code})`)(electron, arg)); } catch (e) { no(e); } })), { code: String(fn), arg });
  const until = async (what, fn, arg, ms = 5000) => {
    const end = Date.now() + ms;
    for (;;) {
      const got = await run(fn, arg).catch(e => { if (Date.now() > end) throw e; });
      if (got) return got;
      if (Date.now() > end) throw new Error(`waited for ${what}; now at ${JSON.stringify(await state().then(s => ({ tabs: s.tabs.map(t => t.url || t.inner), url: s.current?.url, error: s.current?.error, loading: s.current?.loading, overlay: s.overlay })).catch(e => e.message))}\n${log.join('').slice(-600)}`);
      await new Promise(r => setTimeout(r, 40));
    }
  };
  // Everything here is about the window in front, as for a person.
  const state = () => run(() => globalThis.kudzu.front.state());
  const act = (name, ...a) => run((_e, [n, x]) => globalThis.kudzu.act(globalThis.kudzu.front, n, x), [name, a]);
  const at = url => until(`arrival at ${url}`, (_e, u) => { const s = globalThis.kudzu.front.state(), c = s.current; return c?.url === u && !c.loading && s; }, url);
  /** Go there in this tab, or in a new one. */
  const go = async (url, elsewhere = false) => { await act('visit', url, elsewhere); return at(url); };
  /** Run in the current page, as the page. */
  const page = code => run((_e, c) => globalThis.kudzu.front.active.wc.executeJavaScript(c, true), code);
  /** Run in Kudzu's own interface. */
  const ui = code => run((_e, c) => globalThis.kudzu.front.ui.webContents.executeJavaScript(c, true), code);
  /** The mouse, as Chromium's own input: button is left, middle, right, back or forward. */
  const mouse = (where, p, o = {}) => run(async (_e, { where, p, button, ctrl, shift }) => {
    const win = globalThis.kudzu.front, wc = where === 'ui' ? win.ui.webContents : win.active.wc;
    if (!wc.debugger.isAttached()) wc.debugger.attach();
    const modifiers = (ctrl ? 2 : 0) | (shift ? 8 : 0), bit = { left: 1, right: 2, middle: 4, back: 8, forward: 16 }[button];
    await wc.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', ...p, modifiers });
    await wc.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', ...p, button, buttons: bit, clickCount: 1, modifiers }).catch(() => {});
    // The page may be gone by now: Back is acted on as the button comes up.
    await wc.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', ...p, button, buttons: 0, clickCount: 1, modifiers }).catch(() => {});
  }, { where, p, button: 'left', ...o });
  const spot = (where, sel) => (where === 'ui' ? ui : page)(`new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return r(null); const b = e.getBoundingClientRect(); r({ x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) }); })))`);
  const click = async (sel, o) => { const p = await spot('page', sel); if (!p) throw new Error(`no ${sel} on the page`); await mouse('page', p, o); };
  const press = async (sel, o) => {
    for (let i = 0; ; i++) { const p = await spot('ui', sel); if (p && !await ui(`document.querySelector(${JSON.stringify(sel)})?.disabled`)) return mouse('ui', p, o); if (i > 40) throw new Error(`no ${sel} in the interface`); await wait(50); }
  };
  /** A key, given to whatever has the keyboard. */
  const key = (code, ...modifiers) => run((_e, { code, modifiers }) => {
    const win = globalThis.kudzu.front, wc = win.overlay || win.finding || !win.active?.wc || win.active.inner ? win.ui.webContents : win.active.wc;
    for (const type of ['keyDown', ...(code === 'Return' || (code.length === 1 && !modifiers.includes('control')) ? ['char'] : []), 'keyUp']) wc.sendInputEvent({ type, keyCode: type === 'char' && code === 'Return' ? '\r' : code, modifiers });
  }, { code, modifiers });
  /** Wait until something is true of the interface as it is drawn. */
  const drawn = code => until(code, (_e, c) => globalThis.kudzu.front.ui.webContents.executeJavaScript(c, true), code);
  const says = (id, words) => drawn(`${words}.test(document.getElementById(${JSON.stringify(id)}).innerText)`);
  const type = async text => { for (const c of text) await key(c); };
  /** Type into a field of the page, once it has been drawn: Chromium drops keys that come before a page's first picture. */
  const write = async (id, text) => { await page(`new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => { document.getElementById(${JSON.stringify(id)}).focus(); r(0); })))`); await type(text); };
  const urls = async () => (await state()).tabs.map(t => t.url || t.inner);
  /** Choose from the menu that was opened last. */
  const choose = label => run((_e, label) => { const find = items => { for (const i of items) { if (i.label === label) return i; const s = i.submenu && find(i.submenu); if (s) return s; } }; const m = globalThis.kudzu.menus.last, i = find(m); if (!i) throw new Error(`no "${label}" in ${m.map(i => i.label)}`); i.click(); }, label);
  await until('the first tab', () => !!globalThis.kudzu?.front?.active && !globalThis.kudzu.front.ui.webContents.isLoading());
  return { app, profile, run, until, state, act, at, go, page, ui, mouse, click, press, key, type, write, urls, choose, drawn, says, log, quit: async () => { await app.close(); }, end: async () => { await app.close().catch(() => {}); rmSync(profile, { recursive: true, force: true }); } };
}
export const wait = ms => new Promise(r => setTimeout(r, ms));
