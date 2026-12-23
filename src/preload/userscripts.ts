// chrome.userScripts, which Electron lacks. Loaded into pages only while an installed extension (a userscript manager, say) holds that permission.
// Each extension's scripts run in the page itself or in an isolated world of their own, as in Chrome, never in this one.
import { contextBridge, ipcRenderer, webFrame } from 'electron';

export interface Injection { extension: string; world: number; csp: string; messaging: boolean; manifest: unknown; at: string; code: string[] }

const ready = new Set<number>(), ports = new Map<string, (message: unknown, sender: unknown) => Promise<unknown>>(), lines = new Map<string, (kind: string, value: unknown) => void>();

/** The part of chrome.runtime a user script gets. Runs in the script's world, as text. */
function runtimeApi(id: string, manifest: unknown, bridge: { send(m: unknown): Promise<{ value?: unknown; error?: string }>; listen(fn: (m: unknown, sender: unknown) => Promise<unknown>): void; connect(name: string, hear: (kind: string, value: unknown) => void): { post(m: unknown): void; close(): void } }) {
  const g = globalThis as any, listeners = new Set<any>(), copy = (v: unknown) => v === undefined ? null : JSON.parse(JSON.stringify(v));
  const runtime: any = { id, getManifest: () => manifest, getURL: (path: string) => new URL(path, `chrome-extension://${id}/`).href,
    sendMessage(...args: any[]) {
      const callback = typeof args.at(-1) === 'function' ? args.pop() : undefined;
      if (args.length > 1 && args[0] === id) args.shift();
      const p = bridge.send(copy(args[0])).then(r => { if (r.error) throw new Error(r.error); return r.value ?? undefined; });
      if (!callback) return p;
      p.then(callback, e => { runtime.lastError = { message: e.message }; try { callback(); } finally { delete runtime.lastError; } });
    },
    connect(...args: any[]) {
      const hook = () => { const all = new Set<any>(); return { all, api: { addListener: (f: any) => { all.add(f); }, removeListener: (f: any) => { all.delete(f); }, hasListener: (f: any) => all.has(f), hasListeners: () => all.size > 0 } }; };
      const message = hook(), gone = hook(), name = String(args.find(a => a && typeof a === 'object')?.name ?? '');
      let open = true;
      const line = bridge.connect(name, (kind, value) => {
        if (kind === 'message') { for (const f of [...message.all]) f(value, port); return; }
        if (!open) return;
        open = false;
        if (value) runtime.lastError = { message: value };
        try { for (const f of [...gone.all]) f(port); } finally { delete runtime.lastError; }
      });
      const port = { name, onMessage: message.api, onDisconnect: gone.api, postMessage(m: unknown) { if (!open) throw new Error('Attempting to use a disconnected port object'); line.post(copy(m)); }, disconnect() { if (open) { open = false; line.close(); } } };
      return port;
    },
    onMessage: { addListener: (f: any) => listeners.add(f), removeListener: (f: any) => listeners.delete(f), hasListener: (f: any) => listeners.has(f), hasListeners: () => listeners.size > 0 } };
  bridge.listen((message, sender) => new Promise((done, none) => {
    let waiting = false;
    const reply = (v: unknown) => done({ value: copy(v) });
    for (const f of listeners) { const r = f(message, sender, reply); if (r === true) waiting = true; else if (typeof r?.then === 'function') { waiting = true; r.then(reply, none); } }
    if (!listeners.size) none(new Error('Could not establish connection. Receiving end does not exist.')); else if (!waiting) reply(undefined);
  }));
  try { g.chrome = { ...g.chrome, runtime }; } catch { Object.defineProperty(g, 'chrome', { value: { runtime }, configurable: true, writable: true }); }
}

function run(i: Injection): Promise<unknown> {
  if (!i.world) return webFrame.executeJavaScript(i.code.join('\n;\n'), false);
  if (!ready.has(i.world)) {
    ready.add(i.world);
    webFrame.setIsolatedWorldInfo(i.world, { name: i.extension, securityOrigin: location.origin === 'null' ? 'http://null.invalid' : location.origin, csp: i.csp });
    if (i.messaging) {
      contextBridge.exposeInIsolatedWorld(i.world, '__userScriptBridge', { send: (m: unknown) => ipcRenderer.invoke('crx-script-message', i.extension, m),
        connect: (name: string, hear: (kind: string, value: unknown) => void) => {
          const id = crypto.getRandomValues(new Uint32Array(4)).join('-'), send = (what: string, value?: unknown) => ipcRenderer.send('crx-script-port', i.extension, id, what, value);
          lines.set(id, hear); send('open', name);
          return { post: (m: unknown) => send('post', m), close: () => { lines.delete(id); send('close'); } };
        },
        listen: (fn: (m: unknown, sender: unknown) => Promise<unknown>) => { ports.set(i.extension, fn); } });
      void webFrame.executeJavaScriptInIsolatedWorld(i.world, [{ code: `(${runtimeApi})(${JSON.stringify(i.extension)}, ${JSON.stringify(i.manifest)}, __userScriptBridge)` }]);
    }
  }
  return webFrame.executeJavaScriptInIsolatedWorld(i.world, i.code.map(code => ({ code })));
}

const when = (at: string, go: () => void) => {
  if (at === 'document_start' || document.readyState === 'complete' || (at === 'document_end' && document.readyState === 'interactive')) go();
  else if (at === 'document_end') document.addEventListener('DOMContentLoaded', go, { once: true });
  else document.addEventListener('DOMContentLoaded', () => setTimeout(go), { once: true });
};

const quiet = () => {}; // a script's own error is in the page's console already
for (const i of ipcRenderer.sendSync('crx-scripts', location.href) as Injection[]) when(i.at, () => { run(i).catch(quiet); });
ipcRenderer.on('crx-execute', (_e, id: string, i: Injection) => when(i.at, () => {
  run(i).then(value => ipcRenderer.send('crx-reply', id, { value }), e => ipcRenderer.send('crx-reply', id, { error: String(e?.message ?? e) }));
}));
ipcRenderer.on('crx-to-script', (_e, id: string, extension: string, message: unknown, sender: unknown) => {
  const port = ports.get(extension);
  if (!port) return ipcRenderer.send('crx-reply', id, { error: 'Could not establish connection. Receiving end does not exist.' });
  port(message, sender).then(r => ipcRenderer.send('crx-reply', id, r), e => ipcRenderer.send('crx-reply', id, { error: String(e?.message ?? e) }));
});
ipcRenderer.on('crx-script-port', (_e, id: string, kind: string, value: unknown) => { const hear = lines.get(id); if (kind === 'close') lines.delete(id); hear?.(kind, value); });
