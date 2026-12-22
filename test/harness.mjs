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
export const newProfile = () => mkdtempSync(join(tmpdir(), 'kudzu-test-'));

export async function start(profile = newProfile(), { args = [], env = {} } = {}) {
  const app = await _electron.launch({ colorScheme: null, executablePath: electron, cwd: resolve('.'),
    // No sandbox here only because Ubuntu refuses it to a freshly installed Electron; these pages are all our own.
    args: ['.', '--no-sandbox', '--ozone-platform=headless', '--password-store=basic', '--ozone-override-screen-size=1440,900', `--user-data-dir=${profile}`, ...args],
    env: { ...process.env, KUDZU_TEST: '1', KUDZU_READ_MS: '1500', KUDZU_NO_SHIELD: '1', ...env } });
  const log = [];
  app.process().stderr.on('data', d => log.push(String(d)));
  const run = (fn, arg) => app.evaluate(fn, arg);
  const until = async (what, fn, arg, ms = 8000) => {
    const end = Date.now() + ms;
    for (;;) {
      const got = await run(fn, arg).catch(e => { if (Date.now() > end) throw e; });
      if (got) return got;
      if (Date.now() > end) throw new Error(`waited for ${what}; now at ${JSON.stringify(await state().then(s => ({ url: s.current?.url, error: s.current?.error, loading: s.current?.loading })))}\n${log.join('').slice(-600)}`);
      await new Promise(r => setTimeout(r, 40));
    }
  };
  const state = () => run(() => globalThis.browser.state());
  const act = (name, ...a) => run((_e, [n, x]) => globalThis.browser.act(n, x), [name, a]);
  const at = url => until(`arrival at ${url}`, (_e, u) => { const c = globalThis.browser.state().current; return c?.url === u && !c.loading && c; }, url);
  const go = async (url, plant = false) => { await act('open', url, plant); return at(url); };
  /** Run in the current page, as the page. */
  const page = code => run((_e, c) => globalThis.browser.current.pane.view.webContents.executeJavaScript(c, true), code);
  /** Run in Kudzu's own interface. */
  const ui = code => run((_e, c) => globalThis.browser.ui.webContents.executeJavaScript(c, true), code);
  /** A click counts as one only when the browser saw the mouse. */
  const click = async sel => {
    await page('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))'); // Chromium drops input until a page has been drawn
    const p = await page(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; })()`);
    await run((_e, p) => { const wc = globalThis.browser.current.pane.view.webContents; globalThis.browser.current.gestureAt = Date.now(); for (const type of ['mouseDown', 'mouseUp']) wc.sendInputEvent({ type, ...p, button: 'left', clickCount: 1 }); }, p);
  };
  await until('the first leaf', () => !!globalThis.browser?.current);
  return { app, profile, run, until, state, act, at, go, page, ui, click, log, quit: () => app.close(), end: async () => { await app.close().catch(() => {}); rmSync(profile, { recursive: true, force: true }); } };
}
export const wait = ms => new Promise(r => setTimeout(r, ms));
