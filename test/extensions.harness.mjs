// Starts extensions.host.ts off screen, and reaches into workers and extension pages through the DevTools protocol.
import { build } from 'esbuild';
import { _electron } from 'playwright-core';
import electron from 'electron';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

export const wait = ms => new Promise(r => setTimeout(r, ms));
export const folder = () => mkdtempSync(join(tmpdir(), 'kudzu-ext-'));
/** Write an extension out of { 'path': text or object }. */
export function extension(files, at = folder()) {
  for (const [name, body] of Object.entries(files)) { mkdirSync(dirname(join(at, name)), { recursive: true }); writeFileSync(join(at, name), typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body)); }
  return at;
}
async function devtools(profile) {
  const [port, path] = readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n'), ws = new WebSocket(`ws://127.0.0.1:${port}${path}`);
  await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
  const open = new Map(), sessions = new Map(); let n = 0;
  ws.onmessage = m => { const d = JSON.parse(m.data); if (d.id) { open.get(d.id)?.(d); open.delete(d.id); } };
  const send = (method, params, sessionId) => new Promise((ok, no) => {
    const id = ++n, late = setTimeout(() => no(new Error(`${method} took too long`)), 10_000);
    open.set(id, d => { clearTimeout(late); if (d.error) no(new Error(d.error.message)); else ok(d.result); }); ws.send(JSON.stringify({ id, method, params, sessionId }));
  });
  const targets = async () => (await send('Target.getTargets', { filter: [{ type: 'tab', exclude: true }, {}] })).targetInfos;
  const run = async (find, code) => {
    const t = (await targets()).find(find);
    if (!t) throw new Error('Nothing like that is running');
    let s = sessions.get(t.targetId);
    if (!s) sessions.set(t.targetId, s = (await send('Target.attachToTarget', { targetId: t.targetId, flatten: true })).sessionId);
    const r = await send('Runtime.evaluate', { expression: `(async () => { ${code} })()`, awaitPromise: true, returnByValue: true, userGesture: true }, s);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  return { targets, run, close: () => ws.close() };
}
export async function start(profile = folder(), env = {}) {
  const out = folder(), shared = { bundle: true, logLevel: 'warning', external: ['electron'] };
  await Promise.all([
    build({ ...shared, entryPoints: ['test/extensions.host.ts'], outfile: join(out, 'main.mjs'), platform: 'node', format: 'esm' }),
    build({ ...shared, entryPoints: ['src/preload/extension.ts', 'src/preload/userscripts.ts'], outdir: join(out, 'preload'), platform: 'browser', format: 'cjs', outExtension: { '.js': '.cjs' } }),
  ]);
  const app = await _electron.launch({ colorScheme: null, executablePath: electron, args: [join(out, 'main.mjs'), '--no-sandbox', '--ozone-platform=headless', '--password-store=basic', '--ozone-override-screen-size=1440,900', `--user-data-dir=${profile}`], env: { ...process.env, ...env } });
  const errors = []; app.process().stderr.on('data', d => errors.push(String(d)));
  const run = (fn, arg) => app.evaluate((electron, { code, arg }) => new Promise((ok, no) => setImmediate(async () => { try { ok(await (0, eval)(`(${code})`)(electron, arg)); } catch (e) { no(e); } })), { code: String(fn), arg }); // see harness.mjs
  const until = async (what, fn, ms = 8000) => { const end = Date.now() + ms; for (;;) { let bad; const v = await fn().catch(e => { bad = e; }); if (v) return v; if (Date.now() > end) throw new Error(`waited for ${what}${bad ? `: ${bad.message}` : ''}\n${errors.join('').slice(-1500)}`); await wait(50); } };
  const end = async (keep = false) => { tools?.close(); await app.close().catch(() => {}); rmSync(out, { recursive: true, force: true }); if (!keep) rmSync(profile, { recursive: true, force: true }); };
  let tools;
  try { await until('the test host', () => run(() => !!globalThis.ext), 15_000); tools = await devtools(profile); } catch (e) { await end(); throw e; }
  return { app, profile, run, until, end, errors, targets: tools.targets,
    /** In an extension's worker (waking it first), in one of its pages, or in the page of the active tab. */
    worker: async (id, code) => { await until('the worker', () => run((_e, id) => globalThis.ses.serviceWorkers.startWorkerForScope(`chrome-extension://${id}/`).then(() => 1), id)); return tools.run(t => t.type === 'service_worker' && t.url.startsWith(`chrome-extension://${id}/`), code); },
    inPage: (url, code) => tools.run(t => t.type !== 'service_worker' && t.url.startsWith(url), code),
    page: code => run((_e, c) => globalThis.kit.tabs.find(t => t.active).contents.executeJavaScript(c, true), code),
    open: async url => { const id = await run((_e, url) => globalThis.host.openTab({ url }).then(w => w.id), url); await until(`${url} to load`, () => run((_e, id) => { const c = globalThis.kit.tabs.find(t => t.contents.id === id)?.contents; return c && !c.isLoading() && c.getURL() !== ''; }, id), 20_000); return id; },
    shot: async (file, popup) => writeFileSync(file, Buffer.from(await run(async (_e, popup) => { const c = popup ? globalThis.kit.popups.at(-1).view.webContents : globalThis.kit.tabs.find(t => t.active).contents; return (await c.capturePage()).toPNG().toString('base64'); }, popup), 'base64')),
    log: () => run(() => globalThis.kit.log), info: id => run((_e, id) => globalThis.ext.info(id), id) };
}
