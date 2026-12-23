import { BaseWindow, Menu, MenuItem, nativeImage, net, Notification, webContents, WebContentsView, webFrameMain, ipcMain,
  type ContextMenuParams, type Cookie, type Extension, type Input, type IpcMainEvent, type IpcMainInvokeEvent, type IpcMainServiceWorkerEvent, type IpcMainServiceWorkerInvokeEvent,
  type Session, type WebContents, type WebFrameMain } from 'electron';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { extname, join, sep } from 'node:path';
import { openCrx, unzip } from './crx.ts';
import { findHost, hostFolders, talk } from './native.ts';
import { asked, hostsOf, inPattern, inPatterns, keysOf, pressed, wantsMore, type Manifest } from '../shared/crx.ts';
import type { Injection } from '../preload/userscripts.ts';

/** One open tab, as the host has it. */
export interface HostTab { contents: WebContents; window: BaseWindow; active: boolean; pinned?: boolean; group?: number; opener?: WebContents }
export interface ExtensionHost {
  /** Every loaded tab of the session, in the order of the strip. Tabs that sleep have no contents, so extensions do not see them. */
  tabs(): HostTab[];
  /** The window something is shown in: a tab, or an extension's popup. */
  windowOf(contents: WebContents): BaseWindow | null;
  /** Every window, also one whose only page is not loaded yet. */
  windows?(): BaseWindow[];
  openTab(o: { url?: string; active?: boolean; window?: BaseWindow; index?: number; pinned?: boolean; opener?: WebContents }): Promise<WebContents>;
  selectTab(contents: WebContents): void;
  closeTab(contents: WebContents): void;
  /** Close the tabs that show pages of an extension that is going. */
  dropTab?(contents: WebContents): void;
  moveTab?(contents: WebContents, to: { window?: BaseWindow; index: number }): void;
  pinTab?(contents: WebContents, on: boolean): void;
  openWindow(o: { url?: string; focused?: boolean; popup?: boolean; width?: number; height?: number }): Promise<BaseWindow>;
  closeWindow(window: BaseWindow): void;
  /** Show an extension's popup over the window. `popupView` makes the view. */
  showPopup(o: { id: string; url: string; window: BaseWindow }): void;
  /** Show an extension's side panel beside the pages of the window, or put it away. */
  showPanel?(o: { id: string; title: string; url: string; window: BaseWindow }): void;
  hidePanel?(id: string, window?: BaseWindow): void;
  confirm(o: { message: string; detail: string; ok: string }): Promise<boolean>;
  changed(): void;
  /** Where the user's search engine answers this. */
  searchUrl(text: string): string;
}
export interface ExtensionInfo {
  id: string; name: string; version: string; description: string; enabled: boolean; pinned: boolean; store: boolean; error: string | null;
  icon: string; title: string; badge: { text: string; colour: string; ink: string } | null; hasPopup: boolean; active: boolean; hasAction: boolean;
  optionsUrl: string | null; permissions: string[]; shortcuts: { name: string; description: string; keys: string }[]; wants?: string[];
}
/** What the page about one extension shows. */
export interface ExtensionDetail {
  id: string; path: string; hosts: string[]; sites: string[] | null; errors: { at: number; text: string }[]; programs: string[]; holds: string[]; newTab: boolean | null;
}

export type Any = any; // eslint-disable-line -- chrome.* arguments come from extensions and are checked where they are used
type Icon = { path?: string | Record<string, string>; images?: { width: number; height: number; data: Uint8Array }[] };
interface Face { title?: string; popup?: string; text?: string; colour?: string; ink?: string; icon?: Icon; enabled?: boolean }
interface MenuEntry { id: string | number; title?: string; type?: string; contexts?: string[]; parentId?: string | number; checked?: boolean; enabled?: boolean; visible?: boolean; documentUrlPatterns?: string[]; targetUrlPatterns?: string[] }
/** As Chrome has it, whatever was sent: Electron's own menu refuses the whole menu for one odd entry. */
function menuEntry(m: Any): MenuEntry {
  if (m.type !== undefined && !['normal', 'checkbox', 'radio', 'separator'].includes(m.type)) throw new Error(`Invalid value for "type": ${String(m.type)}`);
  if (m.title !== undefined && typeof m.title !== 'string') throw new Error('Invalid value for "title"');
  const texts = (v: Any) => v == null ? undefined : list<Any>(v).map(String);
  return { ...m, contexts: texts(m.contexts), documentUrlPatterns: texts(m.documentUrlPatterns), targetUrlPatterns: texts(m.targetUrlPatterns) };
}
interface UserScript { id: string; js?: { code?: string; file?: string }[]; matches?: string[]; excludeMatches?: string[]; includeGlobs?: string[]; excludeGlobs?: string[]; allFrames?: boolean; runAt?: string; world?: string; worldId?: string }
/** What is kept about an extension between runs. */
interface Kept {
  id: string; version: string; path: string; store: boolean; enabled: boolean; pinned: boolean; name: string; description: string;
  permissions: string[]; origins: string[];     // granted later, on request
  events: string[]; menus: MenuEntry[];          // a worker says these once, when it is installed, and expects them to last
  ruled?: string;                                // the version whose own sets of filter rules were switched on
  counts?: boolean;                              // its button counts what its rules stop
  holds?: Record<string, unknown>;               // the browser's settings it has set
  wants?: string[];                              // what a new version wants more than the old: it waits, turned off, for your yes
  sites?: string[];                              // the only sites it may touch, when you said so
  keys?: Record<string, string>;                 // shortcuts you gave its commands
  panelOnClick?: boolean;                        // its button opens its side panel
  newTab?: boolean;                              // its new tab page is used
  programs?: Record<string, string>;             // programs on this computer it may talk to: their names, and where they were when you said yes
}
export interface Live extends Kept {
  manifest: Manifest; error: string | null; face: Face; tabs: Map<number, Face>; boot: Map<string, unknown[]>; gestureAt: number;
  scripts: Map<string, UserScript>; worlds: Map<string, { csp?: string; messaging?: boolean }>;
}
/** A frame or worker, as much of it as is needed to answer it. */
type Context = Pick<WebFrameMain, 'send' | 'isDestroyed'>;
/** A line between an extension and something else: a program, or a user script in a page. */
interface Line { ext: string; to: Context[]; frame?: WebFrameMain; early?: unknown[]; post(message: unknown): void; close(): void }
export interface Call { from: Context; ext: Live; contents: WebContents | null; window: BaseWindow | undefined }

const STORE = 'https://chromewebstore.google.com', UPDATE = 'https://clients2.google.com/service/update2/crx';
const SCHEME = 'chrome-extension:', FILTERS = ['declarativeNetRequest', 'declarativeNetRequestWithHostAccess'];
const SHIM = 'kudzu-content.js';
const colour = (c: Any, or: string) => Array.isArray(c) ? `rgba(${c[0]}, ${c[1]}, ${c[2]}, ${(c[3] ?? 255) / 255})` : typeof c === 'string' ? c : or;
const list = <T>(v: T | T[] | undefined | null): T[] => v == null ? [] : Array.isArray(v) ? v : [v];
const newer = (a: string, b: string) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 4; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0); return false; };
const frameId = (f: WebFrameMain) => f.parent ? f.frameTreeNodeId : 0;
/** Descriptions in the address bar are written in a little XML. Its words are all that is shown. */
const plainOf = (xml: unknown) => String(xml ?? '').slice(0, 2000).replace(/<[^>]*>/g, '').replace(/&(lt|gt|quot|apos|amp);/g, (_, n) => ({ lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' })[n as 'lt']);
const isExtensionUrl = (url: string) => url.startsWith(SCHEME + '//');
const json = async (path: string) => JSON.parse((await readFile(path, 'utf8')).replace(/^\uFEFF/, ''));

/** A view for an extension's popup: it sizes itself to its page, as in Chrome, and says when it is done. */
export function popupView(o: { session: Session; url: string; host: ExtensionHost; onSize?(size: { width: number; height: number }): void; onClose(): void }) {
  const view = new WebContentsView({ webPreferences: { session: o.session, sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInSubFrames: true } }); // still sandboxed: it only lets preloads into frames
  const wc = view.webContents;
  // Electron's own preferred-size-changed never comes for these pages, so the preload measures.
  if (o.onSize) wc.on('did-navigate', () => wc.send('crx-measure'));
  wc.ipc.on('crx-size', (_e, width, height) => { if (Number.isFinite(width) && Number.isFinite(height)) o.onSize?.({ width: Math.min(800, Math.max(25, Math.ceil(width))), height: Math.min(600, Math.max(25, Math.ceil(height))) }); });
  wc.once('destroyed', () => o.onClose());
  wc.on('will-navigate', e => { if (new URL(e.url).origin !== new URL(o.url).origin) { e.preventDefault(); if (/^https?:/.test(e.url)) void o.host.openTab({ url: e.url, active: true }); } });
  wc.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url) || isExtensionUrl(url)) void o.host.openTab({ url, active: true }); return { action: 'deny' }; });
  void wc.loadURL(o.url).catch(() => o.onClose());
  return view;
}

export class Extensions {
  readonly session: Session; readonly dir: string; readonly host: ExtensionHost;
  #all = new Map<string, Live>();
  #frames = new Map<WebFrameMain, { id: string; events: Set<string> }>();
  #going = new Map<number, string>();                       // where frames are on their way to, by frame tree node
  #scripted = new Map<WebFrameMain, Set<string>>();        // page frames, and the extensions whose user scripts may speak from them
  #waiting = new Map<string, { asked: number; done(v: unknown): void; fail(e: Error): void }>();
  #tabs = new Map<number, { window: number; index: number; url: string; title: string; icon: string; loading: boolean; audible: boolean; muted: boolean; pinned: boolean; group: number }>();
  #windows = new Map<number, BaseWindow>();
  #focused: BaseWindow | null = null;
  #installing = new Map<string, Promise<ExtensionInfo | null>>();
  #stores = new Set<WebContents>();
  #notices = new Map<string, Notification>();
  #workers = new WeakSet<object>();
  #saving: NodeJS.Timeout | null = null;
  #scriptPreload: string | null = null; #preloads: string;

