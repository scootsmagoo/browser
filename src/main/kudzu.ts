import { app, clipboard, dialog, ipcMain, nativeTheme, powerMonitor, shell, type BaseWindow, type BrowserWindowConstructorOptions, type ContextMenuParams, type Input, type MenuItem, type WebContents } from 'electron';
import { readFileSync } from 'node:fs';
import { appendFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { randomInt } from 'node:crypto';
import { join } from 'node:path';
import { ClosedTabs, type Closed } from './closed.ts';
import { forgetDamaged } from './steady.ts';
import { Updates } from './updates.ts';
import { answerPages } from './chrome.ts';
import { Downloads } from './downloads.ts';
import { Face } from './face.ts';
import { Filler } from './fill.ts';
import { bookmarksHtml, browsers, importBookmarks, importFrom, parseBookmarksHtml } from './imports.ts';
import { Media } from './media.ts';
import { Memory } from './memory.ts';
import { Menus } from './menus.ts';
import { Passkeys } from './passkeys.ts';
import { Page } from './page.ts';
import { Shield } from './shield.ts';
import { Sites } from './sites.ts';
import { BAR, type Store } from './store.ts';
import type { Saved, Tab } from './tab.ts';
import { stripAct } from './strip.ts';
import type { Vault } from './vault.ts';
import { vaultAct } from './desk.ts';
import { Win, type WinSaved } from './window.ts';
import { DNS, searchUrl, type Settings } from '../shared/settings.ts';
import { asUrl, hostName, isWeb, siteOf } from '../shared/site.ts';
import { INNER, type ExtensionInfo, type Found, type Inner } from '../shared/types.ts';

const READ_MS = 8_000; // how long a page is looked at before it counts as read
const DAY = 864e5;

/** What the browser needs from extension support. */
export interface ExtensionSupport {
  tabAdded(wc: WebContents, window: BaseWindow): void;
  tabSelected(wc: WebContents): void;
  list(wc: WebContents | null): ExtensionInfo[];
  tabsMoved(): void;
  /** Those that filter requests, or would if they were let. */
  filtering(): { id: string; name: string }[];
  /** Whether any wants to look at requests. */
  watching(): boolean;
  /** Another extension than Kudzu's own stopped this many requests of a tab; 0 when it goes to a new page. */
  stopped(tab: number, count: number): void;
  contextMenuItems(wc: WebContents, params: ContextMenuParams): MenuItem[];
  /** A key the browser has no use for. True when an extension took it. */
  shortcut(input: Input, wc: WebContents): boolean;
  flush(): Promise<void>;
  /** The page an extension puts in place of a new tab. */
  newTab(): string | null;
  /** What was typed begins with an extension's own word: what it makes of the rest. */
  omnibox(text: string): Promise<Found[]> | null;
  act(name: string, args: unknown[], tab: Tab | null): Promise<unknown>;
}

/** The browser: its windows, and what they share. */
export class Kudzu {
  store: Store; vault: Vault; dir: string; uiFile: string; uiPreload: string; pagePreload: string;
  windows = new Set<Win>(); last: Win | null = null;
  byContents = new Map<number, Tab>();
  closed: Closed[] = []; closedTabs: ClosedTabs; media = new Media(this);
  updates: Updates;
  shield: Shield; memory: Memory; downloads: Downloads; sites: Sites; menus: Menus;
  face: Face; page: Page;
  extensions: ExtensionSupport | null = null;
  filler: Filler; passkeys: Passkeys;
  /** Sites in the tabs of a window that is closed, but comes back at the next start. */
  parked = new Set<string>();
  quitting = false; lastFind = '';
  graceMs = Number(process.env.KUDZU_TEST && process.env.KUDZU_GRACE_MS) || 20_000;
  readMs = Number(process.env.KUDZU_TEST && process.env.KUDZU_READ_MS) || READ_MS;
  #nextTab: number; #nextSecret = -1;

  constructor(o: { store: Store; vault: Vault; dir: string; ui: string; preload: string }) {
    this.store = o.store; this.vault = o.vault; this.dir = o.dir; this.uiFile = o.ui;
    this.uiPreload = join(o.preload, 'ui.cjs'); this.pagePreload = join(o.preload, 'page.cjs');
    this.#nextTab = (o.store.one<{ n: number | null }>('select max(id) n from tabs')?.n ?? 0) + 1;
    this.shield = new Shield(id => { const t = this.byContents.get(id); return !!t && this.sites.shieldUp(t.site, t.win.private); });
    this.memory = new Memory(this.store, this.dir);
    this.downloads = new Downloads(this.store, id => (id === undefined ? null : this.byContents.get(id)?.win.base) ?? this.last?.base ?? null, () => { for (const w of this.windows) w.pushSoon(); });
    this.downloads.started = id => this.byContents.get(id)?.downloading();
    this.sites = new Sites(this);
    this.menus = new Menus(this);
    this.face = new Face(this);
    this.closedTabs = new ClosedTabs(this);
    this.filler = new Filler(this); this.passkeys = new Passkeys(this);
    this.vault.changed = () => this.pushAll();
    this.page = new Page(this);
    answerPages(this);
    this.updates = new Updates(this);
    nativeTheme.themeSource = this.store.settings.theme;
    nativeTheme.on('updated', () => { for (const w of this.windows) w.retheme(); });
    this.#dns();
    this.#listen();
    setInterval(() => this.#tick(), 1000);
  }
  *tabs() { for (const w of this.windows) { yield* w.tabs; if (w.peek) yield w.peek; } }
  newTabId(secret: boolean) { return secret ? this.#nextSecret-- : this.#nextTab++; }
  get front() { return this.last && this.windows.has(this.last) ? this.last : [...this.windows][0] ?? null; }
  /** A window links from outside can open in. */
  get normal() { return [this.front, ...this.windows].find(w => w && !w.private && !w.popup) ?? this.openWindow({ empty: true }); }
  pushAll() { for (const w of this.windows) w.push(); }

  // Windows -------------------------------------------------------------------------------------------------------------
  openWindow(o: { private?: boolean; popup?: BrowserWindowConstructorOptions; url?: string; empty?: boolean; id?: number; saved?: WinSaved }) {
    const id = o.id ?? Math.max(0, ...[...this.windows].map(w => w.id), this.store.one<{ n: number | null }>('select max(id) n from windows')?.n ?? 0) + 1;
    const near = this.front?.base.getNormalBounds();
    const win = new Win(this, id, { private: o.private, popup: o.popup, saved: o.saved ?? (near && !this.front!.popup ? { ...near, x: near.x + 28, y: near.y + 28 } : {}) });
    this.windows.add(win); this.last = win;
    if (o.popup) win.add({ adopt: o.popup });
    else if (!o.empty) win.add(o.url ? { url: o.url } : {});
    return win;
  }
  /** Open what was open. */
  restore() {
    const rows = this.store.all<{ id: number; data: string }>('select * from windows order by id'), fresh = this.store.settings.startup === 'new';
    for (const row of rows) {
      const all = this.store.all<{ id: number; data: string }>('select id, data from tabs where win=? order by pos', row.id).map(t => ({ id: t.id, saved: JSON.parse(t.data) as Saved })), tabs = all.filter(t => (!fresh || t.saved.pinned) && (t.saved.entries?.length || t.saved.inner));
      if (fresh) this.closedTabs.session(JSON.parse(row.data) as WinSaved, all.filter(t => !tabs.includes(t)));
      if (fresh) for (const t of this.store.all<{ id: number }>('select id from tabs where win=?', row.id)) if (!tabs.some(k => k.id === t.id)) this.store.run('delete from tabs where id=?', t.id);
      if (!tabs.length) { this.store.run('delete from windows where id=?', row.id); continue; }
      const saved = JSON.parse(row.data) as WinSaved, win = this.openWindow({ empty: true, id: row.id, saved });
      win.fill(tabs.map(t => ({ ...t, was: t.id })), saved, !fresh);
      if (fresh) win.add();
    }
    if (!this.windows.size) this.openWindow({});
    this.face.firstStart();
    this.store.run('delete from tabs where win not in (select id from windows)');
  }
  /** The last window that is written down: what is in it comes back, whatever private windows and pop-ups are still open. */
  lastNormal(win: Win) { return !win.private && !win.popup && ![...this.windows].some(w => w !== win && !w.private && !w.popup); }
  windowClosed(win: Win) {
    this.windows.delete(win);
    if (this.last === win) this.last = null;
    if (!win.keep && !win.private) { this.store.run('delete from windows where id=?', win.id); this.store.run('delete from tabs where win=?', win.id); }
    if (win.private && ![...this.windows].some(w => w.private)) { this.page.endSecret(); void this.sites.endSecret(); }
    if (!this.windows.size) app.quit();
  }
  mayCutDownloads() {
    return !this.downloads.running() || dialog.showMessageBoxSync(this.front!.base, { message: `${this.downloads.running()} download${this.downloads.running() > 1 ? 's are' : ' is'} still going. Quit anyway?`, buttons: ['Quit', 'Keep going'], defaultId: 1, cancelId: 1 }) === 0;
  }
  async quit() {
    if (!this.mayCutDownloads()) return;
    for (const w of [...this.windows]) if (!await w.leave()) return;
    app.quit(); // main.ts writes everything down first
  }
  reopen() { this.closedTabs.reopen(); }
  duplicate(tab: Tab) { tab.win.add({ saved: { ...structuredClone(tab.save()), pinned: false }, index: tab.win.tabs.indexOf(tab) + 1 }); }
  /** One of Kudzu's own pages: go to its tab if it is open. */
  inner(win: Win, page: Inner) {
    if (win.popup) win = this.normal;
    win.setOverlay(null);
    const open = win.tabs.find(t => t.inner === page);
    if (open) win.show(open); else if (win.active?.inner === 'start' && !win.active.view) win.active.goInner(page); else win.add({ inner: page, opener: win.active });
  }

  // Every second ----------------------------------------------------------------------------------------------------------
  #tick() {
    const now = Date.now(), { settings } = this.store;
    if (settings.sleep) for (const t of this.tabs()) if (t.awake && !t.win.shows(t) && !t.dirty && !t.offer && !t.asks.length && !t.audible && !t.loading && !t.copy && now - t.usedAt > settings.sleep * 60_000 && !t.wc?.isDevToolsOpened()) t.sleep();
    const win = this.front, tab = win?.active;
    if (!win || !tab?.wc || tab.inner || tab.error || tab.copy) return;
    tab.usedAt = now; const beside = win.half(tab); if (beside) beside.usedAt = now;
    if (win.private || win.overlay || (!win.base.isFocused() && !process.env.KUDZU_TEST) || powerMonitor.getSystemIdleTime() > 90) return;
    if (this.#spent && (this.#spent.site !== tab.site || this.#spent.node !== tab.node || this.#spent.ms >= 10_000)) this.spent();
    (this.#spent ??= { site: tab.site, node: tab.node, ms: 0 }).ms += 1000;
    if (!tab.read && !tab.loading && now - tab.arrivedAt >= this.readMs) { tab.read = true; void this.memory.remember(tab); }
  }
  #spent: { site: string; node: number | null; ms: number } | null = null;
  /** Write down the time spent on the page in front. */
  spent() {
    if (!this.#spent) return;
    const { site, node, ms } = this.#spent;
    this.#spent = null;
    this.store.run('update sites set dwell = dwell + ?, last_at = ? where site=?', ms, Date.now(), site);
    if (node) this.store.run('update nodes set dwell = dwell + ? where id=?', ms, node);
  }
  set<K extends keyof Settings>(key: K, value: Settings[K]) {
    this.store.set(key, value);
    if (key === 'theme') nativeTheme.themeSource = this.store.settings.theme;
    if (key === 'spellcheck') for (const s of [this.sites.main, this.sites.secret]) s.setSpellCheckerEnabled(this.store.settings.spellcheck);
    if (key === 'webrtc') for (const t of this.tabs()) t.wc?.setWebRTCIPHandlingPolicy(this.store.settings.webrtc ? 'default_public_interface_only' : 'default');
    if (key === 'dns') this.#dns();
    void this.sites.tellGuard();
    if (key === 'darkPages') this.page.darkenAll();
    if (key === 'forget' && value) void this.sites.sweep();
    this.face.changed(key);
    for (const w of this.windows) { w.layout(); w.push(); }
  }
  #dns() {
    const server = DNS[this.store.settings.dns];
    app.configureHostResolver({ enableBuiltInResolver: true, secureDnsMode: server ? 'secure' : 'automatic', secureDnsServers: server ? [server.url] : [] });
  }

  // Edits to sites: plain CSS files ------------------------------------------------------------------------------------
  #modFile(site: string) { return join(this.dir, 'mods', site.replace(/[^a-z0-9.-]/gi, '_') + '.css'); }
  modCount(site: string) { try { return site ? (readFileSync(this.#modFile(site), 'utf8').match(/\{/g) ?? []).length : 0; } catch { return 0; } }
  async applyMods(wc: WebContents) {
    const css = await readFile(this.#modFile(siteOf(wc.getURL()) || '-'), 'utf8').catch(() => '');
    if (css && !wc.isDestroyed()) await wc.insertCSS(css, { cssOrigin: 'user' });
  }
  async removeForGood(tab: Tab, selector: string) {
    if (!tab.site || !selector || /[{};@]|\/\*|\*\//.test(selector)) return;
    await mkdir(join(this.dir, 'mods'), { recursive: true });
    const rule = `${selector} { display: none !important }\n`;
    await appendFile(this.#modFile(tab.site), rule);
    await tab.wc?.insertCSS(rule, { cssOrigin: 'user' });
    tab.win.push();
  }
  async forget(win: Win, site: string) {
    const count = this.store.one<{ n: number }>('select count(*) n from pages where site=?', site)!.n, logins = this.vault.list().filter(l => siteOf(l.origin) === site), passkeys = this.vault.passkeys().filter(p => siteOf(`https://${p.rp}`) === site);
    const { response } = await dialog.showMessageBox(win.base, { type: 'warning', message: `Forget ${site} completely?`, buttons: ['Forget it', 'Cancel'], defaultId: 1, cancelId: 1,
      detail: `Closes its tabs and removes its history, ${count} remembered page${count === 1 ? '' : 's'}, ${logins.length} saved login${logins.length === 1 ? '' : 's'}${passkeys.length ? `, ${passkeys.length} passkey${passkeys.length === 1 ? '' : 's'}` : ''}, your edits to it and everything it stored. Bookmarks stay. This cannot be undone.` });
    if (response !== 0) return;
    for (const t of [...this.tabs()]) if (t.site === site) { t.sleep(); t.win.drop(t); }
    this.closedTabs.forgetSite(site);
    this.sites.keep(site, false);
    await this.sites.wipe(site);
    for (const p of this.store.all<{ id: number }>('select id from pages where site=?', site)) await this.memory.remove(p.id);
    for (const l of logins) this.vault.remove(l.id);
    for (const p of passkeys) this.vault.removePasskey(p.id);
    await rm(this.#modFile(site), { force: true });
    this.page.forget(site);
    for (const n of this.store.all<{ id: number; parent: number | null }>('select id, parent from nodes where site=? order by id desc', site)) { // pages after it hang on to the page before it
      this.store.run('update nodes set parent=? where parent=?', n.parent, n.id);
      this.store.run('delete from nodes where id=?', n.id);
    }
    for (const t of ['visits', 'sites']) this.store.run(`delete from ${t} where site=?`, site);
    this.store.run("delete from icons where origin like '%//' || ? or origin like '%.' || ?", site, site);
    this.face.forget(site);
    void this.sites.tellGuard();
    this.pushAll();
  }
  async clear(o: { hours: number; history?: boolean; cookies?: boolean; kept?: boolean; cache?: boolean; pages?: boolean; downloads?: boolean }) {
    const since = o.hours ? Date.now() - o.hours * 36e5 : 0, { store } = this;
    if (o.history) store.tx(() => {
      store.run('delete from visits where at >= ?', since);
      store.run('delete from sites where not kept and remember is null and shield and not exists(select 1 from visits v where v.site = sites.site)');
      store.run('delete from trails where closed_at >= ?', since);
      if (!since) store.run('delete from icons where not exists(select 1 from bookmarks b where instr(b.url, icons.origin) = 1)');
      this.closedTabs.clear(since);
      this.face.forget(null, since);
    });
    if (o.history) forgetDamaged(store.db.location()!);
    if (o.pages) for (const p of store.all<{ id: number }>('select id from pages where at >= ?', since)) await this.memory.remove(p.id);
    if (o.downloads) this.downloads.clear();
    if (o.cache) await this.sites.main.clearCache();
    if (o.cookies) {
      const kept = o.kept ? [] : store.all<{ site: string }>('select site from sites where kept').flatMap(({ site }) => [`https://${site}`, `http://${site}`, ...store.all<{ origin: string }>('select origin from origins where site=?', site).map(r => r.origin)]);
      const extensions = this.extensions?.list(null).map(e => `chrome-extension://${e.id}`) ?? [];
      await this.sites.main.clearData({ excludeOrigins: [...kept, ...extensions], dataTypes: ['backgroundFetch', 'cookies', 'fileSystems', 'indexedDB', 'localStorage', 'serviceWorkers', 'webSQL'] });
    }
    this.pushAll();
  }

  // Bookmarks -------------------------------------------------------------------------------------------------------------
  star(win: Win, tab = win.active) {
    if (!tab || !isWeb(tab.url) || tab.inner) return;
    const had = this.store.one<{ id: number }>('select id from bookmarks where url=?', tab.url);
    if (!had) this.store.addBookmark(BAR, tab.title || tab.url, tab.url);
    this.pushAll();
    if (tab === win.active) win.setOverlay('star');
  }
  starAll(win: Win, tabs = win.tabs) {
    const folder = this.store.addBookmark(BAR, `Tabs of ${new Date().toLocaleDateString(undefined, { dateStyle: 'medium' })}`, null);
    for (const t of tabs) if (isWeb(t.url)) this.store.addBookmark(folder, t.title || t.url, t.url);
    this.pushAll();
  }
  removeBookmark(id: number) { if (id > 2) this.store.run('delete from bookmarks where id=?', id); this.pushAll(); }
  async editBookmark(win: Win, id: number) {
    const b = this.store.bookmarks().find(b => b.id === id);
    if (!b) return;
    const v = await win.askFor({ title: b.url ? 'Edit bookmark' : 'Rename folder', text: '', ok: 'Save', fields: [{ name: 'title', label: 'Name', value: b.title }, ...(b.url ? [{ name: 'url', label: 'Address', value: b.url }] : [])] });
    if (v) this.setBookmark(id, { title: v.title, url: v.url });
  }
  async newFolder(win: Win, parent: number) {
    const v = await win.askFor({ title: 'New folder', text: '', ok: 'Create', fields: [{ name: 'title', label: 'Name', value: '' }] });
    if (v?.title.trim()) this.store.addBookmark(parent, v.title.trim(), null);
    this.pushAll();
  }
  setBookmark(id: number, v: { title?: string; url?: string; parent?: number; before?: number | null }) {
    if (id <= 2) return;
    if (v.title !== undefined) this.store.run('update bookmarks set title=? where id=?', v.title.trim(), id);
    if (v.url !== undefined) { const url = asUrl(v.url); if (url) this.store.run('update bookmarks set url=? where id=? and url is not null', url, id); }
    if (v.parent !== undefined) {
      for (let p: number | null = v.parent; p; p = this.store.one<{ parent: number | null }>('select parent from bookmarks where id=?', p)?.parent ?? null) if (p === id) return; // not into itself
      const list = this.store.all<{ id: number }>('select id from bookmarks where parent=? and id<>? order by pos', v.parent, id).map(r => r.id), at = v.before ? list.indexOf(v.before) : -1;
      list.splice(at < 0 ? list.length : at, 0, id);
      this.store.tx(() => { this.store.run('update bookmarks set parent=? where id=?', v.parent!, id); list.forEach((b, i) => this.store.run('update bookmarks set pos=? where id=?', i + 1, b)); });
    }
    this.pushAll();
  }

  // Saving pages ----------------------------------------------------------------------------------------------------------
  async #saveTo(tab: Tab, ext: string) {
    const name = (tab.title || tab.site || 'page').replace(/[/\\:*?"<>|\x00-\x1f]+/g, ' ').trim().slice(0, 100);
    return (await dialog.showSaveDialog(tab.win.base, { defaultPath: join(this.downloads.folder(), `${name}.${ext}`) })).filePath || null;
  }
  /** A PDF is saved as it is. */
  #saveIt(tab: Tab) { this.downloads.askFor(tab.url); tab.wc!.downloadURL(tab.url); }
  async savePage(tab: Tab) { if (!tab.wc || tab.inner) return; if (this.page.pdf(tab)) return this.#saveIt(tab); const to = await this.#saveTo(tab, 'html'); if (to) await tab.wc?.savePage(to, 'HTMLComplete'); }
  async savePdf(tab: Tab) { if (!tab.wc) return; if (this.page.pdf(tab)) return this.#saveIt(tab); const to = await this.#saveTo(tab, 'pdf'); if (to && tab.wc) await writeFile(to, await tab.wc.printToPDF({ printBackground: true })); }

  // Trails ----------------------------------------------------------------------------------------------------------------
  /** Go to a page on a trail: its open tab, a step of this tab's history, or a new tab growing from there. */
  revive(win: Win, nodeId: number) {
    if (win.private) win = this.normal; // a trail is written down
    const node = this.store.node(nodeId);
    if (!node) return;
    const open = [...this.tabs()].find(t => t.node === nodeId);
    if (open) { open.win.show(open); return open.win.base.focus(); }
    const at = win.active?.trail === node.trail ? win.active.way.indexOf(nodeId) : -1;
    if (at >= 0) return win.active!.stepTo(at);
    this.store.run('update trails set closed_at=null where id=?', node.trail);
    const way = [];
    for (let n: typeof node | undefined = node; n; n = n.parent ? this.store.node(n.parent) : undefined) way.unshift(n);
    win.add({ saved: { entries: way.map(n => ({ url: n.url, title: n.title })), index: way.length - 1, trail: node.trail, way: way.map(n => n.id) } });
  }
  openTrail(win: Win, id: number) {
    const open = [...this.tabs()].filter(t => t.trail === id).sort((a, b) => b.usedAt - a.usedAt)[0];
    if (open) return open.win.show(open);
    const node = this.store.nodes(id).at(-1);
    if (node) this.revive(win, node.id);
  }

  // Talking to the interface --------------------------------------------------------------------------------------------
  #listen() {
    const from = (e: Electron.IpcMainEvent) => {
      const tab = this.byContents.get(e.sender.id);
      return tab && !tab.copy && e.senderFrame === e.sender.mainFrame ? tab : null;
    };
    ipcMain.on('dirty', e => { const tab = from(e); if (tab) tab.dirty = true; });
    ipcMain.on('pointed', (e, selector) => { const tab = from(e); if (tab) tab.pointed = typeof selector === 'string' ? selector.slice(0, 500) : ''; });
    ipcMain.on('prompt', (e, text: unknown, value: unknown) => { // the page waits for this answer, as window.prompt does
      const tab = this.byContents.get(e.sender.id);
      if (!tab || tab !== tab.win.active || tab.win.dialog) { e.returnValue = null; return; }
      void tab.win.askFor({ title: `${e.senderFrame && isWeb(e.senderFrame.url) ? hostName(e.senderFrame.url) : 'The page'} asks`, text: String(text ?? '').slice(0, 2000), ok: 'OK', fields: [{ name: 'v', label: '', value: String(value ?? '').slice(0, 2000) }] }, tab).then(v => { e.returnValue = v?.v ?? null; });
    });
    ipcMain.handle('act', (e, name: string, ...args: unknown[]) => {
      const win = [...this.windows].find(w => w.ui.webContents === e.sender);
      if (!win) throw new Error('not yours');
      return this.act(win, name, args);
    });
    app.on('certificate-error', (e, wc, url, _error, cert, cb, isMain) => { e.preventDefault(); cb(this.sites.certificate(wc, url, cert.fingerprint, isMain)); });
    app.on('login', (e, wc, details, info, cb) => {
      const tab = wc && this.byContents.get(wc.id);
      if (!tab) return;
      e.preventDefault();
      // Only for the page you are going to, or its own site: a picture from elsewhere has no business asking.
      if (!info.isProxy && !tab.owns(details.url)) return cb();
      void tab.inFront({ title: `Sign in to ${hostName(`http://${info.host}`)}`, text: info.realm ? `It says: ${info.realm}` : '', ok: 'Sign in', fields: [{ name: 'user', label: 'Name', value: '' }, { name: 'pass', label: 'Password', value: '', secret: true }] })
        .then(v => { if (v) cb(v.user, v.pass); else cb(); });
    });
  }
  async act(win: Win, name: string, a: any[]): Promise<unknown> {
    const tab = win.active, { store } = this, by = (id: number) => [...this.tabs()].find(t => t.id === id);
    switch (name) {
      // tabs
      case 'visit': { win.visit(a[0], !!a[1]); return; }
      case 'new': win.clearOver(); win.add(); return;
      case 'show': { const t = by(a[0]); win.clearOver(); if (t) { t.win.show(t); if (t.win !== win) { t.win.base.show(); t.win.base.focus(); } } return; }
      case 'close': { const t = a.length ? by(a[0]) : tab; return t?.win.closeTabs(a.length ? [t] : win.picked()); }
      case 'move': { const t = by(a[0]); if (t?.win === win) win.move(t, by(a[1]) ?? null, a[2], a[3]); return; }
      case 'group': { const t = by(a[0]); if (t?.win === win) win.group(t, a[1]); return; }
      case 'fold': { const g = win.groups.find(g => g.id === a[0]); if (g) { g.folded = !g.folded; win.saveSoon(); win.push(); } return; }
      case 'mute': { const t = by(a[0]), on = !t?.muted; for (const x of t?.win.picked(t) ?? []) x.mute(on); return; }
      case 'menu': return this.menus.main(win);
      case 'tabMenu': { const t = by(a[0]); if (t) this.menus.tab(t); return; }
      case 'groupMenu': return this.menus.group(win, a[0]);
      case 'bookmarkMenu': return this.menus.bookmark(win, a[0]);
      case 'folderMenu': return this.menus.folder(win, a[0]);
      case 'historyMenu': return this.menus.history(win, a[0]);
      case 'reopen': return this.reopen();
      case 'back': return tab?.step(-1);
      case 'forward': return tab?.step(1);
      case 'reload': return tab?.reload(!!a[0]);
      case 'stop': return tab?.stop();
      case 'overlay': return win.setOverlay(a[0]);
      case 'inner': if (a[0] in INNER) this.inner(win, a[0]); return;
      case 'side': if (typeof a[0] === 'number') this.set('side', Math.max(180, Math.min(480, Math.round(a[0])))); else win.toggleSide(); return;
      case 'find': if (a[0]) this.lastFind = a[0]; return win.find(a[0], a[1]);
      case 'answer': return win.asker?.answer(!!a[0]);
      case 'dialog': return win.answerDialog(a[0]);
      case 'anyway': if (tab?.badCertificate) { this.sites.badCertificates.add(tab.badCertificate); tab.reload(); } return;
      case 'popups': if (tab) { this.sites.allow(new URL(tab.url).origin, 'popups', true, win.private); tab.popupsBlocked = 0; tab.reload(); } return;
      // finding things
      case 'ask': { const theirs = a[1] === 'omni' && !a[2] && !win.private && this.extensions?.omnibox(String(a[0])); return theirs || this.face.omni.ask(win, String(a[0]), a[1], a[2]); }
      case 'suggest': return this.face.omni.suggest(win, String(a[0]));
      case 'search': win.visit(searchUrl(a[0], store.settings), !!a[1]); return;
      case 'sites': return win.private ? [] : store.sites();
      case 'history': return store.history(a[0] ?? '', a[1] ?? Date.now() + DAY, 200);
      case 'removeVisits': for (const id of a[0] as number[]) { const v = store.one<{ url: string; site: string }>('select url, site from visits where id=?', id); store.run('delete from visits where id=?', id); if (v) this.closedTabs.forget(u => u === v.url); if (v) store.run('delete from sites where site=? and not kept and not exists(select 1 from visits where site=?)', v.site, v.site); } return;
      case 'clear': win.setOverlay(null); return this.clear(a[0]);
      case 'copy': { win.setOverlay(null); const id = a[0] as number, page = this.memory.page(id); if (!page) return; if (!this.memory.hasCopy(id)) { win.visit(page.url, !!a[1]); return; } win.add({ opener: tab, saved: {} }).goCopy(id); return; }
      // the site
      case 'keep': if (tab?.site && !win.private) { this.sites.keep(tab.site, !!a[0]); this.pushAll(); } return;
      case 'forget': win.setOverlay(null); return tab?.site ? this.forget(win, tab.site) : undefined;
      case 'remember': if (tab?.site && !win.private) { store.run('update sites set remember=? where site=?', a[0] ? 1 : 0, tab.site); tab.read = false; win.push(); } return;
      case 'shield': if (tab?.site) { this.sites.setShield(tab.site, !!a[0], win.private); tab.reload(); } return;
      case 'allow': if (tab) { this.sites.allow(new URL(tab.url).origin, a[0], !!a[1], win.private); win.push(); } return;
      case 'editMods': if (tab?.site) await shell.openPath(this.#modFile(tab.site)); return;
      case 'offer': { const t = win.asker; return t ? this.filler.answer(win, t, a[0]) : undefined; }
      // passwords
      case 'fill': return tab ? this.filler.fillFromBar(tab, a[0]) : undefined;
      // bookmarks
      case 'star': return this.star(win);
      case 'bookmarks': return store.bookmarks();
      case 'setBookmark': return this.setBookmark(a[0], a[1]);
      case 'editBookmark': return this.editBookmark(win, a[0]);
      case 'removeBookmark': return this.removeBookmark(a[0]);
      case 'newFolder': return this.newFolder(win, a[0] ?? BAR);
      case 'exportBookmarks': { const { filePath } = await dialog.showSaveDialog(win.base, { defaultPath: 'bookmarks.html' }); if (filePath) await writeFile(filePath, bookmarksHtml(store)); return; }
      case 'importBookmarks': { const { filePaths } = await dialog.showOpenDialog(win.base, { filters: [{ name: 'Bookmarks', extensions: ['html', 'htm'] }] }); if (!filePaths[0]) return null; const n = importBookmarks(store, parseBookmarksHtml(await readFile(filePaths[0], 'utf8'))); this.pushAll(); return n; }
      case 'browsers': return browsers();
      case 'importFrom': { const b = browsers().find(b => b.path === a[0]); if (!b) return null; const got = importFrom(store, b.path); this.pushAll(); return got; }
      // downloads and settings
      case 'downloads': return this.downloads.list(win.private);
      case 'download': { const again = await this.downloads.act(a[0], a[1]); if (again) tab?.wc?.downloadURL(again); return; }
      case 'clearDownloads': return this.downloads.clear();
      case 'set': return this.set(a[0], a[1]);
      case 'downloadFolder': { const { filePaths } = await dialog.showOpenDialog(win.base, { properties: ['openDirectory', 'createDirectory'], defaultPath: this.downloads.folder() }); if (filePaths[0]) this.set('downloads', filePaths[0]); return; }
      case 'about': return { folder: this.downloads.folder(), version: app.getVersion(), chromium: process.versions.chrome, electron: process.versions.electron, filters: !!this.shield.engine, profile: this.dir };
      // trails
      case 'track': return tab?.track();
      case 'untrack': for (const t of [...this.tabs()]) if (t.trail === a[0]) t.untrack(); store.run('delete from trails where id=?', a[0]); return;
      case 'closeTrail': for (const t of [...this.tabs()]) if (t.trail === a[0]) t.close(); return;
      case 'revive': win.setOverlay(null); return this.revive(win, a[0]);
      case 'trail': win.setOverlay(null); return this.openTrail(win, a[0]);
    }
    if (name.startsWith('face:')) return this.face.act(win, name.slice(5), a);
    if (name.startsWith('tabs:')) return stripAct(this, win, name.slice(5), a);
    if (name.startsWith('vault:')) return vaultAct(this, win, name.slice(6), a);
    if (name.startsWith('ext:')) return this.extensions?.act(name.slice(4), a, tab);
    if (name.startsWith('page:')) return this.page.act(win, name.slice(5), a);
  }
  /** Passwords leave the clipboard again after half a minute. */
  copySecret(text: string) { clipboard.writeText(text); this.#copied = text; setTimeout(() => { if (this.#copied === text) void this.clearSecret(); }, 30_000); }
  #copied = '';
  async clearSecret() { const text = this.#copied; this.#copied = ''; if (text && await clipboard.readText() === text) clipboard.clear(); }
}
/** Twenty characters that nobody confuses, with one of each kind that sites insist on. */
export function strongPassword(most = 20) {
  const kinds = ['abcdefghijkmnpqrstuvwxyz', 'ABCDEFGHJKLMNPQRSTUVWXYZ', '23456789', '-_.!*'], pick = (s: string) => s[randomInt(s.length)];
  const out = [...kinds.map(pick), ...Array.from({ length: Math.min(20, most) - 4 }, () => pick(kinds.join('')))];
  for (let i = out.length - 1; i > 0; i--) { const j = randomInt(i + 1); [out[i], out[j]] = [out[j], out[i]]; }
  return out.join('');
}