  constructor(o: { session: Session; dir: string; host: ExtensionHost; preload: string }) {
    if (!o.session.isPersistent()) throw new Error('Extensions need a session that is kept');
    this.session = o.session; this.dir = o.dir; this.host = o.host; this.#preloads = o.preload;
    for (const type of ['frame', 'service-worker'] as const) this.session.registerPreloadScript({ id: `crx-${type}`, type, filePath: join(o.preload, 'extension.cjs'), matches: [`${SCHEME}//*/*`, `${STORE}/*`] });
    ipcMain.handle('crx', (e, name, args) => e.sender.session === this.session ? this.#answer(e, name, args) : { error: 'Not here' });
    ipcMain.on('crx-listen', (e, name, on) => { if (e.sender.session === this.session) this.#listen(e, name, on); });
    ipcMain.on('crx-reply', (_e, id, value, none) => this.#reply(id, value, none));
    ipcMain.on('crx-scripts', (e, url) => {
      let out: Injection[] = [];
      try { if (e.sender.session === this.session && e.senderFrame) out = this.#scriptsFor(e.senderFrame, String(url)); } catch (err) { console.error('extensions:', (err as Error).message); }
      e.returnValue = out;
    });
    ipcMain.handle('crx-script-message', (e, id, message) => this.#fromScript(e, id, message));
    ipcMain.on('crx-script-port', (e, id, line, what, value) => { if (e.senderFrame) void this.#scriptLine(e, String(id), String(line), what, value); });
    this.session.serviceWorkers.on('running-status-changed', ({ versionId, runningStatus }) => {
      if (runningStatus === 'stopped') this.#sweepLines(this.session.serviceWorkers.getWorkerFromVersionID(versionId));
      if (runningStatus !== 'starting') return;
      const worker = this.session.serviceWorkers.getWorkerFromVersionID(versionId);
      if (!worker?.scope.startsWith(SCHEME) || this.#workers.has(worker)) return;
      this.#workers.add(worker);
      worker.ipc.handle('crx', (e, name, args) => this.#answer(e, name, args));
      worker.ipc.on('crx-listen', (e, name, on) => this.#listen(e, name, on));
      worker.ipc.on('crx-reply', (_e, id, value, none) => this.#reply(id, value, none));
    });
    this.session.serviceWorkers.on('console-message', (_e, m) => { if (m.level === 3) this.#wrong(m.sourceUrl, m.message); });
    this.session.cookies.on('changed', (_e, cookie, cause, removed) => {
      const host = cookie.domain?.replace(/^\./, '') ?? '', url = `http${cookie.secure ? 's' : ''}://${host}${cookie.path ?? '/'}`;
      this.#tell('cookies.onChanged', x => this.#may(x, 'cookies') && this.#reach(x, url) ? [{ cause: cause === 'expired-overwrite' ? 'expired_overwrite' : cause === 'inserted' ? 'explicit' : cause, removed, cookie: this.#cookie(cookie) }] : null);
    });
  }

  // Installing, keeping, removing ---------------------------------------------------------------------------------------
  async load() {
    await mkdir(this.dir, { recursive: true });
    const kept: Kept[] = await json(join(this.dir, 'extensions.json')).catch(() => []);
    for (const k of kept) {
      const x = await this.#open(k).catch(e => this.#live(k, { manifest_version: 3, name: k.name, version: k.version }, String(e.message)));
      this.#all.set(x.id, x);
    }
    await Promise.all([...this.#all.values()].filter(x => x.enabled && !x.error).map(x => this.#start(x, ['runtime.onStartup', []])));
    this.host.changed();
  }
  #live = (k: Kept, manifest: Manifest, error: string | null = null): Live => ({ ...k, manifest, error, face: {}, tabs: new Map(), boot: new Map(), gestureAt: 0, scripts: new Map(), worlds: new Map() });
  async #open(k: Kept) {
    const x = this.#live(k, await json(join(k.path, 'manifest.json')));
    const own = await json(join(this.dir, k.id, 'scripts.json')).catch(() => null);
    if (own) { x.scripts = new Map(own.scripts.map((s: UserScript) => [s.id, s])); x.worlds = new Map(own.worlds); }
    return x;
  }
  save() {
    if (this.#saving) return;
    this.#saving = setTimeout(() => void this.flush(), 300);
  }
  /** Write what is still to be written. The host calls it before quitting. */
  async flush() {
    if (this.#saving) clearTimeout(this.#saving);
    this.#saving = null;
    const rows: Kept[] = [...this.#all.values()].map(({ id, version, path, store, enabled, pinned, name, description, permissions, origins, events, menus, ruled, counts, holds, wants, sites, keys, newTab, panelOnClick, programs }) => ({ id, version, path, store, enabled, pinned, name, description, permissions, origins, events, menus, ruled, counts, holds, wants, sites, keys, newTab, panelOnClick, programs }));
    await this.#write(join(this.dir, 'extensions.json'), rows);
  }
  async #write(path: string, value: unknown) { const part = `${path}.${randomUUID()}`; await writeFile(part, JSON.stringify(value)); await rename(part, path); }
  async #start(x: Live, first?: [string, unknown[]]) {
    x.error = null; x.face = {}; x.tabs.clear();
    if (first) x.boot.set(...first);
    try {
      const loaded: Extension = await this.session.extensions.loadExtension(x.path);
      x.manifest = loaded.manifest; x.name = loaded.name; x.description = loaded.manifest.description ?? '';
    } catch (e) { x.error = String((e as Error).message); }
    await this.#ruleFirst(x);
    this.#watchScripts();
    this.host.changed();
  }
  /** Electron leaves every set of rules in a manifest off, also the ones it says are on. A context of the extension has to switch them on, once for each version, as Chrome does; later choices are the extension's own and last.
   *  The first to ask gets the work, and the others wait for it. */
  #rules = new Map<string, { done(): void; over: Promise<void> }>();
  async #firstRules(x: Live) {
    const sets = x.manifest.declarative_net_request?.rule_resources ?? [], before = this.#rules.get(x.id);
    if (before) await before.over;
    if (!sets.length || x.ruled === x.version) return null;
    let done = () => {};
    const over = new Promise<void>(ok => { const late = setTimeout(ok, 10_000); done = () => { clearTimeout(late); ok(); }; }).then(() => { this.#rules.delete(x.id); });
    this.#rules.set(x.id, { done, over });
    return { enableRulesetIds: sets.filter(s => s.enabled).map(s => s.id), disableRulesetIds: sets.filter(s => !s.enabled).map(s => s.id) };
  }
  /** A page of the extension that nobody sees does it, as it may have no worker; the extension counts as started when it is done. */
  async #ruleFirst(x: Live) {
    if (x.error || x.ruled === x.version || !x.manifest.declarative_net_request?.rule_resources?.length) return;
    const view = new WebContentsView({ webPreferences: { session: this.session, sandbox: true, contextIsolation: true } });
    try {
      await view.webContents.loadURL(`${SCHEME}//${x.id}/manifest.json`);
      for (let n = 0; n < 250 && x.ruled !== x.version; n++) await new Promise(r => setTimeout(r, 20));
    } catch (e) { console.error(`extensions: the rules of ${x.name} could not be switched on:`, (e as Error).message); } finally { view.webContents.close(); }
  }
  #stop(x: Live) {
    if (this.session.extensions.getExtension(x.id)) this.session.extensions.removeExtension(x.id);
    for (const [f, l] of this.#frames) if (l.id === x.id) this.#frames.delete(f);
    for (const [key, n] of this.#notices) if (key.startsWith(x.id)) n.close();
    x.tabs.clear(); x.face = {};
    for (const [id, l] of this.#lines) if (l.ext === x.id) { this.#lines.delete(id); l.close(); }
    this.#watchScripts();
  }
  /** Its own pages close with it, as in Chrome. */
  #shut(x: Live) {
    this.host.hidePanel?.(x.id);
    for (const wc of webContents.getAllWebContents()) if (wc.session === this.session && wc.getURL().startsWith(`${SCHEME}//${x.id}/`)) { if (this.#hostTab(wc.id)) (this.host.dropTab ?? this.host.closeTab)(wc); else wc.close(); }
  }
  /** Load it again, for a new manifest or new files, and bring back the pages of its own that were open. */
  async #restart(x: Live, first?: [string, unknown[]]) {
    const open = this.host.tabs().filter(t => t.contents.getURL().startsWith(`${SCHEME}//${x.id}/`)).map(t => [t.contents, t.contents.getURL()] as const);
    this.#stop(x);
    await this.#start(x, first);
    for (const [wc, url] of open) if (!wc.isDestroyed()) wc.loadURL(url).catch(() => {});
  }

  installFromStore(idOrUrl: string) {
    const id = /(?:^|\/)([a-p]{32})(?:[/?#]|$)/.exec(idOrUrl)?.[1];
    if (!id) throw new Error('That is not an extension in the Chrome Web Store');
    let work = this.#installing.get(id);
    if (!work) this.#installing.set(id, work = this.#install(id).finally(() => this.#installing.delete(id)));
    return work;
  }
  async #install(id: string) {
    const old = this.#all.get(id);
    if (old?.store) { await this.setEnabled(id, true); return this.info(id); }
    const got = await this.#fetch(id);
    try {
      const agreed = await this.host.confirm({ message: `Add ${got.name}?`, detail: this.#plea(asked(got.manifest)), ok: 'Add extension' });
      if (!agreed) return null;
      const x = this.#live({ id, version: got.manifest.version, path: join(this.dir, id, got.manifest.version), store: true, enabled: true, pinned: false, name: got.name, description: '', permissions: [], origins: [], events: [], menus: [], newTab: true }, got.manifest);
      await this.#place(x, got.at);
      this.#all.set(id, x);
      await this.#start(x, ['runtime.onInstalled', [{ reason: 'install' }]]);
      if (x.error) { this.#all.delete(id); await rm(join(this.dir, id), { recursive: true, force: true }); throw new Error(x.error); }
      this.save();
      for (const s of this.#stores) if (!s.isDestroyed()) s.send('crx-event', 'installed', [this.#about(x)]);
      return this.info(id);
    } finally { await rm(got.at, { recursive: true, force: true }); }
  }
  #plea = (lines: string[]) => lines.length ? 'It will be able to:\n' + lines.map(l => `•  ${l}`).join('\n') : 'It asks for no special permissions.';
  /** Download, check the signatures, and unpack beside where it will live. */
  async #fetch(id: string, from = `${UPDATE}?response=redirect&acceptformat=crx3&prodversion=${process.versions.chrome}&x=${encodeURIComponent(`id=${id}&uc`)}`) {
    const res = await net.fetch(from, { credentials: 'omit' });
    if (!res.ok || res.status === 204) throw new Error(res.status === 404 || res.status === 204 ? 'The store has no version of this for this browser' : `The store answered ${res.status}`);
    const { key, zip } = openCrx(Buffer.from(await res.arrayBuffer()), id);
    const at = join(this.dir, id, `new-${randomUUID()}`);
    await mkdir(at, { recursive: true });
    try {
      await unzip(zip, at);
      const manifest: Manifest = { ...await json(join(at, 'manifest.json')), key };
      if (manifest.theme || manifest.app) throw new Error('Themes and Chrome apps are not supported');
      if (!/^\d+(\.\d+){0,3}$/.test(manifest.version)) throw new Error('The extension has no proper version');
      return { at, manifest, name: await this.#words(at, manifest, manifest.name) };
    } catch (e) { await rm(at, { recursive: true, force: true }); throw e; }
  }
  /** A name like __MSG_appName__, in the extension's own default language. */
  async #words(at: string, m: Manifest, text: string) {
    const key = /^__MSG_(\w+)__$/.exec(text)?.[1]?.toLowerCase();
    if (!key || !/^[\w-]+$/.test(m.default_locale ?? '')) return text;
    const all = await json(join(at, '_locales', m.default_locale!, 'messages.json')).catch(() => ({}));
    return String(Object.entries<Any>(all).find(([k]) => k.toLowerCase() === key)?.[1]?.message ?? text);
  }
  /** Move the unpacked files in, and keep the maker's manifest apart from the one Electron is given. */
  async #place(x: Live, from: string) {
    await rm(x.path, { recursive: true, force: true });
    await rename(from, x.path);
    await this.#write(join(this.dir, x.id, `${x.version}.json`), x.manifest);
    await this.#grant(x);
  }
  /** Electron cannot give a permission while an extension runs, nor activeTab at all, so both go in the manifest it loads. Content scripts have no chrome.extension there, which some read on their first lines. */
  async #grant(x: Live) {
    const own: Manifest = await json(join(this.dir, x.id, `${x.version}.json`));
    const permissions = [...new Set([...own.permissions ?? [], ...x.permissions])];
    const wide = permissions.includes('activeTab') ? ['<all_urls>'] : [], held = (hosts: string[]) => x.sites ? inPattern.within(hosts, x.sites) : hosts;
    const scripts = own.content_scripts?.map(c => c.js?.length ? { ...c, js: [SHIM, ...c.js] } : c).map(c => ({ ...c, matches: held(c.matches ?? []) })).filter(c => c.matches.length);
    if (scripts?.length) await writeFile(join(x.path, SHIM), 'chrome.extension ??= { inIncognitoContext: false, getURL: path => chrome.runtime.getURL(path) };\n');
    await this.#write(join(x.path, 'manifest.json'), { ...own, ...(scripts ? { content_scripts: scripts } : {}), permissions, host_permissions: held([...new Set([...own.host_permissions ?? [], ...x.origins, ...wide])]) });
  }
  async loadUnpacked(path: string) {
    const manifest: Manifest = await json(join(path, 'manifest.json'));
    if (!await this.host.confirm({ message: `Load ${await this.#words(path, manifest, manifest.name)} from this folder?`, detail: `${path}\n\n${this.#plea(asked(manifest))}`, ok: 'Load extension' })) return null;
    const x = this.#live({ id: '', version: manifest.version, path, store: false, enabled: true, pinned: false, name: manifest.name, description: '', permissions: [], origins: [], events: [], menus: [], newTab: true }, manifest);
    // The id comes from the key or the folder, and only Electron knows it, so the worker may ask for something before it is known here.
    const early = (_e: unknown, e: Extension) => { if (e.path === path) { x.id = e.id; const old = this.#all.get(e.id); if (old) Object.assign(x, { pinned: old.pinned }); this.#all.set(e.id, x); } };
    this.session.extensions.once('extension-loaded', early);
    try { await this.#start(x, ['runtime.onInstalled', [{ reason: 'install' }]]); } finally { this.session.extensions.off('extension-loaded', early); }
    if (x.error || !x.id) throw new Error(x.error ?? 'It could not be loaded');
    this.save();
    return this.info(x.id);
  }
  async setEnabled(id: string, on: boolean) {
    const x = this.#must(id);
    if (x.enabled === on && !x.error) return;
    if (on && x.wants) { if (!await this.host.confirm({ message: `The new version of ${x.name} wants more`, detail: this.#plea(x.wants), ok: 'Turn on' })) return this.host.changed(); delete x.wants; }
    x.enabled = on;
    if (on) await this.#start(x); else { this.#shut(x); this.#stop(x); }
    this.save(); this.host.changed();
  }
  setPinned(id: string, on: boolean) { this.#must(id).pinned = on; this.save(); this.host.changed(); }
  async remove(id: string) {
    const x = this.#must(id);
    if (x.enabled && x.manifest.background) await Promise.race([this.#ask(x, 'kudzu.wipe', []).catch(() => {}), new Promise(r => setTimeout(r, 2000))]);
    this.#shut(x); this.#stop(x);
    this.#all.delete(id);
    await this.session.clearStorageData({ origin: `${SCHEME}//${id}` });
    const at = this.session.storagePath;
    if (at) for (const kind of ['Local', 'Sync', 'Managed']) await rm(join(at, `${kind} Extension Settings`, id), { recursive: true, force: true }).catch(() => {});
    if (x.id) await rm(join(this.dir, x.id), { recursive: true, force: true });
    await this.flush();
    for (const s of this.#stores) if (!s.isDestroyed()) s.send('crx-event', 'uninstalled', [id]);
    this.host.changed();
  }
  /** Look for newer versions in the store and move to them. The store is told their ids and versions, and Chromium's. One that wants more than it had asks first; when nobody is there to ask, it is turned off until you say yes. */
  update(quiet = false) { return this.#updating ??= this.#update(quiet).finally(() => { this.#updating = null; }); }
  #updating: Promise<string[]> | null = null;
  async #update(quiet: boolean) {
    const mine = [...this.#all.values()].filter(x => x.store), done: string[] = [];
    if (!mine.length) return done;
    const url = `${UPDATE}?response=updatecheck&acceptformat=crx3&prodversion=${process.versions.chrome}` + mine.map(x => `&x=${encodeURIComponent(`id=${x.id}&v=${x.version}&uc`)}`).join('');
    const res = await net.fetch(url, { credentials: 'omit' });
    if (!res.ok) throw new Error(`The store answered ${res.status}`);
    for (const [, id, body] of (await res.text()).matchAll(/<app\b[^>]*\bappid="([a-p]{32})"[^>]*>(.*?)<\/app>/gs)) {
      const x = this.#all.get(id!), version = /\bversion="([\d.]+)"/.exec(body!)?.[1], from = /\bcodebase="([^"]+)"/.exec(body!)?.[1]?.replaceAll('&amp;', '&');
      if (!x || !version || !from?.startsWith('https://') || !newer(version, x.version)) continue;
      try {
        const got = await this.#fetch(x.id, from);
        try {
          if (!newer(got.manifest.version, x.version)) continue;
          const more = wantsMore(await json(join(this.dir, x.id, `${x.version}.json`)), got.manifest, x);
          if (more.length && !quiet && !await this.host.confirm({ message: `The new version of ${x.name} wants more`, detail: this.#plea(more), ok: 'Update' })) continue;
          const was = { version: x.version, path: x.path };
          if (x.enabled) this.#stop(x);
          Object.assign(x, { version: got.manifest.version, path: join(this.dir, x.id, got.manifest.version), manifest: got.manifest, events: [], menus: [] });
          x.scripts.clear(); this.#saveScripts(x);
          await this.#place(x, got.at);
          if (more.length && quiet) { x.wants = [...x.wants ?? [], ...more]; x.enabled = false; this.#shut(x); }
          if (x.enabled) await this.#restart(x, ['runtime.onInstalled', [{ reason: 'update', previousVersion: was.version }]]);
          await rm(was.path, { recursive: true, force: true }); await rm(join(this.dir, x.id, `${was.version}.json`), { force: true });
          this.save(); this.host.changed(); done.push(x.name);
        } finally { await rm(got.at, { recursive: true, force: true }); }
      } catch (e) { console.error(`extensions: ${x.name} could not be updated:`, (e as Error).message); }
    }
    return done;
  }
  // For the calls that are kept elsewhere, as they are about the browser more than about extensions -------------------------
  /** More of chrome.*, each call behind the permission. */
  add(permission: string | null, calls: Record<string, (c: Call, ...args: Any[]) => unknown>) { for (const [name, fn] of Object.entries(calls)) this.#api[name] = permission === null ? fn : (c, ...args) => { this.need(c.ext, permission); return fn(c, ...args); }; }
  /** An extension listens to something it did not before. */
  listened = () => {};
  heard(event: string) { return this.#heard(event); }
  /** An event, to those that have the permission. */
  tell(event: string, permission: string, args: (x: Live) => unknown[] | null) { this.#tell(event, x => this.#may(x, permission) ? args(x) : null); }
  need(x: Live, permission: string) { this.#need(x, permission); }
  sees(x: Live, url: string) { return this.#sees(x, url); }
  contents(c: Call, tab: number) { return this.#findTab(c, tab).contents; }
  confirm(o: { message: string; detail: string; ok: string }) { return this.host.confirm(o); }
  running() { return [...this.#all.values()].filter(x => x.enabled && !x.error); }

  // For the page about one extension ------------------------------------------------------------------------------------
  #errors = new Map<string, { at: number; text: string }[]>();
  /** What went wrong in it since the start: its worker, its pages, and its scripts in other pages. */
  #wrong(source: string, text: string) {
    const id = isExtensionUrl(source) ? new URL(source).host : '', x = this.#all.get(id);
    if (!x || !text) return;
    const all = this.#errors.get(id) ?? [], line = `${text.slice(0, 600)}\n${new URL(source).pathname}`;
    this.#errors.set(id, [...all.filter(e => e.text !== line), { at: Date.now(), text: line }].slice(-20));
  }
  detail(id: string): ExtensionDetail {
    const x = this.#must(id);
    return { id, path: x.path, hosts: [...new Set([...hostsOf(x.manifest), ...(x.manifest.content_scripts ?? []).flatMap(c => c.matches ?? [])])], sites: x.sites ?? null, errors: this.#errors.get(id) ?? [], programs: Object.keys(x.programs ?? {}), holds: Object.keys(x.holds ?? {}), newTab: x.manifest.chrome_url_overrides?.newtab ? !!x.newTab : null };
  }
  /** Let it touch these sites only, or (null) all it asks for. */
  async setSites(id: string, sites: string[] | null) {
    const x = this.#must(id);
    if (!x.store) throw new Error('One loaded from a folder has what its manifest says');
    if (sites?.some(s => !/^[a-z0-9.-]+$/.test(s))) throw new Error('That is not the name of a site');
    if (sites) x.sites = sites; else delete x.sites;
    await this.#grant(x); this.save();
    if (x.enabled) await this.#restart(x);
    this.host.changed();
  }
  /** Read it from its folder again. */
  async reload(id: string) {
    const x = this.#must(id);
    if (x.wants) return this.setEnabled(id, true); // which asks
    this.#errors.delete(id); this.#pictures.clear();
    const manifest: Manifest = await json(join(x.path, 'manifest.json'));
    if (!x.store) x.version = manifest.version;
    x.enabled = true; x.events = []; x.menus = [];
    await this.#restart(x, ['runtime.onInstalled', [{ reason: 'update', previousVersion: x.version }]]);
    this.save();
    if (x.error) throw new Error(x.error);
  }
  setNewTab(id: string, on: boolean) { this.#must(id).newTab = on; this.save(); this.host.changed(); }
  /** The page an extension puts in place of a new tab: that of the last one added. */
  newTab() { const x = this.running().filter(x => x.newTab && x.manifest.chrome_url_overrides?.newtab).at(-1); return x ? new URL(x.manifest.chrome_url_overrides!.newtab!, `${SCHEME}//${x.id}/`).href : null; }

  #must(id: string) { const x = this.#all.get(id); if (!x) throw new Error('No such extension'); return x; }
  /** Whether any may look at requests, or filter them by rules. Electron silences them all while the session has a webRequest listener of its own. */
  get watching() { return [...this.#all.values()].some(x => x.enabled && !x.error && this.#may(x, ...FILTERS, 'webRequest', 'webRequestBlocking')); }
  /** The extensions that came with lists of rules, and so are blockers. Script managers may make a rule or two for their own needs. */
  get filtering() { return [...this.#all.values()].filter(x => x.enabled && !x.error && this.#may(x, ...FILTERS) && x.manifest.declarative_net_request?.rule_resources?.length).map(({ id, name }) => ({ id, name })); }
  /** Requests of a tab that extensions stopped. Which one did it is known only while there is one. */
  #stops = new Map<number, number>();
  stopped(tab: number, count: number) { if (count) this.#stops.set(tab, (this.#stops.get(tab) ?? 0) + count); else if (!this.#stops.delete(tab)) return; if ([...this.#all.values()].some(x => x.counts)) this.host.changed(); }

  // For the toolbar and the extensions page -----------------------------------------------------------------------------
  list(tab?: WebContents | null): ExtensionInfo[] { return [...this.#all.values()].map(x => this.#info(x, tab)); }
  info(id: string) { return this.#info(this.#must(id)); }
  #action = (x: Live): Any => x.manifest.action ?? x.manifest.browser_action ?? x.manifest.page_action;
  #face(x: Live, tab?: number): Required<Omit<Face, 'icon'>> & { icon?: Icon } {
    const a = this.#action(x) ?? {}, mine = tab === undefined ? undefined : x.tabs.get(tab);
    const stops = x.counts && tab !== undefined && mine?.text === undefined && this.filtering.length === 1 ? this.#stops.get(tab) : 0;
    const f = { title: String(a.default_title || x.name), popup: a.default_popup ?? '', text: '', colour: '#5f6368', ink: '#ffffff', enabled: true, ...x.face, ...mine };
    return { ...f, popup: this.#ownPage(x, f.popup) ? f.popup : '', ...(stops ? { text: stops > 999 ? '999+' : String(stops) } : {}) };
  }
  /** A page of the extension itself: what stands in the browser's own frame has no address to tell it by. */
  #ownPage(x: Live, path?: string) { const root = `${SCHEME}//${x.id}/`, url = path && URL.canParse(path, root) ? new URL(path, root).href : ''; return url.startsWith(root) ? url : null; }
  #info(x: Live, tab?: WebContents | null): ExtensionInfo {
    const f = this.#face(x, tab?.isDestroyed() ? undefined : tab?.id), page = x.manifest.options_ui?.page ?? x.manifest.options_page;
    return { id: x.id, name: x.name, version: x.version, description: x.description, enabled: x.enabled, pinned: x.pinned, store: x.store, error: x.error,
      icon: this.#icon(x, f.icon), title: f.title, badge: f.text ? { text: f.text, colour: f.colour, ink: f.ink } : null, hasPopup: !!f.popup, active: f.enabled, hasAction: !!this.#action(x),
      wants: x.wants, optionsUrl: page && x.enabled ? new URL(page, `${SCHEME}//${x.id}/`).href : null, permissions: asked(x.manifest), shortcuts: this.#commands(x) };
  }
  #pictures = new Map<string, string>();
  #file(x: Live, path: string) {
    let at: string; try { at = join(x.path, decodeURIComponent(String(path).replace(/[?#].*/, ''))); } catch { return null; }
    return at.startsWith(x.path + sep) && existsSync(at) && statSync(at).isFile() ? at : null;
  }
  #icon(x: Live, icon?: Icon, size = 32): string {
    if (icon?.images?.length) {
      const i = icon.images.toSorted((a, b) => a.width - b.width).find(i => i.width >= size) ?? icon.images.at(-1)!, bytes = Buffer.from(i.data);
      if (!(i.width > 0 && i.width <= 512 && i.height > 0 && i.height <= 512) || bytes.length !== i.width * i.height * 4) return '';
      for (let n = 0; n < bytes.length; n += 4) { const r = bytes[n]!; bytes[n] = bytes[n + 2]!; bytes[n + 2] = r; }
      return nativeImage.createFromBitmap(bytes, { width: i.width, height: i.height }).toDataURL();
    }
    for (const from of [icon?.path, this.#action(x)?.default_icon, x.manifest.icons]) {
      const path = typeof from === 'string' ? from : from && (Object.entries<string>(from).sort(([a], [b]) => +a - +b).find(([k]) => +k >= size) ?? Object.entries<string>(from).at(-1))?.[1];
      const at = path && this.#file(x, isExtensionUrl(path) ? new URL(path).pathname : path);
      if (!at) continue;
      let picture = this.#pictures.get(at);
      if (!picture) this.#pictures.set(at, picture = `data:image/${{ '.svg': 'svg+xml', '.jpg': 'jpeg' }[extname(at)] ?? extname(at).slice(1)};base64,${readFileSync(at).toString('base64')}`);
      return picture;
    }
    return '';
  }
  /** The toolbar button was pressed. */
  click(id: string, tab: WebContents) {
    const x = this.#must(id), t = this.#hostTab(tab.id);
    if (!t || !x.enabled) return;
    const f = this.#face(x, tab.id);
    if (!f.enabled) return;
    x.gestureAt = Date.now();
    if (x.panelOnClick && !f.popup && this.panelFor(id, tab.id)) this.openPanel(id, t);
    else if (f.popup) this.host.showPopup({ id, url: new URL(f.popup, `${SCHEME}//${id}/`).href, window: t.window });
    else this.#send(x, 'action.onClicked', [this.#tab(t, x)]);
  }
  #commands(x: Live) {
    const wanted = (x: Live, name: string, c: Any) => x.keys?.[name] ?? keysOf(typeof c.suggested_key === 'string' ? c.suggested_key : c.suggested_key?.[{ darwin: 'mac', win32: 'windows' }[process.platform as string] ?? 'linux'] ?? c.suggested_key?.default);
    return Object.entries<Any>(x.manifest.commands ?? {}).map(([name, c]) => {
      const keys = wanted(x, name, c), chosen = (o: Live, n: string) => o.keys?.[n] !== undefined; // what you chose goes before what one suggests, and then the one that was here first
      const taken = keys && [...this.#all.values()].some(o => o !== x && o.enabled && Object.entries<Any>(o.manifest.commands ?? {}).some(([n, d]) => wanted(o, n, d) === keys && (chosen(o, n) !== chosen(x, name) ? chosen(o, n) : this.#before(o, x))));
      return { name, description: c.description ?? (name.startsWith('_execute') ? 'Open it' : name), keys: taken ? '' : keys };
    });
  }
  #before(a: Live, b: Live) { const ids = [...this.#all.keys()]; return ids.indexOf(a.id) < ids.indexOf(b.id); }
  /** Give a command other keys; none at all with ''. */
  setKeys(id: string, name: string, text: string) {
    const x = this.#must(id), keys = keysOf(text);
    if (!Object.hasOwn(x.manifest.commands ?? {}, name)) throw new Error('No such command');
    if (text && !keys) throw new Error('Use Ctrl, Alt or a function key with it');
    x.keys = { ...x.keys, [name]: keys }; this.save(); this.host.changed();
  }
  /** A key was pressed that the browser itself has no use for. True when an extension has. */
  shortcut(input: Input, tab: WebContents) {
    if (input.type !== 'keyDown' || !(input.control || input.alt || input.meta || /^F\d/.test(input.key))) return false;
    for (const x of this.#all.values()) if (x.enabled && !x.error) for (const c of this.#commands(x)) if (c.keys && pressed(c.keys, input)) {
      x.gestureAt = Date.now();
      const t = this.#hostTab(tab.id);
      if (/^_execute_/.test(c.name)) this.click(x.id, tab); else this.#send(x, 'commands.onCommand', [c.name, t ? this.#tab(t, x) : undefined]);
      return true;
    }
    return false;
  }

  // Menus ---------------------------------------------------------------------------------------------------------------
  /** What extensions add to a page's context menu. */
  contextMenuItems(tab: WebContents, p: ContextMenuParams): MenuItem[] {
    const media = ['image', 'video', 'audio'].includes(p.mediaType) ? p.mediaType : '', plain = !p.linkURL && !p.selectionText && !p.isEditable && !media, inFrame = !!p.frame?.parent;
    const contexts = new Set(['all', media, p.linkURL && 'link', p.selectionText && 'selection', p.isEditable && 'editable', inFrame && 'frame', plain && 'page'].filter(Boolean) as string[]);
    const document = (inFrame && p.frameURL) || p.pageURL, target = media ? p.srcURL : p.linkURL;
    return this.#menus(tab, contexts, m => (!m.documentUrlPatterns?.length || inPatterns(m.documentUrlPatterns, document)) && (!m.targetUrlPatterns?.length || !target || inPatterns(m.targetUrlPatterns, target)), p);
  }
  /** What an extension adds to the menu of its own toolbar button. */
  actionMenuItems(id: string, tab: WebContents) { return this.#menus(tab, new Set(['action', 'browser_action', 'page_action', 'all']), () => true, null, id); }
  #menus(tab: WebContents, contexts: Set<string>, fits: (m: MenuEntry) => boolean, p: ContextMenuParams | null, only?: string) {
    const out: MenuItem[] = [];
    for (const x of this.#all.values()) {
      if (!x.enabled || x.error || (only && x.id !== only)) continue;
      const shown = x.menus.filter(m => m.visible !== false && (m.contexts ?? ['page']).some(c => contexts.has(c)) && fits(m));
      const under = (parent?: string | number): MenuItem[] => shown.filter(m => m.parentId === parent).map(m => {
        const children = under(m.id);
        return new MenuItem({ label: (m.title ?? '').replaceAll('%s', p?.selectionText ?? '').replaceAll('&', '&&'), enabled: m.enabled !== false, checked: !!m.checked,
          type: children.length ? 'submenu' : (m.type as 'normal') ?? 'normal', ...(children.length ? { submenu: Menu.buildFromTemplate(children) } : {}), click: () => this.#chosen(x, m, tab, p) });
      });
      const items = under();
      if (!items.length) continue;
      const icon = nativeImage.createFromDataURL(this.#icon(x, undefined, 16) || 'data:,').resize({ width: 16, height: 16 });
      if (only) out.push(...items);
      else out.push(items.length === 1 && !items[0]!.submenu ? items[0]! : new MenuItem({ label: x.name.replaceAll('&', '&&'), icon, submenu: Menu.buildFromTemplate(items) }));
    }
    return out;
  }
  #chosen(x: Live, m: MenuEntry, tab: WebContents, p: ContextMenuParams | null) {
    const was = !!m.checked, t = this.#hostTab(tab.id);
    if (m.type === 'checkbox') m.checked = !was;
    if (m.type === 'radio') { for (const o of x.menus) if (o.type === 'radio' && o.parentId === m.parentId) o.checked = false; m.checked = true; }
    if (m.type === 'checkbox' || m.type === 'radio') this.save();
    x.gestureAt = Date.now();
    this.#send(x, 'contextMenus.onClicked', [{ menuItemId: m.id, parentMenuItemId: m.parentId, editable: !!p?.isEditable, pageUrl: p?.pageURL ?? tab.getURL(),
      ...(p?.mediaType && p.mediaType !== 'none' ? { mediaType: p.mediaType, srcUrl: p.srcURL } : {}), ...(p?.linkURL ? { linkUrl: p.linkURL } : {}), ...(p?.selectionText ? { selectionText: p.selectionText } : {}),
      ...(p?.frame?.parent ? { frameUrl: p.frameURL } : {}), frameId: p?.frame ? frameId(p.frame) : 0, ...(m.type === 'checkbox' || m.type === 'radio' ? { checked: m.checked, wasChecked: was } : {}) }, t ? this.#tab(t, x) : undefined]);
  }

  // Tabs and windows ----------------------------------------------------------------------------------------------------
  /** A tab was made. Its end is noticed here; the host says only when it is selected or moved. */
  tabAdded(wc: WebContents) {
    const t = this.#hostTab(wc.id);
    if (!t || this.#tabs.has(wc.id)) return;
    const id = wc.id, now = this.#state(t);
    this.#tabs.set(id, now);
    this.#window(t.window);
    this.#tell('tabs.onCreated', x => [this.#tab(t, x)]);
    if (t.opener && !t.opener.isDestroyed()) this.#tell('webNavigation.onCreatedNavigationTarget', x => this.#may(x, 'webNavigation') ? [{ sourceTabId: t.opener!.id, sourceProcessId: -1, sourceFrameId: 0, tabId: id, url: wc.getURL(), timeStamp: Date.now() }] : null);
    const look = (extra?: object) => { const at = this.#hostTab(id); if (at) this.#compare(at, extra); };
    wc.on('did-navigate', () => { for (const x of this.#all.values()) if (x.tabs.delete(id)) this.host.changed(); now.icon = ''; look({ status: 'loading' }); });
    wc.on('did-navigate-in-page', (_e, url, main, pid, rid) => { if (main) look(); const f = webFrameMain.fromId(pid, rid); if (f) this.#travel(url.split('#')[0] === now.url.split('#')[0] && url.includes('#') ? 'onReferenceFragmentUpdated' : 'onHistoryStateUpdated', wc, f, url, { transitionType: 'link', transitionQualifiers: [] }); });
    wc.on('did-stop-loading', () => look());
    wc.on('console-message', d => { if (d.level === 'error') this.#wrong(d.sourceId, d.message); });
    wc.on('page-title-updated', () => look());
    wc.on('page-favicon-updated', (_e, icons) => { now.icon = icons[0] ?? ''; this.#compare(this.#hostTab(id), { favIconUrl: now.icon }); });
    wc.on('audio-state-changed', () => look());
    wc.on('did-start-navigation', e => { if (e.frame) this.#going.set(e.frame.frameTreeNodeId, e.url); if (!e.isSameDocument && e.frame) this.#travel('onBeforeNavigate', wc, e.frame, e.url); });
    wc.on('did-frame-navigate', (_e, url, _code, _text, _main, pid, rid) => { const f = webFrameMain.fromId(pid, rid); if (!f) return; this.#going.delete(f.frameTreeNodeId); this.#travel('onCommitted', wc, f, url, { transitionType: f.parent ? 'auto_subframe' : 'link', transitionQualifiers: [] }); });
    wc.on('did-redirect-navigation', e => { if (e.frame) this.#going.set(e.frame.frameTreeNodeId, e.url); });
    wc.on('dom-ready', () => this.#travel('onDOMContentLoaded', wc, wc.mainFrame, wc.getURL()));
    wc.on('frame-created', (_e, { frame }) => { if (frame?.parent) frame.on('dom-ready', () => this.#travel('onDOMContentLoaded', wc, frame, frame.url)); });
    wc.on('did-frame-finish-load', (_e, _main, pid, rid) => { const f = webFrameMain.fromId(pid, rid); if (f) this.#travel('onCompleted', wc, f, f.url); });
    wc.on('did-fail-provisional-load', (_e, _code, text, url, _main, pid, rid) => { const f = webFrameMain.fromId(pid, rid); if (!f) return; this.#going.delete(f.frameTreeNodeId); this.#travel('onErrorOccurred', wc, f, url, { error: `net::${text}` }); });
    wc.once('destroyed', () => {
      this.#tabs.delete(id); this.#stops.delete(id); for (const p of this.#panels.values()) p.delete(id); this.#sweepLines();
      const win = this.#windows.get(now.window), closing = !win || win.isDestroyed();
      for (const x of this.#all.values()) x.tabs.delete(id);
      this.#tell('tabs.onRemoved', () => [id, { windowId: now.window, isWindowClosing: closing }]);
    });
  }
  tabSelected(wc: WebContents) {
    const t = this.#hostTab(wc.id);
    if (!t) return;
    if (!this.#tabs.has(wc.id)) this.tabAdded(wc);
    this.#tell('tabs.onActivated', () => [{ tabId: wc.id, windowId: t.window.id }]);
    this.#tell('tabs.onHighlighted', () => [{ tabIds: [wc.id], windowId: t.window.id }]);
    this.host.changed();
  }
  /** Tabs were put in another order, moved to another window, or pinned. */
  tabsMoved() {
    for (const t of this.host.tabs()) {
      const was = this.#tabs.get(t.contents.id), now = this.#place2(t);
      if (!was) continue;
      if (was.window !== now.window) {
        this.#window(t.window);
        this.#tell('tabs.onDetached', () => [t.contents.id, { oldWindowId: was.window, oldPosition: was.index }]);
        this.#tell('tabs.onAttached', () => [t.contents.id, { newWindowId: now.window, newPosition: now.index }]);
      } else if (was.index !== now.index) this.#tell('tabs.onMoved', () => [t.contents.id, { windowId: now.window, fromIndex: was.index, toIndex: now.index }]);
      Object.assign(was, now);
      this.#compare(t);
    }
  }
  #hostTab(id: number) { return this.host.tabs().find(t => !t.contents.isDestroyed() && t.contents.id === id); }
  #place2 = (t: HostTab) => ({ window: t.window.id, index: this.host.tabs().filter(o => o.window === t.window).findIndex(o => o.contents === t.contents) });
  #state(t: HostTab) { const c = t.contents; return { ...this.#place2(t), url: c.getURL(), title: c.getTitle(), icon: '', loading: c.isLoading(), audible: c.isCurrentlyAudible(), muted: c.isAudioMuted(), pinned: !!t.pinned, group: t.group ?? -1 }; }
  #compare(t: HostTab | undefined, extra: Any = {}) {
    const was = t && this.#tabs.get(t.contents.id);
    if (!was) return;
    const now = this.#state(t), change: Any = { ...extra };
    if (was.url !== now.url) change.url = now.url;
    if (was.title !== now.title) change.title = now.title;
    if (was.loading !== now.loading && !change.status) change.status = now.loading ? 'loading' : 'complete';
    if (extra.status === 'loading') now.loading = true; // so that its end is seen as one
    if (was.audible !== now.audible) change.audible = now.audible;
    if (was.muted !== now.muted) change.mutedInfo = { muted: now.muted };
    if (was.pinned !== now.pinned) change.pinned = now.pinned;
    if (was.group !== now.group) change.groupId = now.group;
    Object.assign(was, now, { icon: was.icon, index: was.index, window: was.window });
    if (!Object.keys(change).length) return;
    this.#tell('tabs.onUpdated', x => {
      const { url, title, favIconUrl, ...open } = change, all = this.#sees(x, now.url) ? change : open;
      return Object.keys(all).length ? [t.contents.id, all, this.#tab(t, x)] : null;
    });
  }
  #travel(event: string, wc: WebContents, f: WebFrameMain, url: string, more: object = {}) {
    if (!this.#heard(`webNavigation.${event}`)) return;
    let at: object; try { at = { frameId: frameId(f), parentFrameId: f.parent ? frameId(f.parent) : -1, processId: f.processId, frameType: f.parent ? 'sub_frame' : 'outermost_frame' }; } catch { return; } // the frame is gone already
    this.#tell(`webNavigation.${event}`, x => this.#may(x, 'webNavigation') ? [{ tabId: wc.id, url, timeStamp: Date.now(), documentLifecycle: 'active', ...at, ...more }] : null);
  }
  #tab(t: HostTab, x: Live) {
    const c = t.contents, url = c.getURL(), { index } = this.#place2(t), [width = 0, height = 0] = t.window.isDestroyed() ? [] : t.window.getContentSize();
    return { id: c.id, index, windowId: t.window.id, active: t.active, highlighted: t.active, selected: t.active, pinned: !!t.pinned, incognito: false, audible: c.isCurrentlyAudible(), mutedInfo: { muted: c.isAudioMuted() },
      status: c.isLoading() ? 'loading' : 'complete', discarded: false, frozen: false, autoDiscardable: true, groupId: t.group ?? -1, width, height, ...(t.opener && !t.opener.isDestroyed() ? { openerTabId: t.opener.id } : {}),
      ...(this.#sees(x, url) ? { url, title: c.getTitle(), favIconUrl: this.#tabs.get(c.id)?.icon || undefined } : {}) };
  }
  #window(w: BaseWindow) {
    if (this.#windows.has(w.id)) return;
    const id = w.id;
    this.#windows.set(id, w);
    this.#focused ??= w;
    w.on('focus', () => { if (this.#focused !== w) { this.#focused = w; this.#tell('windows.onFocusChanged', () => [id]); } });
    w.on('resized', () => this.#tell('windows.onBoundsChanged', () => [this.#frame(w)]));
    w.once('closed', () => { this.#windows.delete(id); if (this.#focused === w) this.#focused = null; this.#tell('windows.onRemoved', () => [id]); });
    this.#tell('windows.onCreated', () => [this.#frame(w)]);
  }
  #frame(w: BaseWindow, x?: Live, tabs = false) {
    const b = w.getBounds();
    return { id: w.id, focused: w.isFocused(), incognito: false, alwaysOnTop: w.isAlwaysOnTop(), type: 'normal', state: w.isFullScreen() ? 'fullscreen' : w.isMaximized() ? 'maximized' : w.isMinimized() ? 'minimized' : 'normal',
      left: b.x, top: b.y, width: b.width, height: b.height, ...(tabs && x ? { tabs: this.host.tabs().filter(t => t.window === w).map(t => this.#tab(t, x)) } : {}) };
  }
  #known() { for (const w of this.host.windows?.() ?? []) if (!w.isDestroyed()) this.#window(w); return this.#windows; }
  #now() { this.#known(); return this.#focused && !this.#focused.isDestroyed() ? this.#focused : this.host.tabs().find(t => t.active)?.window ?? this.host.tabs()[0]?.window; }
  /** Electron's own events say "window 0", so that means the one in front as well. */
  #findWindow(c: Call, id?: number) {
    const w = id === undefined || id === -2 || id === 0 ? c.window : this.#known().get(id);
    if (!w || w.isDestroyed()) throw new Error(id === undefined || id === -2 ? 'No current window' : `No window with id: ${id}.`);
    return w;
  }
  #findTab(c: Call, id?: number | null) {
    const t = id == null ? this.host.tabs().find(t => t.active && t.window === c.window) : this.#hostTab(id);
    if (!t) throw new Error(id == null ? 'No active tab' : `No tab with id: ${id}.`);
    return t;
  }

  // Permissions ---------------------------------------------------------------------------------------------------------
  #may(x: Live, ...names: string[]) { return names.some(n => x.manifest.permissions?.includes(n)); }
  #reach(x: Live, url: string) { return inPatterns(hostsOf(x.manifest), url); }
  #sees(x: Live, url: string) { return this.#may(x, 'tabs') || url.startsWith(`${SCHEME}//${x.id}/`) || this.#reach(x, url); }
  #need(x: Live, permission: string) { if (!this.#may(x, permission)) throw new Error(`This needs the "${permission}" permission`); }
  /** Only somewhere an extension may send a tab. */
  #address(x: Live, url: string) {
    let u: URL; try { u = new URL(url, `${SCHEME}//${x.id}/`); } catch { throw new Error(`Invalid url: "${url}".`); }
    if (!['http:', 'https:', SCHEME].includes(u.protocol) && u.href !== 'about:blank') throw new Error(`Extensions cannot open ${u.protocol} addresses here`);
    return u.href;
  }

  // Events --------------------------------------------------------------------------------------------------------------
  #listen(e: IpcMainEvent | IpcMainServiceWorkerEvent, name: string, on: boolean) {
    const x = this.#caller(e)?.ext;
    if (!x || typeof name !== 'string' || name.length > 80) return;
    if (e.type === 'frame') {
      const frame = e.senderFrame!;
      for (const f of this.#frames.keys()) if (f.isDestroyed()) this.#frames.delete(f);
      let l = this.#frames.get(frame);
      if (!l) this.#frames.set(frame, l = { id: x.id, events: new Set() });
      if (on) { l.events.add(name); this.listened(); } else l.events.delete(name);
      const boot = x.boot.get(name);
      if (on && boot && !x.manifest.background?.service_worker) { x.boot.delete(name); frame.send('crx-event', name, boot); }
    } else {
      const has = x.events.includes(name);
      if (on !== has) { if (on) { x.events.push(name); this.listened(); } else x.events.splice(x.events.indexOf(name), 1); this.save(); }
      const boot = x.boot.get(name);
      if (on && boot) { x.boot.delete(name); void this.#wake(x, w => w.send('crx-event', name, boot)); } // sent once it runs: until then a message can be lost
    }
  }
  #heard(event: string) { return [...this.#all.values()].some(x => x.enabled && x.events.includes(event)) || [...this.#frames.values()].some(l => l.events.has(event)); }
  #tell(event: string, args: (x: Live) => unknown[] | null) {
    if (this.#heard(event)) for (const x of this.#all.values()) if (x.enabled && !x.error) { const a = args(x); if (a) this.#send(x, event, a); }
  }
  /** To every page of the extension that listens, and to its worker, which is woken for it. */
  #send(x: Live, event: string, args: unknown[], id?: string) {
    let sent = 0;
    for (const [f, l] of this.#frames) if (l.id === x.id && l.events.has(event)) { if (f.isDestroyed() || f.detached) this.#frames.delete(f); else { f.send('crx-event', event, args, id); sent++; } }
    if (x.manifest.background?.service_worker && (x.events.includes(event) || event.startsWith('kudzu.'))) { sent++; void this.#wake(x, w => w.send('crx-event', event, args, id)); }
    return sent;
  }
  async #wake(x: Live, then: (w: Electron.ServiceWorkerMain) => void) {
    try {
      let worker: Electron.ServiceWorkerMain | undefined;
      // Asked for while it is already starting or stopping, Electron says no; a moment later it says yes.
      for (let n = 0; !worker; n++) try { worker = await this.session.serviceWorkers.startWorkerForScope(`${SCHEME}//${x.id}/`); } catch (e) { if (n === 7 || !x.enabled) throw e; await new Promise(r => setTimeout(r, 30 * 2 ** n)); }
      this.#stay(worker);
      then(worker);
    } catch (e) { if (x.enabled && this.#all.has(x.id)) console.error(`extensions: ${x.name} did not start:`, (e as Error).message); }
  }
  /** A worker that was just given something to do is not stopped for a while. */
  #stay(w: Partial<Electron.ServiceWorkerMain>) { const task = w.startTask?.(); if (task) setTimeout(() => { try { task.end(); } catch { /* the worker went first */ } }, 10_000); }
  #reply(id: unknown, value: unknown, none?: boolean) { const w = this.#waiting.get(String(id)); if (w && !(none && --w.asked > 0)) { this.#waiting.delete(String(id)); w.done(value); } }
  /** Send something that wants an answer. The id is not guessable, so only who was asked can answer. */
  #expect(send: (id: string) => void, ms = 60_000) {
    return new Promise<Any>((done, fail) => {
      const id = randomUUID(), late = setTimeout(() => { this.#waiting.delete(id); fail(new Error('The message port closed before a response was received.')); }, ms);
      this.#waiting.set(id, { asked: 1, done: v => { clearTimeout(late); done(v); }, fail });
      send(id);
    });
  }
  #ask(x: Live, event: string, args: unknown[]) {
    return this.#expect(id => { const w = this.#waiting.get(id)!; w.asked = this.#send(x, event, args, id); if (!w.asked) { w.fail(new Error('Could not establish connection. Receiving end does not exist.')); this.#waiting.delete(id); } });
  }

  // Calls ---------------------------------------------------------------------------------------------------------------
  /** Who is asking is read from the frame or worker itself, never from what it says. */
  #caller(e: IpcMainEvent | IpcMainInvokeEvent | IpcMainServiceWorkerEvent | IpcMainServiceWorkerInvokeEvent): Call | null {
    const url = e.type === 'frame' ? e.senderFrame?.url ?? '' : e.serviceWorker.scope;
    const ext = isExtensionUrl(url) ? this.#all.get(new URL(url).host) : undefined;
    if (!ext?.enabled) return null;
    const contents = e.type === 'frame' ? e.sender : null;
    return { ext, contents, from: e.type === 'frame' ? e.senderFrame! : e.serviceWorker, window: (contents && this.host.windowOf(contents)) ?? this.#now() };
  }
  async #answer(e: IpcMainInvokeEvent | IpcMainServiceWorkerInvokeEvent, name: string, args: unknown[]) {
    try {
      if (!Array.isArray(args)) throw new Error('Bad arguments');
      if (name.startsWith('store.')) {
        if (e.type !== 'frame' || !e.senderFrame || e.senderFrame.parent || new URL(e.senderFrame.url).origin !== STORE) throw new Error('Not here');
        this.#stores.add(e.sender);
        return { value: await this.#store(name.slice(6), args as Any[]) };
      }
      const call = this.#caller(e), fn = Object.hasOwn(this.#api, name) ? this.#api[name] : undefined;
      if (!call) throw new Error('Extension context invalidated.');
      if (!fn) throw new Error(`${name} is not supported`);
      return { value: await fn(call, ...args as Any[]) ?? undefined };
    } catch (err) { return { error: String((err as Error).message ?? err) }; }
  }
  #setFace(c: Call, tab: number | undefined, change: Face) {
    if (tab == null) Object.assign(c.ext.face, change);
    else { this.#findTab(c, tab); c.ext.tabs.set(tab, { ...c.ext.tabs.get(tab), ...change }); }
    this.host.changed();
  }
  #faceApi(name: string, key: keyof Face, arg: string, read: (v: Any) => Any = v => v ?? undefined) {
    return { [`action.set${name}`]: (c: Call, d: Any = {}) => this.#setFace(c, d.tabId, { [key]: read(d[arg]) }), [`action.get${name}`]: (c: Call, d: Any = {}) => this.#face(c.ext, d.tabId)[key] };
  }
  #cookie = (k: Cookie) => ({ ...k, domain: k.domain ?? '', hostOnly: !!k.hostOnly, session: !!k.session, httpOnly: !!k.httpOnly, secure: !!k.secure, path: k.path ?? '/', storeId: '0' });
  #cookieUrl(x: Live, url: Any) { this.#need(x, 'cookies'); if (!this.#reach(x, String(url))) throw new Error(`No host permissions for cookies at url: "${url}".`); return String(url); }

  #api: Record<string, (c: Call, ...a: Any[]) => unknown> = {
    ...this.#faceApi('Title', 'title', 'title', v => v ? String(v) : undefined),
    ...this.#faceApi('Popup', 'popup', 'popup', v => String(v ?? '')),
    ...this.#faceApi('BadgeText', 'text', 'text', v => v == null ? undefined : String(v)),
    ...this.#faceApi('BadgeBackgroundColor', 'colour', 'color', v => colour(v, '#5f6368')),
    ...this.#faceApi('BadgeTextColor', 'ink', 'color', v => colour(v, '#ffffff')),
    'action.setIcon': (c, { tabId, path, images }) => this.#setFace(c, tabId, { icon: { path, images } }),
    'action.enable': (c, tab) => this.#setFace(c, tab, { enabled: true }),
    'action.disable': (c, tab) => this.#setFace(c, tab, { enabled: false }),
    'action.isEnabled': (c, tab) => this.#face(c.ext, tab).enabled,
    'action.getUserSettings': c => ({ isOnToolbar: c.ext.pinned }),
    'action.openPopup': (c, o) => {
      const w = this.#findWindow(c, o?.windowId), t = this.host.tabs().find(t => t.active && t.window === w), popup = this.#face(c.ext, t?.contents.id).popup;
      if (!popup) throw new Error('Extension does not have a popup on the active tab.');
      this.host.showPopup({ id: c.ext.id, url: new URL(popup, `${SCHEME}//${c.ext.id}/`).href, window: w });
    },

    'tabs.query': (c, q = {}) => {
      const window = q.currentWindow || q.windowId === -2 ? c.window?.id : q.lastFocusedWindow ? this.#now()?.id : q.windowId;
      return this.host.tabs().filter(t => !t.contents.isDestroyed()).map(t => ({ t, tab: this.#tab(t, c.ext) as Any })).filter(({ tab }) =>
        (window === undefined || tab.windowId === window) && (q.currentWindow !== false || tab.windowId !== c.window?.id) && (q.lastFocusedWindow !== false || tab.windowId !== this.#now()?.id)
        && ['active', 'highlighted', 'pinned', 'audible', 'status', 'discarded', 'frozen', 'autoDiscardable', 'groupId', 'index'].every(k => q[k] == null || q[k] === tab[k])
        && (q.muted == null || q.muted === tab.mutedInfo.muted) && (q.windowType == null || q.windowType === 'normal')
        && (q.url == null || (tab.url !== undefined && inPatterns(list(q.url), tab.url))) && (q.title == null || (tab.title !== undefined && inPattern.glob(q.title, tab.title)))).map(({ tab }) => tab);
    },
    'tabs.get': (c, id) => this.#tab(this.#findTab(c, id ?? -1), c.ext),
    'tabs.getCurrent': c => { const t = c.contents && this.#hostTab(c.contents.id); return t ? this.#tab(t, c.ext) : undefined; },
    'tabs.create': async (c, o = {}) => {
      const wc = await this.host.openTab({ url: o.url === undefined ? undefined : this.#address(c.ext, o.url), active: o.active ?? o.selected ?? true, window: this.#findWindow(c, o.windowId), index: o.index, pinned: o.pinned, opener: o.openerTabId == null ? undefined : this.#findTab(c, o.openerTabId).contents });
      if (!this.#tabs.has(wc.id)) this.tabAdded(wc);
      const t = this.#hostTab(wc.id);
      return t && { ...this.#tab(t, c.ext), pendingUrl: o.url && this.#address(c.ext, o.url) };
    },
    'tabs.update': (c, a, b) => {
      const o = (typeof a === 'object' && a ? a : b) ?? {}, t = this.#findTab(c, typeof a === 'number' ? a : null);
      if (o.url !== undefined) void t.contents.loadURL(this.#address(c.ext, o.url)).catch(() => {});
      if (typeof o.muted === 'boolean') { t.contents.setAudioMuted(o.muted); this.#compare(t); }
      if (o.active || o.highlighted || o.selected) this.host.selectTab(t.contents);
      if (typeof o.pinned === 'boolean') this.host.pinTab?.(t.contents, o.pinned);
      return this.#tab(this.#findTab(c, t.contents.id), c.ext);
    },
    'tabs.remove': (c, ids) => { for (const t of list<number>(ids).map(id => this.#findTab(c, id))) this.host.closeTab(t.contents); },
    'tabs.reload': (c, a, b) => { const o = typeof a === 'object' ? a : b, wc = this.#findTab(c, typeof a === 'number' ? a : null).contents; if (o?.bypassCache) wc.reloadIgnoringCache(); else wc.reload(); },
    'tabs.move': (c, ids, to = {}) => {
      if (!this.host.moveTab) throw new Error('Tabs cannot be moved here');
      const all = list<number>(ids).map((id, n) => { const t = this.#findTab(c, id); this.host.moveTab!(t.contents, { window: to.windowId === undefined ? undefined : this.#findWindow(c, to.windowId), index: to.index < 0 ? -1 : to.index + n }); return this.#tab(this.#findTab(c, id), c.ext); });
      return Array.isArray(ids) ? all : all[0];
    },
    'tabs.duplicate': async (c, id) => { const t = this.#findTab(c, id), wc = await this.host.openTab({ url: t.contents.getURL(), active: true, window: t.window, opener: t.contents }), now = this.#hostTab(wc.id); return now && this.#tab(now, c.ext); },
    'tabs.highlight': (c, o) => { const w = this.#findWindow(c, o?.windowId), t = this.host.tabs().filter(t => t.window === w)[list<number>(o?.tabs)[0] ?? -1]; if (!t) throw new Error('No tab at that index'); this.host.selectTab(t.contents); return this.#frame(w, c.ext, true); },
    'tabs.goBack': (c, id) => { const h = this.#findTab(c, id).contents.navigationHistory; if (!h.canGoBack()) throw new Error('Cannot find a next page in history.'); h.goBack(); },
    'tabs.goForward': (c, id) => { const h = this.#findTab(c, id).contents.navigationHistory; if (!h.canGoForward()) throw new Error('Cannot find a next page in history.'); h.goForward(); },
    'tabs.discard': () => { throw new Error('Kudzu puts tabs to sleep by itself'); },
    'tabs.captureVisibleTab': async (c, a, b) => {
      const o = (typeof a === 'object' && a ? a : b) ?? {}, w = this.#findWindow(c, typeof a === 'number' ? a : undefined), t = this.host.tabs().find(t => t.active && t.window === w);
      if (!t || !this.#reach(c.ext, t.contents.getURL())) throw new Error("Either the '<all_urls>' or 'activeTab' permission is required.");
      const picture = await t.contents.capturePage().catch(() => new Promise(r => setTimeout(r, 150)).then(() => t.contents.capturePage())); // a tab only just shown may have no picture yet
      return o.format === 'png' ? picture.toDataURL() : `data:image/jpeg;base64,${picture.toJPEG(o.quality ?? 92).toString('base64')}`;
    },

    'windows.get': (c, id, o) => this.#frame(this.#findWindow(c, id), c.ext, o?.populate),
    'windows.getCurrent': (c, o) => this.#frame(this.#findWindow(c), c.ext, o?.populate),
    'windows.getLastFocused': (c, o) => { const w = this.#now(); if (!w) throw new Error('No last-focused window'); return this.#frame(w, c.ext, o?.populate); },
    'windows.getAll': (c, o) => [...this.#known().values()].filter(w => !w.isDestroyed()).map(w => this.#frame(w, c.ext, o?.populate)),
    'windows.create': async (c, o = {}) => {
      if (o.incognito) throw new Error('Extensions do not run in private windows');
      const [url, ...more] = list<string>(o.url).map(u => this.#address(c.ext, u));
      const w = await this.host.openWindow({ url: url ?? (o.tabId === undefined ? undefined : this.#findTab(c, o.tabId).contents.getURL()), focused: o.focused ?? true, popup: o.type === 'popup' || o.type === 'panel', width: o.width, height: o.height });
      for (const u of more) await this.host.openTab({ url: u, window: w, active: false });
      this.#window(w);
      return this.#frame(w, c.ext, true);
    },
    'windows.update': (c, id, o = {}) => {
      const w = this.#findWindow(c, id), b = w.getBounds();
      if (o.state === 'maximized') w.maximize(); else if (o.state === 'minimized') w.minimize(); else if (o.state === 'fullscreen') w.setFullScreen(true); else if (o.state === 'normal') { w.setFullScreen(false); w.restore(); if (w.isMaximized()) w.unmaximize(); }
      if (['left', 'top', 'width', 'height'].some(k => typeof o[k] === 'number')) w.setBounds({ x: o.left ?? b.x, y: o.top ?? b.y, width: o.width ?? b.width, height: o.height ?? b.height });
      if (o.focused) w.focus();
      if (typeof o.drawAttention === 'boolean') w.flashFrame(o.drawAttention);
      return this.#frame(w, c.ext);
    },
    'windows.remove': (c, id) => this.host.closeWindow(this.#findWindow(c, id)),

    'commands.getAll': c => this.#commands(c.ext).map(({ name, description, keys }) => ({ name, description, shortcut: keys })),
    'runtime.openOptionsPage': async c => {
      const page = c.ext.manifest.options_ui?.page ?? c.ext.manifest.options_page;
      if (!page) throw new Error('Could not create an options page.');
      const url = this.#address(c.ext, page), open = this.host.tabs().find(t => t.contents.getURL().split('#')[0] === url.split('#')[0]);
      if (open) this.host.selectTab(open.contents); else await this.host.openTab({ url, active: true, window: c.window });
    },

    'permissions.contains': (c, p = {}) => list<string>(p.permissions).every(n => this.#may(c.ext, n)) && list<string>(p.origins).every(o => hostsOf(c.ext.manifest).some(h => h === o || inPattern.covers(h, o))),
    'permissions.getAll': c => ({ permissions: (c.ext.manifest.permissions ?? []).filter(p => !p.includes('/') && p !== '<all_urls>'), origins: hostsOf(c.ext.manifest) }),
    'declarativeNetRequest.setExtensionActionOptions': (c, o = {}) => {
      if (!this.#may(c.ext, ...FILTERS)) throw new Error('This needs the "declarativeNetRequest" permission');
      if (typeof o.displayActionCountAsBadgeText === 'boolean') { c.ext.counts = o.displayActionCountAsBadgeText; this.save(); this.host.changed(); }
    },
    'rules.first': c => this.#firstRules(c.ext),
    'rules.done': (c, ok) => { if (ok) { c.ext.ruled = c.ext.version; this.save(); } this.#rules.get(c.ext.id)?.done(); },
    'permissions.request': async (c, p, gesture) => {
      const x = c.ext, had = { permissions: list<string>(p?.permissions).filter(n => !this.#may(x, n)), origins: list<string>(p?.origins).filter(o => !hostsOf(x.manifest).some(h => h === o || inPattern.covers(h, o))) };
      const m = x.manifest, optional = [...m.optional_permissions ?? [], ...m.optional_host_permissions ?? []];
      if (had.permissions.some(n => !optional.includes(n)) || had.origins.some(o => !optional.some(h => h === o || (inPattern.is(h) && inPattern.covers(h, o))))) throw new Error('Only permissions specified in the manifest may be requested.');
      if (!had.permissions.length && !had.origins.length) return true;
      if (!(c.contents ? gesture : Date.now() - x.gestureAt < 5000)) throw new Error('This function must be called during a user gesture');
      if (!x.store) throw new Error('An extension loaded from a folder gets only what its manifest lists under "permissions"');
      if (!await this.host.confirm({ message: `${x.name} asks for more`, detail: `${this.#plea(asked({ ...m, permissions: had.permissions, host_permissions: had.origins, content_scripts: [] }))}\n(${[...had.permissions, ...had.origins].join(', ')})\n\nIt will start again to use this.`, ok: 'Allow' })) return false;
      x.permissions.push(...had.permissions); x.origins.push(...had.origins);
      await this.#grant(x); this.save();
      x.boot.set('permissions.onAdded', [had]);
      setTimeout(() => void this.#restart(x), 250); // after this answer has arrived
      return true;
    },
    'permissions.remove': async (c, p = {}) => {
      const x = c.ext, gone = new Set([...list<string>(p.permissions), ...list<string>(p.origins)]), own: Manifest = x.store ? await json(join(this.dir, x.id, `${x.version}.json`)) : x.manifest;
      if ([...gone].some(g => own.permissions?.includes(g) || own.host_permissions?.includes(g))) throw new Error('You cannot remove required permissions.');
      if (![...x.permissions, ...x.origins].some(g => gone.has(g))) return false;
      x.permissions = x.permissions.filter(g => !gone.has(g)); x.origins = x.origins.filter(g => !gone.has(g));
      await this.#grant(x); this.save();
      x.boot.set('permissions.onRemoved', [{ permissions: list(p.permissions), origins: list(p.origins) }]);
      setTimeout(() => void this.#restart(x), 250);
      return true;
    },

    'contextMenus.create': (c, m) => {
      this.#need(c.ext, 'contextMenus');
      if (c.ext.menus.some(o => o.id === m.id)) throw new Error(`Cannot create item with duplicate id ${m.id}`);
      if (m.parentId !== undefined && !c.ext.menus.some(o => o.id === m.parentId)) throw new Error(`Cannot find menu item with id ${m.parentId}`);
      if (c.ext.menus.length >= 1000) throw new Error('Too many menu items');
      c.ext.menus.push(menuEntry(m)); this.save();
    },
    'contextMenus.update': (c, id, change) => { const m = c.ext.menus.find(o => o.id === id); if (!m) throw new Error(`Cannot find menu item with id ${id}`); Object.assign(m, menuEntry({ ...m, ...change, id })); this.save(); },
    'contextMenus.remove': (c, id) => {
      if (!c.ext.menus.some(o => o.id === id)) throw new Error(`Cannot find menu item with id ${id}`);
      for (const gone = new Set([id]); gone.size;) { const [next] = gone; gone.delete(next); for (const m of c.ext.menus) if (m.parentId === next) gone.add(m.id); c.ext.menus = c.ext.menus.filter(m => m.id !== next); }
      this.save();
    },
    'contextMenus.removeAll': c => { c.ext.menus = []; this.save(); },

    'webNavigation.getFrame': (c, { tabId, frameId: id = 0 }) => { this.#need(c.ext, 'webNavigation'); return this.#allFrames(c, tabId).find(f => f.frameId === id) ?? null; },
    'webNavigation.getAllFrames': (c, { tabId }) => { this.#need(c.ext, 'webNavigation'); return this.#allFrames(c, tabId); },

    'cookies.get': async (c, { url, name }) => { const [k] = await this.session.cookies.get({ url: this.#cookieUrl(c.ext, url), name }); return k ? this.#cookie(k) : null; },
    'cookies.getAll': async (c, { url, name, domain, path, secure, session }) => {
      this.#need(c.ext, 'cookies');
      const all = await this.session.cookies.get(Object.fromEntries(Object.entries({ url, name, domain, path, secure, session }).filter(([, v]) => v != null)));
      return all.filter(k => this.#reach(c.ext, `http${k.secure ? 's' : ''}://${(k.domain ?? '').replace(/^\./, '')}${k.path ?? '/'}`)).map(this.#cookie);
    },
    'cookies.set': async (c, { url, name, value, domain, path, secure, httpOnly, expirationDate, sameSite }) => {
      await this.session.cookies.set({ url: this.#cookieUrl(c.ext, url), name, value, domain, path, secure, httpOnly, expirationDate, sameSite });
      const [k] = await this.session.cookies.get({ url, name }); return k ? this.#cookie(k) : null;
    },
    'cookies.remove': async (c, { url, name }) => { await this.session.cookies.remove(this.#cookieUrl(c.ext, url), name); return { url, name, storeId: '0' }; },
    'cookies.getAllCookieStores': c => { this.#need(c.ext, 'cookies'); return [{ id: '0', tabIds: this.host.tabs().map(t => t.contents.id) }]; },

    'notifications.create': (c, a, b) => {
      this.#need(c.ext, 'notifications');
      const o = (typeof a === 'object' && a ? a : b) ?? {}, id = typeof a === 'string' && a ? a : randomUUID(), key = `${c.ext.id} ${id}`;
      if (!o.title && !o.message) throw new Error('Some of the required properties are missing: type, iconUrl, title and message.');
      this.#notices.get(key)?.close();
      const n = new Notification({ title: String(o.title ?? c.ext.name), body: [o.message, ...list<Any>(o.items).map(i => `${i.title}: ${i.message}`)].filter(Boolean).join('\n'), silent: !!o.silent, icon: nativeImage.createFromDataURL(this.#icon(c.ext, undefined, 64) || 'data:,') });
      n.on('click', () => { c.ext.gestureAt = Date.now(); this.#send(c.ext, 'notifications.onClicked', [id]); });
      n.once('close', () => { this.#notices.delete(key); this.#send(c.ext, 'notifications.onClosed', [id, true]); });
      this.#notices.set(key, n); n.show();
      return id;
    },
    'notifications.update': (c, id, o) => { if (!this.#notices.has(`${c.ext.id} ${id}`)) return false; void this.#api['notifications.create']!(c, id, o); return true; },
    'notifications.clear': (c, id) => { const n = this.#notices.get(`${c.ext.id} ${id}`); n?.close(); return !!n; },
    'notifications.getAll': c => Object.fromEntries([...this.#notices.keys()].filter(k => k.startsWith(c.ext.id)).map(k => [k.slice(c.ext.id.length + 1), true])),
    'notifications.getPermissionLevel': () => Notification.isSupported() ? 'granted' : 'denied',

    'port.post': (c, id, message) => { const l = this.#lines.get(id); if (l?.ext === c.ext.id) l.post(message); },
    'port.close': (c, id) => { const l = this.#lines.get(id); if (l?.ext === c.ext.id) { this.#lines.delete(id); l.close(); } },
    'native.connect': async (c, id, name) => {
      if (typeof id !== 'string' || this.#lines.has(id)) throw new Error('Bad arguments');
      const host = await this.#program(c.ext, name), task = 'startTask' in c.from ? (c.from as Electron.ServiceWorkerMain).startTask() : null; // a worker with a line open is not put to sleep
      const over = (error: string) => { try { task?.end(); } catch { /* the worker went first */ } if (this.#lines.delete(id) && !c.from.isDestroyed()) c.from.send('crx-event', `port ${id}`, ['close', error]); };
      const { post, close } = talk(host, c.ext.id, message => { if (!c.from.isDestroyed()) c.from.send('crx-event', `port ${id}`, ['message', message]); }, over);
      this.#lines.set(id, { ext: c.ext.id, to: [c.from], post, close });
      const left = () => { if (this.#lines.delete(id)) close(); };
      for (const e of ['did-navigate', 'render-process-gone', 'destroyed'] as const) c.contents?.once(e as 'destroyed', left);
    },
    'native.send': async (c, name, message) => {
      const host = await this.#program(c.ext, name);
      return new Promise((done, fail) => { const line = talk(host, c.ext.id, m => { done(m); line.close(); }, error => fail(new Error(error))); line.post(message); });
    },
    'search.query': async (c, { text, disposition = 'CURRENT_TAB', tabId }) => {
      this.#need(c.ext, 'search');
      const url = this.host.searchUrl(String(text));
      if (disposition === 'NEW_TAB') await this.host.openTab({ url, active: true, window: c.window }); else if (disposition === 'NEW_WINDOW') await this.host.openWindow({ url, focused: true }); else await this.#findTab(c, tabId).contents.loadURL(url).catch(() => {});
    },
    'sidePanel.setOptions': (c, { tabId, path, enabled } = {}) => {
      this.#need(c.ext, 'sidePanel');
      if (path !== undefined && !this.#ownPage(c.ext, path)) throw new Error('The side panel shows only pages of the extension');
      const all = this.#panels.get(c.ext.id) ?? new Map<number, Any>(), key = tabId ?? 0;
      all.set(key, { ...all.get(key), ...(path === undefined ? {} : { path }), ...(enabled === undefined ? {} : { enabled: !!enabled }) }); this.#panels.set(c.ext.id, all);
      this.panelChanged(c.ext.id);
    },
    'sidePanel.getOptions': (c, { tabId } = {}) => { this.#need(c.ext, 'sidePanel'); const o = this.#panel(c.ext, tabId); return { enabled: o.enabled, path: o.path, ...(tabId === undefined ? {} : { tabId }) }; },
    'sidePanel.open': (c, { tabId, windowId } = {}, gesture) => {
      this.#need(c.ext, 'sidePanel');
      if (!(c.contents ? gesture : Date.now() - c.ext.gestureAt < 5000)) throw new Error('`sidePanel.open()` may only be called in response to a user gesture.');
      const t = tabId === undefined ? this.host.tabs().find(t => t.active && t.window === this.#findWindow(c, windowId)) : this.#findTab(c, tabId);
      if (!t || !this.panelFor(c.ext.id, t.contents.id)) throw new Error('No active side panel');
      this.openPanel(c.ext.id, t);
    },
    'sidePanel.close': (c, { tabId, windowId } = {}) => { this.#need(c.ext, 'sidePanel'); this.host.hidePanel?.(c.ext.id, tabId === undefined ? this.#findWindow(c, windowId) : this.#findTab(c, tabId).window); },
    'sidePanel.setPanelBehavior': (c, { openPanelOnActionClick } = {}) => { this.#need(c.ext, 'sidePanel'); if (typeof openPanelOnActionClick === 'boolean') { c.ext.panelOnClick = openPanelOnActionClick; this.save(); } },
    'sidePanel.getPanelBehavior': c => ({ openPanelOnActionClick: !!c.ext.panelOnClick }),
    'omnibox.suggest': (c, id, all) => { const w = this.#typing; if (w && w.ext === c.ext.id && w.id === id) w.done(list<Any>(all).slice(0, 8).filter(s => typeof s?.content === 'string').map(s => ({ content: s.content.slice(0, 2000), description: plainOf(s.description) }))); },
    'omnibox.setDefaultSuggestion': (c, { description } = {}) => { this.#defaults.set(c.ext.id, plainOf(description)); },
    'identity.launchWebAuthFlow': async (c, { url, interactive }) => {
      this.#need(c.ext, 'identity');
      if (!interactive) throw new Error('User interaction required.');
      const wc = await this.host.openTab({ url: this.#address(c.ext, url), active: true, window: c.window }), back = `https://${c.ext.id}.chromiumapp.org/`;
      return new Promise((done, fail) => {
        const see = (e: { url: string; preventDefault?(): void }) => { if (e.url.startsWith(back)) { e.preventDefault?.(); done(e.url); setImmediate(() => { if (!wc.isDestroyed()) this.host.closeTab(wc); }); } };
        wc.on('will-redirect', see); wc.on('will-navigate', see); wc.once('destroyed', () => fail(new Error('The user did not approve access.')));
      });
    },

    'userScripts.register': (c, all: UserScript[]) => {
      this.#need(c.ext, 'userScripts');
      for (const s of all) { if (c.ext.scripts.has(s.id)) throw new Error(`Duplicate script ID '${s.id}'`); if (!s.id || s.id.startsWith('_') || !s.js?.length || !(s.matches?.length || s.includeGlobs?.length)) throw new Error(`User script '${s.id}' is not complete`); }
      for (const s of all) c.ext.scripts.set(s.id, s);
      this.#saveScripts(c.ext);
    },
    'userScripts.update': (c, all: UserScript[]) => {
      this.#need(c.ext, 'userScripts');
      for (const s of all) if (!c.ext.scripts.has(s.id)) throw new Error(`User script with ID '${s.id}' does not exist or is not fully registered`);
      for (const s of all) c.ext.scripts.set(s.id, { ...c.ext.scripts.get(s.id), ...s });
      this.#saveScripts(c.ext);
    },
    'userScripts.unregister': (c, f) => { for (const id of f?.ids ?? [...c.ext.scripts.keys()]) c.ext.scripts.delete(id); this.#saveScripts(c.ext); },
    'userScripts.getScripts': (c, f) => [...c.ext.scripts.values()].filter(s => !f?.ids || f.ids.includes(s.id)),
    'userScripts.configureWorld': (c, { worldId = '', csp, messaging }) => { c.ext.worlds.set(worldId, { csp, messaging }); this.#saveScripts(c.ext); },
    'userScripts.resetWorldConfiguration': (c, id = '') => { c.ext.worlds.delete(id); this.#saveScripts(c.ext); },
    'userScripts.getWorldConfigurations': c => [...c.ext.worlds].map(([worldId, w]) => ({ worldId, ...w })),
    'userScripts.execute': async (c, o) => {
      this.#need(c.ext, 'userScripts');
      const wc = this.#findTab(c, o.target.tabId).contents, frames = wc.mainFrame.framesInSubtree.filter(f => o.target.allFrames || (o.target.frameIds ?? [0]).includes(frameId(f))).filter(f => this.#reach(c.ext, f.url));
      if (!frames.length) throw new Error('Cannot access contents of the page.');
      return Promise.all(frames.map(async f => { this.#speaks(f, c.ext.id); const r = await this.#expect(id => f.send('crx-execute', id, this.#injection(c.ext, { id: '', js: o.js, world: o.world, worldId: o.worldId, runAt: o.injectImmediately ? 'document_start' : 'document_idle' }))); return { frameId: frameId(f), documentId: '', ...r.error === undefined ? { result: r.value } : { error: r.error } }; }));
    },
    'userScripts.message': async (c, tab, message, o) => {
      const frames = this.#findTab(c, tab).contents.mainFrame.framesInSubtree.filter(f => this.#scripted.get(f)?.has(c.ext.id) && (o?.frameId === undefined || o.frameId === frameId(f)));
      if (!frames.length) throw new Error('Could not establish connection. Receiving end does not exist.');
      return Promise.any(frames.map(async f => { const r = await this.#expect(id => f.send('crx-to-script', id, c.ext.id, message, { id: c.ext.id, origin: `${SCHEME}//${c.ext.id}` })); if (r.error !== undefined) throw new Error(r.error); return r.value ?? undefined; })).catch(e => { throw e.errors?.[0] ?? e; });
    },
  };
  // The side panel: options for all tabs, kept under 0, and for single ones
  #panels = new Map<string, Map<number, { path?: string; enabled?: boolean }>>();
  #panel(x: Live, tab?: number) {
    const all = this.#panels.get(x.id), o = { enabled: true, path: x.manifest.side_panel?.default_path, ...all?.get(0), ...(tab === undefined ? {} : all?.get(tab)) };
    return { ...o, enabled: o.enabled && !!o.path };
  }
  /** The page of its side panel for a tab, if it has one there. */
  panelFor(id: string, tab?: number) { const x = this.#must(id), o = this.#panel(x, tab); return this.#may(x, 'sidePanel') && o.enabled ? this.#ownPage(x, o.path) : null; }
  openPanel(id: string, t: HostTab | WebContents) {
    const at = 'contents' in t ? t : this.#hostTab(t.id), url = at && this.panelFor(id, at.contents.id);
    if (url) this.host.showPanel?.({ id, title: this.#must(id).name, url, window: at.window });
  }
  /** Whether pressing its button is what opens and closes it. */
  panelClick(id: string, tab: WebContents) { const x = this.#must(id); return !!x.panelOnClick && !this.#face(x, tab.id).popup; }
  /** Its options changed, or another tab is in front. */
  panelChanged: (id: string) => void = () => {};

  // The address bar
  #typing: { ext: string; id: number; done(v: { content: string; description: string }[]): void } | null = null;
  #defaults = new Map<string, string>(); #asked = 0; #with = '';
  /** What was typed begins with an extension's word and a space. */
  keyword(text: string) { const [, word, rest] = /^(\S+)\s(.*)$/s.exec(text) ?? [], x = word ? this.running().find(x => x.manifest.omnibox?.keyword?.toLowerCase() === word.toLowerCase()) : undefined; return x ? { x, rest: rest! } : null; }
  async typed(text: string) {
    const at = this.keyword(text);
    if (!at) { this.#with = ''; return null; }
    const { x, rest } = at, id = ++this.#asked;
    this.#typing?.done([]);
    if (this.#with !== x.id) { this.#with = x.id; this.#send(x, 'omnibox.onInputStarted', []); }
    const more = await new Promise<{ content: string; description: string }[]>(done => { const w = this.#typing = { ext: x.id, id, done }; setTimeout(() => { if (this.#typing === w) done([]); }, 400); if (!this.#send(x, 'omnibox.onInputChanged', [rest, id])) done([]); });
    return { id: x.id, name: x.name, icon: this.#icon(x), rest, first: (this.#defaults.get(x.id) ?? `Run ${x.name}: %s`).replaceAll('%s', rest), more };
  }
  entered(id: string, text: string, elsewhere: boolean) { const x = this.#must(id); this.#with = ''; x.gestureAt = Date.now(); this.#send(x, 'omnibox.onInputEntered', [text, elsewhere ? 'newForegroundTab' : 'currentTab']); }
  #allFrames(c: Call, tab: number) {
    return this.#findTab(c, tab).contents.mainFrame.framesInSubtree.map(f => ({ frameId: frameId(f), parentFrameId: f.parent ? frameId(f.parent) : -1, processId: f.processId, url: f.url, errorOccurred: false, documentLifecycle: 'active', frameType: f.parent ? 'sub_frame' : 'outermost_frame' }));
  }

  // Lines ---------------------------------------------------------------------------------------------------------------
  #lines = new Map<string, Line>();
  /** Hang up where either end is gone. */
  #sweepLines(gone?: Context) {
    for (const [id, l] of this.#lines) {
      const lost = l.frame && (l.frame === gone || l.frame.isDestroyed());
      l.to = l.to.filter(c => c !== gone && !c.isDestroyed());
      if (lost) for (const c of l.to) c.send('crx-event', `port ${id}`, ['close', '']);
      if (lost || (!l.to.length && !l.early) || !this.#all.get(l.ext)?.enabled) { this.#lines.delete(id); l.close(); }
    }
  }
  #refused = new Set<string>(); #asking = new Map<string, Promise<boolean>>();
  /** A program is started only if it named this extension itself and you said yes, once for each program and place. */
  async #program(x: Live, name: string) {
    this.#need(x, 'nativeMessaging');
    const host = await findHost(name, x.id, hostFolders(join(this.dir, '..', 'NativeMessagingHosts'))), key = `${x.id} ${name} ${host.path}`;
    if (x.programs?.[name] !== host.path) {
      if (this.#refused.has(key)) throw new Error('Access to the specified native messaging host is forbidden.');
      let answer = this.#asking.get(key);
      if (!answer) this.#asking.set(key, answer = this.host.confirm({ message: `Let ${x.name} talk to a program on this computer?`, detail: `${host.description || host.name}\n${host.path}\n\nThe program can do whatever you can on this computer.`, ok: 'Allow' }).finally(() => this.#asking.delete(key)));
      if (!await answer) { this.#refused.add(key); throw new Error('Access to the specified native messaging host is forbidden.'); }
      x.programs = { ...x.programs, [name]: host.path }; this.save(); this.host.changed();
    }
    return host;
  }
  /** Take back a yes. What runs on it is hung up. */
  forbid(id: string, name: string) { const x = this.#must(id); if (x.programs) delete x.programs[name]; for (const [at, l] of this.#lines) if (l.ext === id && !l.frame) { this.#lines.delete(at); l.close(); for (const c of l.to) if (!c.isDestroyed()) c.send('crx-event', `port ${at}`, ['close', 'Native host has exited.']); } this.save(); this.host.changed(); }

  // User scripts --------------------------------------------------------------------------------------------------------
  #saveScripts(x: Live) { void mkdir(join(this.dir, x.id), { recursive: true }).then(() => this.#write(join(this.dir, x.id, 'scripts.json'), { scripts: [...x.scripts.values()], worlds: [...x.worlds] })).catch(e => console.error('extensions:', e.message)); }
  /** Pages load the script runner only while some extension may use it. */
  #watchScripts() {
    const want = [...this.#all.values()].some(x => x.enabled && !x.error && this.#may(x, 'userScripts'));
    if (want && !this.#scriptPreload) this.#scriptPreload = this.session.registerPreloadScript({ id: 'crx-userscripts', type: 'frame', filePath: join(this.#preloads, 'userscripts.cjs'), matches: ['http://*/*', 'https://*/*'], excludeMatches: [`${STORE}/*`] });
    else if (!want && this.#scriptPreload) { this.session.unregisterPreloadScript(this.#scriptPreload); this.#scriptPreload = null; }
  }
  #injection(x: Live, s: UserScript): Injection {
    const world = s.world === 'MAIN' ? 0 : 100 + [...this.#all.keys()].indexOf(x.id) * 10 + (s.worldId ? [...x.worlds.keys()].filter(Boolean).indexOf(s.worldId) + 1 : 0) % 10;
    const setup = x.worlds.get(s.worldId ?? '') ?? x.worlds.get('') ?? {}, { name, version } = x.manifest;
    return { extension: x.id, world, csp: setup.csp ?? "script-src 'self'; object-src 'none'", messaging: !!setup.messaging, manifest: { name, version, manifest_version: 3 }, at: s.runAt ?? 'document_idle',
      code: (s.js ?? []).map(j => j.code ?? (j.file && this.#file(x, j.file) ? readFileSync(this.#file(x, j.file)!, 'utf8') : '')) };
  }
  #speaks(f: WebFrameMain, id: string) { let s = this.#scripted.get(f); if (!s) this.#scripted.set(f, s = new Set()); s.add(id); }
  /** The page asks before its navigation is known here to be over, so its word for its address counts only if that is where the frame is or is going. */
  #scriptsFor(f: WebFrameMain, says: string): Injection[] {
    for (const old of this.#scripted.keys()) if (old.isDestroyed()) this.#scripted.delete(old);
    this.#scripted.delete(f); if (this.#lines.size) this.#sweepLines(f);
    const url = says, out: Injection[] = [], plain = (u = '') => u.split('#')[0];
    if (plain(url) !== plain(f.url) && plain(url) !== plain(this.#going.get(f.frameTreeNodeId))) return out;
    if (new URL(url).origin === STORE) return out;
    for (const x of this.#all.values()) if (x.enabled && !x.error && x.scripts.size && this.#may(x, 'userScripts') && this.#reach(x, url)) for (const s of x.scripts.values()) {
      if ((f.parent && !s.allFrames) || !((s.matches?.length && inPatterns(s.matches, url) && (!s.includeGlobs?.length || s.includeGlobs.some(g => inPattern.glob(g, url)))) || (!s.matches?.length && s.includeGlobs?.some(g => inPattern.glob(g, url))))) continue;
      if (inPatterns(s.excludeMatches ?? [], url) || s.excludeGlobs?.some(g => inPattern.glob(g, url))) continue;
      this.#speaks(f, x.id);
      out.push(this.#injection(x, s));
    }
    return out;
  }
  async #scriptLine(e: IpcMainEvent, id: string, line: string, what: unknown, value: unknown) {
    const f = e.senderFrame!, had = this.#lines.get(line);
    const pass = (l: Line, message: unknown) => { for (const c of l.to) if (!c.isDestroyed()) { this.#stay(c as Electron.ServiceWorkerMain); c.send('crx-event', `port ${line}`, ['message', message]); } };
    if (what === 'post') { if (had?.frame === f) { if (had.early) had.early.push(value); else pass(had, value); } return; }
    if (what === 'close') { if (had?.frame === f) { this.#lines.delete(line); for (const c of had.to) if (!c.isDestroyed()) c.send('crx-event', `port ${line}`, ['close', '']); } return; }
    const x = this.#all.get(id), t = this.#hostTab(e.sender.id), event = 'runtime.onUserScriptConnect';
    const back = (kind: string, v: unknown) => { if (!f.isDestroyed()) f.send('crx-script-port', line, kind, v); };
    if (had || line.length > 60 || !x?.enabled || !this.#scripted.get(f)?.has(id) || ![...x.worlds.values()].some(w => w.messaging)) return back('close', 'Extension context invalidated.');
    this.#sweepLines();
    const to: Context[] = [...this.#frames].filter(([c, l]) => l.id === id && l.events.has(event) && !c.isDestroyed()).map(([c]) => c);
    const made: Line = { ext: id, to, frame: f, early: [], post: v => back('message', v), close: () => back('close', '') };
    this.#lines.set(line, made);
    if (x.manifest.background?.service_worker && x.events.includes(event)) await new Promise<void>(done => { void this.#wake(x, w => { to.push(w); done(); }).then(done); });
    if (!to.length) { this.#lines.delete(line); return back('close', 'Could not establish connection. Receiving end does not exist.'); }
    for (const c of to) if (!c.isDestroyed()) c.send('crx-event', event, [{ line, name: String(value).slice(0, 500), sender: { id, url: f.url, origin: f.origin, frameId: frameId(f), documentLifecycle: 'active', ...(t ? { tab: this.#tab(t, x) } : {}) } }]);
    for (const m of made.early!) pass(made, m);
    delete made.early;
  }
  async #fromScript(e: IpcMainInvokeEvent, id: string, message: unknown) {
    const f = e.senderFrame, x = this.#all.get(id), t = this.#hostTab(e.sender.id);
    if (!f || !x?.enabled || !this.#scripted.get(f)?.has(id) || ![...x.worlds.values()].some(w => w.messaging)) return { error: 'Extension context invalidated.' };
    const sender = { id, url: f.url, origin: f.origin, frameId: frameId(f), documentLifecycle: 'active', ...(t ? { tab: this.#tab(t, x) } : {}) };
    try { return { value: await this.#ask(x, 'runtime.onUserScriptMessage', [message, sender]) }; } catch (err) { return { error: (err as Error).message }; }
  }

  // The Chrome Web Store's page -----------------------------------------------------------------------------------------
  #about(x: Live) {
    return { id: x.id, name: x.name, shortName: x.manifest.short_name ?? x.name, description: x.description, version: x.version, enabled: x.enabled, mayDisable: true, installType: x.store ? 'normal' : 'development', type: 'extension', isApp: false, offlineEnabled: false,
      homepageUrl: x.manifest.homepage_url ?? '', updateUrl: x.manifest.update_url ?? '', optionsUrl: this.#info(x).optionsUrl ?? '', permissions: x.manifest.permissions ?? [], hostPermissions: hostsOf(x.manifest), icons: [] };
  }
  async #store(name: string, args: Any[]): Promise<unknown> {
    const status = (id: string) => { const x = this.#all.get(id); return !x ? 'installable' : x.enabled ? 'enabled' : 'disabled'; };
    switch (name) {
      case 'getExtensionStatus': return status(args[0]);
      case 'beginInstallWithManifest3': try { return await this.installFromStore(String(args[0]?.id)) ? 'success' : 'user_cancelled'; } catch (e) {
        void this.host.confirm({ message: 'It could not be added', detail: (e as Error).message, ok: 'OK' }); return 'install_error'; }
      case 'completeInstall': case 'install': return 'success';
      case 'getFullChromeVersion': return { version_number: process.versions.chrome };
      case 'getWebGLStatus': return 'webgl_allowed';
      case 'getMV2DeprecationStatus': return 'inactive';
      case 'getReferrerChain': return 'EgIIAA==';
      case 'getBrowserLogin': case 'getStoreLogin': return '';
      case 'isInIncognitoMode': case 'isPendingCustodianApproval': case 'getIsLauncherEnabled': return false;
      case 'enableAppLauncher': case 'setStoreLogin': return undefined;
      case 'getAll': return [...this.#all.values()].map(x => this.#about(x));
      case 'get': return this.#about(this.#must(args[0]));
      case 'setEnabled': { const x = this.#must(args[0]); if (await this.host.confirm(args[1] ? { message: `Turn on ${x.name}?`, detail: this.#plea(asked(x.manifest)), ok: 'Turn on' } : { message: `Turn off ${x.name}?`, detail: 'You can turn it on again on the extensions page.', ok: 'Turn off' })) await this.setEnabled(x.id, !!args[1]); return undefined; }
      case 'uninstall': { const x = this.#must(args[0]); if (!await this.host.confirm({ message: `Remove ${x.name}?`, detail: 'What it has stored here goes with it.', ok: 'Remove' })) throw new Error('User cancelled uninstall'); await this.remove(x.id); return undefined; }
      default: throw new Error(`${name} is not supported`);
    }
  }
}
