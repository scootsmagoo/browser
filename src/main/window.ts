import { BaseWindow, WebContentsView, app, nativeTheme, type BrowserWindowConstructorOptions, type Input, type WebContents } from 'electron';
import type { Kudzu } from './kudzu.ts';
import { Tab, type Saved } from './tab.ts';
import { asUrl, isWeb } from '../shared/site.ts';
import type { Current, DialogInfo, GroupInfo, Inner, State } from '../shared/types.ts';

export const TOP = 48, MARKS = 34, NOTICE = 52;
const HEADLESS = app.commandLine.getSwitchValue('ozone-platform') === 'headless'; // Electron 45 crashes drawing window buttons there
type Adopted = BrowserWindowConstructorOptions & { webContents?: WebContents };
export interface WinSaved { x?: number; y?: number; width?: number; height?: number; max?: boolean; side?: boolean; groups?: GroupInfo[]; active?: number }

/** One window: the interface below, the active tab's page over it. While something is open over the page they trade places. */
export class Win {
  k: Kudzu; id: number; private: boolean; popup: boolean;
  base: BaseWindow; ui: WebContentsView;
  tabs: Tab[] = []; groups: GroupInfo[] = []; active: Tab | null = null;
  overlay: string | null = null; dialog: (DialogInfo & { tab: Tab | null; done: (values: Record<string, string> | null) => void }) | null = null;
  finding = false; fullscreen = false; sideShown = true;
  lastPopover = { id: '', at: 0 };
  popover: { view: WebContentsView; id: string; width: number; height: number } | null = null;
  #pageFull = false; #dirty = false; #soon: NodeJS.Timeout | null = null; #save: NodeJS.Timeout | null = null; #dirtyTabs = new Set<Tab>(); closing = false;
  /** Closing, but its tabs stay written down for the next start. */
  keep = false;
  /** While pages are asked whether they can be left: called with true when one wants you to stay. */
  leaving: ((stay: boolean) => void) | null = null; #asking = false;

  constructor(k: Kudzu, id: number, o: { private?: boolean; popup?: Adopted; saved?: WinSaved }) {
    this.k = k; this.id = id; this.private = !!o.private; this.popup = !!o.popup;
    const s = o.saved ?? {};
    this.groups = s.groups ?? []; this.sideShown = s.side ?? true;
    const size = o.popup ? { width: Math.max(360, o.popup.width ?? 520), height: Math.max(320, (o.popup.height ?? 640) + TOP) } : { width: s.width ?? 1440, height: s.height ?? 920 };
    this.base = new BaseWindow({ ...size, ...(s.x !== undefined ? { x: s.x, y: s.y } : {}), minWidth: this.popup ? 320 : 640, minHeight: 320, title: 'Kudzu', backgroundColor: this.#ground(),
      titleBarStyle: 'hidden', ...(HEADLESS ? {} : { titleBarOverlay: this.#titleBar() }) });
    this.ui = new WebContentsView({ webPreferences: { preload: k.uiPreload, sandbox: true } });
    this.ui.setBackgroundColor('#00000000');
    this.root.addChildView(this.ui);
    const wc = this.ui.webContents;
    wc.on('before-input-event', (e, input) => { if (this.shortcut(input)) e.preventDefault(); });
    wc.on('input-event', (_e, input) => {
      const button = (input as Electron.MouseInputEvent).button as string;
      if (input.type === 'mouseUp' && (button === 'back' || button === 'forward')) this.active?.step(button === 'back' ? -1 : 1);
    });
    wc.on('will-navigate', e => e.preventDefault());
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.on('context-menu', (_e, p) => { if (p.isEditable) k.menus.field(this); });
    void wc.loadFile(k.uiFile);
    wc.on('did-finish-load', () => this.push());
    for (const e of ['resize', 'maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen'] as const) this.base.on(e as 'resize', () => { this.fullscreen = this.base.isFullScreen(); this.layout(); this.saveSoon(); });
    this.base.on('move', () => this.saveSoon());
    this.base.on('focus', () => { k.last = this; if (this.active?.wc && !this.private) k.extensions?.tabSelected(this.active.wc); });
    this.base.on('close', e => { if (!this.closing) { e.preventDefault(); this.close(); } });
    if (s.max) this.base.maximize();
    this.layout();
  }
  get root() { return this.base.contentView; }
  #ground() { return this.private ? '#241c2b' : nativeTheme.shouldUseDarkColors ? '#17211f' : '#c9d6cf'; }
  #titleBar() { return { color: this.#ground(), symbolColor: this.private || nativeTheme.shouldUseDarkColors ? '#dce7dc' : '#1b3029', height: TOP - 1 }; }
  retheme() { if (!HEADLESS) this.base.setTitleBarOverlay(this.#titleBar()); this.base.setBackgroundColor(this.#ground()); }

  // Tabs ----------------------------------------------------------------------------------------------------------------
  add(o: { url?: string; bare?: boolean; inner?: Inner; opener?: Tab | null; show?: boolean; adopt?: Adopted; saved?: Saved; index?: number; id?: number; referrer?: string } = {}): Tab {
    const tab = new Tab(this.k, this, o.id ?? this.k.newTabId(this.private || this.popup), o.saved ?? (o.url || o.adopt ? {} : { inner: o.inner ?? 'start' }));
    let at = o.index ?? this.tabs.length;
    if (o.opener && o.opener.win === this) {
      // Beside the page it came from, after others opened from there; and in the same company.
      tab.opener = o.opener;
      at = this.tabs.indexOf(o.opener) + 1;
      while (this.tabs[at]?.opener === o.opener) at++;
      tab.group = o.opener.group;
      if (o.opener.trail !== null) { tab.trail = o.opener.trail; tab.base = o.opener.node; }
    }
    if (!tab.pinned) at = Math.max(at, this.tabs.filter(t => t.pinned).length);
    this.tabs.splice(at, 0, tab);
    if (o.adopt) tab.adopt(o.adopt);
    if (o.url) tab.go(o.url, o.referrer, o.bare);
    if (o.show !== false) this.show(tab);
    this.saveOrder(); this.push();
    return tab;
  }
  open(url: string, o: { opener?: Tab | null; show?: boolean } = {}) { return this.add({ url, ...o, referrer: o.opener?.url && isWeb(o.opener.url) ? new URL(o.opener.url).origin + '/' : undefined }); }
  show(tab: Tab) {
    if (this.finding && this.active !== tab) this.find(null);
    // Going to look at another tab by hand breaks the tie: closing it then goes to its neighbour, not back to its opener.
    if (this.active && this.active !== tab && tab.opener !== this.active) for (const t of this.tabs) if (t.opener === tab.opener) t.opener = null;
    const d = this.dialog;
    if (d?.tab && d.tab !== tab) { // it belongs to the page that asked, and waits there
      this.dialog = null; this.overlay = null;
      d.tab.waiting.unshift(now => { if (now) void this.askFor(d, d.tab).then(d.done); else d.done(null); });
    }
    this.active = tab;
    tab.usedAt = Date.now();
    if (!tab.inner) tab.wake();
    this.closePopover();
    this.layout(); this.focus(); this.saveTab(tab); this.push();
    if (tab.wc && !this.private) this.k.extensions?.tabSelected(tab.wc);
    this.nextAsk();
  }
  /** The tab is gone: tidy up after it and show the next one. */
  drop(tab: Tab) {
    const at = this.tabs.indexOf(tab);
    if (this.leaving) return this.leaving(false); // its page let go: from here on it sleeps
    if (at < 0 || this.keep) return; // the page goes, the tab stays written down
    if (!this.private && !this.popup && (tab.entries.length || tab.trail !== null) && tab.copy === null) this.k.closed.push({ win: this.id, index: at, saved: tab.save() });
    for (const a of tab.asks.splice(0)) a.done(false);
    for (const w of tab.waiting.splice(0)) w(false);
    if (this.dialog?.tab === tab) this.answerDialog(null);
    const order = this.order(), next = order[order.indexOf(tab) + 1], prev = order[order.indexOf(tab) - 1];
    const sibling = tab.opener && this.tabs.find(t => t !== tab && t.opener === tab.opener && this.tabs.indexOf(t) > at);
    this.tabs.splice(at, 1);
    for (const t of this.tabs) if (t.opener === tab) t.opener = tab.opener;
    if (tab.trail !== null && ![...this.k.tabs()].some(t => t.trail === tab.trail)) this.k.store.run('update trails set closed_at=? where id=?', Date.now(), tab.trail);
    if (!this.private) { this.k.store.run('delete from tabs where id=?', tab.id); this.k.sites.release([...tab.been, ...tab.hops]); }
    this.groups = this.groups.filter(g => this.tabs.some(t => t.group === g.id));
    if (this.closing) return;
    if (!this.tabs.length) return this.close();
    if (this.active === tab) { this.active = null; this.show(sibling || (tab.opener && this.tabs.includes(tab.opener) ? tab.opener : next ?? prev ?? this.tabs[0])); }
    this.saveOrder(); this.push();
  }
  close() {
    if (this.closing || this.#asking) return;
    if (this.k.quitting || !this.tabs.length) return this.#end();
    if (this.k.windows.size === 1 && !this.k.mayCutDownloads()) return;
    if (!this.tabs.some(t => t.dirty && t.wc)) return this.#end();
    void this.leave().then(yes => { if (yes && !this.closing) this.#end(); });
  }
  /** Pages with something half-written get to ask first. Those that let go sleep from then on, so that nothing is lost when a later one says stay. */
  async leave() {
    if (this.#asking) return false;
    this.#asking = true;
    try {
      for (const t of this.tabs.filter(t => t.dirty && t.wc)) {
        // A page that neither goes nor asks is stuck. While it asks, nothing here moves on, this clock included.
        const stay = await new Promise<boolean>(answer => { const timer = setTimeout(answer, 5000, false); this.leaving = stay => { clearTimeout(timer); answer(stay); }; t.close(); });
        this.leaving = null;
        if (stay) return false;
        t.sleep();
      }
      return true;
    } finally { this.leaving = null; this.#asking = false; }
  }
  #end() {
    this.closing = true;
    this.keep = this.k.quitting || this.k.lastNormal(this);
    this.flush(true);
    if (this.keep) for (const t of this.tabs) for (const site of t.been) this.k.parked.add(site);
    for (const t of [...this.tabs]) { t.wc?.close(); this.drop(t); }
    this.closePopover();
    this.ui.webContents.close();
    this.base.destroy();
    this.k.windowClosed(this);
  }
  /** As the sidebar has them: pinned, then the others, then those on trails. */
  order() { const rank = (t: Tab) => t.trail !== null ? 2 : t.pinned ? 0 : 1; return [...this.tabs].sort((a, b) => rank(a) - rank(b) || (a.trail ?? 0) - (b.trail ?? 0)); }
  /** Put a tab before another one (null: last), in a group or out of it. */
  move(tab: Tab, before: Tab | null, group: number | null, pinned = tab.pinned) {
    if (before === tab) return;
    this.tabs.splice(this.tabs.indexOf(tab), 1);
    tab.pinned = pinned; tab.group = pinned ? null : group;
    this.tabs.splice(before ? this.tabs.indexOf(before) : this.tabs.length, 0, tab);
    this.tabs = [...this.tabs.filter(t => t.pinned), ...this.tabs.filter(t => !t.pinned)];
    this.#gather();
    this.saveOrder(); this.saveTab(tab); this.push();
  }
  /** Tabs of one group stand together, where the first of them is. */
  #gather() {
    const out: Tab[] = [], done = new Set<number>();
    for (const t of this.tabs) {
      if (t.group === null) out.push(t);
      else if (!done.has(t.group)) { done.add(t.group); out.push(...this.tabs.filter(o => o.group === t.group)); }
    }
    this.tabs = out;
    this.groups = this.groups.filter(g => done.has(g.id));
  }
  group(tab: Tab, id: number | null) {
    if (id === -1) { id = Math.max(0, ...this.groups.map(g => g.id)) + 1; this.groups.push({ id, name: '', colour: ['creek', 'gold', 'clay', 'bloom', 'leaf', 'slate'][(id - 1) % 6], folded: false }); }
    tab.group = id; tab.pinned = false;
    if (tab.trail !== null) tab.untrack();
    this.#gather(); this.saveOrder(); this.saveTab(tab); this.push();
    return id;
  }
  /** Take a tab from another window as it is, page and all. */
  take(tab: Tab, index = this.tabs.length) {
    const from = tab.win;
    from.tabs.splice(from.tabs.indexOf(tab), 1);
    if (tab.view) { from.root.removeChildView(tab.view); this.root.addChildView(tab.view, 0); }
    tab.win = this; tab.group = null; tab.opener = null;
    this.tabs.splice(index, 0, tab);
    if (from.active === tab) { from.active = null; if (from.tabs.length) from.show(from.tabs[0]); }
    if (!from.tabs.length) from.close();
    this.saveOrder(); this.show(tab);
  }

  // Layout --------------------------------------------------------------------------------------------------------------
  get side() { return this.popup || !this.sideShown ? 0 : this.k.store.settings.side; }
  get marksShown() { return !this.popup && this.k.store.settings.bookmarksBar; }
  layout() {
    if (this.base.isDestroyed()) return;
    const { width, height } = this.base.getContentBounds(), root = this.root, tab = this.active;
    this.ui.setBounds({ x: 0, y: 0, width, height });
    const shown = tab && !tab.error && !tab.inner ? tab.view : null;
    for (const t of this.tabs) if (t.view && t.view !== shown) t.view.setVisible(false);
    if (shown) {
      const bare = this.#pageFull, side = this.side, top = TOP + (this.marksShown ? MARKS : 0) + (tab!.offer || tab!.asks.length || this.finding ? NOTICE : 0);
      shown.setBounds(bare ? { x: 0, y: 0, width, height } : { x: side, y: top, width: Math.max(0, width - side), height: Math.max(0, height - top) });
      shown.setVisible(true);
    }
    const over = this.overlay && !this.#pageFull ? this.ui : shown ?? this.ui;
    if (root.children.filter(v => v !== this.popover?.view).at(-1) !== over) root.addChildView(over);
    if (this.popover) {
      const p = this.popover, w = Math.min(p.width, width - 16), h = Math.min(p.height, height - TOP - 12);
      p.view.setBounds({ x: width - w - 12, y: TOP + 4, width: w, height: h });
      if (root.children.at(-1) !== p.view) root.addChildView(p.view);
    }
  }
  /** Off to another tab: what is open over the page goes, but a question of the page's waits there with it. */
  clearOver() { if (!(this.overlay === 'dialog' && this.dialog?.tab)) this.setOverlay(null); }
  setOverlay(name: string | null) {
    if (this.overlay === 'dialog' && this.dialog && name !== 'dialog') this.answerDialog(null);
    this.overlay = name;
    if (name) this.closePopover();
    this.layout();
    if (name) this.ui.webContents.focus(); else this.focus();
    this.push();
    if (!name) this.nextAsk();
  }
  focus() {
    if (this.popover) return this.popover.view.webContents.focus();
    const tab = this.active;
    if (this.overlay || this.finding || !tab?.wc || tab.inner || tab.error) this.ui.webContents.focus(); else tab.wc.focus();
  }
  pageFullscreen(on: boolean) {
    const was = this.#pageFull;
    this.#pageFull = on;
    if (on !== was) this.base.setFullScreen(on);
    this.layout();
  }
  /** An extension's pop-up, as a view of ours: Wayland does not let anyone place a real window. */
  setPopover(id: string, make: (onSize: (s: { width: number; height: number }) => void, onClose: () => void) => WebContentsView) {
    this.closePopover();
    const view = make(s => { Object.assign(p, s); if (this.popover === p) this.layout(); }, () => { if (this.popover === p) this.closePopover(); });
    const p = this.popover = { view, id, width: 25, height: 25 };
    const wc = view.webContents;
    wc.on('before-input-event', (e, i) => { if (i.type === 'keyDown' && i.key === 'Escape') { e.preventDefault(); this.closePopover(); } });
    wc.on('blur', () => setTimeout(() => { if (this.popover === p && !wc.isDestroyed() && !wc.isFocused() && !wc.isDevToolsOpened()) this.closePopover(); }, 120));
    this.layout(); this.focus(); this.push();
  }
  closePopover() {
    const p = this.popover;
    if (!p) return;
    this.popover = null; this.lastPopover = { id: p.id, at: Date.now() };
    if (!this.base.isDestroyed()) this.root.removeChildView(p.view);
    if (!p.view.webContents.isDestroyed()) p.view.webContents.close();
    this.push();
  }
  /** Ask for something to be typed. Null when it is waved away. */
  askFor(d: Omit<DialogInfo, 'id'>, tab: Tab | null = null): Promise<Record<string, string> | null> {
    if (this.dialog) this.answerDialog(null);
    return new Promise(done => { this.dialog = { ...d, id: Date.now(), tab, done }; this.setOverlay('dialog'); });
  }
  nextAsk() { if (!this.dialog && !this.overlay && !this.closing) this.active?.waiting.shift()?.(true); }
  answerDialog(values: Record<string, string> | null) {
    const d = this.dialog;
    this.dialog = null;
    if (this.overlay === 'dialog') this.setOverlay(null);
    d?.done(values);
  }
  find(text: string | null, forward = true) {
    const wc = this.active?.wc;
    if (text === null) { this.finding = false; wc?.stopFindInPage('keepSelection'); this.layout(); this.focus(); this.push(); return; }
    if (text) wc?.findInPage(text, { forward }); else wc?.stopFindInPage('clearSelection');
  }
  zoom(by: number) {
    const wc = this.active?.wc;
    if (wc) { wc.setZoomLevel(by === 0 ? 0 : Math.max(-4, Math.min(5, wc.getZoomLevel() + by * 0.5))); this.push(); }
  }
  toggleSide() { this.sideShown = !this.sideShown; this.layout(); this.saveSoon(); this.push(); }

  // Keys ----------------------------------------------------------------------------------------------------------------
  /** Returns true when the key was Kudzu's, or an extension's. */
  shortcut(i: Input): boolean { const wc = this.active?.wc; return this.#own(i) || !!wc && !this.private && !this.overlay && !!this.k.extensions?.shortcut(i, wc); }
  #own(i: Input): boolean {
    if (i.type !== 'keyDown') return false;
    const tab = this.active, key = i.key.toLowerCase(), mod = i.control || i.meta, { k } = this;
    const run = (fn: () => unknown) => { setImmediate(() => { if (!this.closing) void fn(); }); return true; };
    if (key === 'escape') {
      if (this.overlay) return run(() => this.setOverlay(null));
      if (this.finding) return run(() => this.find(null));
      if (tab?.loading && !tab.inner) { tab.stop(); return false; }
      return false;
    }
    if (key === 'f5') return run(() => tab?.reload(mod || i.shift));
    if (key === 'f11') return run(() => this.base.setFullScreen(!this.base.isFullScreen()));
    if (key === 'f12' || (mod && i.shift && (key === 'i' || key === 'j'))) return run(() => tab?.wc?.toggleDevTools());
    if (key === 'f6' || (i.alt && !mod && key === 'd')) return run(() => this.setOverlay('omni'));
    if (key === 'f3') return run(() => this.#find());
    if (i.alt && !mod && key === 'arrowleft') return run(() => tab?.step(-1));
    if (i.alt && !mod && key === 'arrowright') return run(() => tab?.step(1));
    if (i.alt && !mod && key === 'home') return run(() => tab?.goInner('start'));
    if (i.alt && !mod && (key === 'e' || key === 'f')) return run(() => k.menus.main(this));
    if (!mod || i.alt) return false;
    if (key === 'tab' || key === 'pagedown' || key === 'pageup') {
      const back = key === 'pageup' || (key === 'tab' && i.shift), order = this.order();
      if (i.shift && key !== 'tab') return run(() => { if (tab) { const at = this.tabs.indexOf(tab), to = this.tabs[at + (back ? -1 : 2)] ?? null; if (!back || at > 0) this.move(tab, to, to?.group ?? null); } });
      return run(() => { const at = order.indexOf(tab!); this.show(order[(at + (back ? -1 : 1) + order.length) % order.length]); });
    }
    if (/^[1-9]$/.test(key) && !i.shift) return run(() => { const order = this.order(), to = key === '9' ? order.at(-1) : order[+key - 1]; if (to) this.show(to); });
    if (i.shift) switch (key) {
      case 't': return run(() => k.reopen());
      case 'n': return run(() => k.openWindow({ private: true }));
      case 'w': return run(() => this.close());
      case 'r': return run(() => tab?.reload(true));
      case 'b': return run(() => k.set('bookmarksBar', !k.store.settings.bookmarksBar));
      case 'o': return run(() => k.inner(this, 'bookmarks'));
      case 'a': return run(() => this.setOverlay('tabs'));
      case 's': return run(() => this.toggleSide());
      case 'delete': return run(() => this.setOverlay('clear'));
      case 'g': return run(() => this.find(this.k.lastFind, false));
      case '+': return run(() => this.zoom(1));
    }
    switch (key) {
      case 't': return run(() => { this.clearOver(); this.add(); });
      case 'n': return run(() => k.openWindow({}));
      case 'w': case 'f4': return run(() => tab?.close());
      case 'l': return run(() => this.setOverlay('omni'));
      case 'k': case 'e': return run(() => this.setOverlay('search'));
      case 'r': return run(() => tab?.reload());
      case 'd': return run(() => k.star(this));
      case 'h': return run(() => k.inner(this, 'history'));
      case 'j': return run(() => k.inner(this, 'downloads'));
      case ',': return run(() => k.inner(this, 'settings'));
      case 'p': return run(() => tab?.wc?.print({}, () => {}));
      case 's': return run(() => tab && k.savePage(tab));
      case 'u': return run(() => tab && isWeb(tab.url) && this.open('view-source:' + tab.url, { opener: tab }));
      case 'f': return run(() => this.#find());
      case 'g': return run(() => this.find(this.k.lastFind));
      case 'q': return run(() => k.quit());
      case '=': case '+': return run(() => this.zoom(1));
      case '-': return run(() => this.zoom(-1));
      case '0': return run(() => this.zoom(0));
    }
    return false;
  }
  #find() { if (!this.active?.wc || this.active.inner) return; this.finding = true; this.layout(); this.ui.webContents.focus(); this.push(); this.tell('find', null); }

  // Saving ----------------------------------------------------------------------------------------------------------------
  saveTab(tab: Tab) { if (this.private || this.popup || tab.copy !== null) return; this.#dirtyTabs.add(tab); this.saveSoon(); }
  saveOrder() { for (const t of this.tabs) this.saveTab(t); if (!this.private) this.k.extensions?.tabsMoved(); }
  saveSoon() { this.#save ??= setTimeout(() => this.flush(), 800); }
  /** `all`: every tab as it is this moment, not just those that have changed since they were last written. */
  flush(all = false) {
    if (this.#save) clearTimeout(this.#save);
    this.#save = null;
    if (this.private || this.popup || this.base.isDestroyed()) return;
    const { store } = this.k, max = this.base.isMaximized(), b = this.base.getNormalBounds();
    try { store.tx(() => {
      store.run('insert or replace into windows values(?,?)', this.id, JSON.stringify({ ...b, max, side: this.sideShown, groups: this.groups, active: this.active?.id } satisfies WinSaved));
      if (all) for (const t of this.tabs) if (t.copy === null) this.#dirtyTabs.add(t);
      for (const t of this.#dirtyTabs) if (this.tabs.includes(t)) { t.remember(); store.run('insert or replace into tabs values(?,?,?,?)', t.id, this.id, this.tabs.indexOf(t), JSON.stringify(t.save())); }
    }); } catch (e) { return console.error('the open tabs could not be written down:', (e as Error).message); } // a full disk must not keep a window from closing
    this.#dirtyTabs.clear();
  }

  // Talking to the interface --------------------------------------------------------------------------------------------
  state(): State {
    const { store, vault, downloads, extensions } = this.k, kept = new Set(store.all<{ site: string }>('select site from sites where kept').map(r => r.site));
    const trails = [...new Set(this.tabs.map(t => t.trail))].filter(t => t !== null).sort((a, b) => a - b);
    return {
      win: { id: this.id, private: this.private, popup: this.popup, side: this.side, fullscreen: this.fullscreen },
      tabs: this.tabs.map(t => ({ id: t.id, title: t.label(), url: t.shown, icon: t.icon, inner: t.inner, kept: kept.has(t.site), pinned: t.pinned, group: t.group, trail: t.trail,
        awake: t.awake || !!t.inner, loading: t.loading, audible: t.audible, muted: t.muted })),
      groups: this.groups,
      trails: trails.map(id => ({ id, title: store.one<{ title: string }>('select title from trails where id=?', id)?.title ?? '', nodes: store.nodes(id),
        leaves: this.tabs.filter(t => t.trail === id).map(t => ({ id: t.id, node: t.node, awake: t.awake, loading: t.loading })) })),
      current: this.active && this.#current(this.active), overlay: this.overlay, dialog: this.dialog && { ...this.dialog, done: undefined, tab: undefined } as DialogInfo, finding: this.finding,
      bar: this.marksShown ? store.bookmarks() : [], downloads: downloads.recent(this.private), extensions: this.private ? [] : extensions?.list(this.active?.wc ?? null) ?? [],
      settings: store.settings, vaultLocked: vault.locked(), canReopen: this.k.closed.length > 0, filters: this.private ? [] : (extensions?.filtering() ?? []).map(x => x.name),
    };
  }
  #current(t: Tab): Current {
    const { store, vault, memory, sites } = this.k, url = t.url, pending = t.pending !== null && !t.inner, web = isWeb(url) && !t.copy && !pending ? new URL(url) : null, copy = t.copy ? memory.page(t.copy) : null, row = store.site(t.site);
    return {
      id: t.id, url: t.inner ? (t.inner === 'start' ? '' : `kudzu://${t.inner}`) : t.shown, pending, title: t.label(), site: pending ? '' : t.site, host: web?.host ?? '', secure: web?.protocol === 'https:', inner: t.inner, trail: t.trail,
      loading: t.loading, error: t.error, certificate: !!t.badCertificate && !!t.error, canBack: t.canBack, canForward: t.canForward, zoom: t.wc ? Math.round(t.wc.getZoomFactor() * 100) : 100,
      kept: !!row?.kept, remember: store.remembers(t.site), remembered: web ? memory.last(url)?.id ?? null : null, shield: sites.shieldUp(t.site, this.private), mods: this.k.modCount(t.site),
      ledger: [...t.ledger.values()].sort((a, b) => b.blocked - a.blocked || b.requests - a.requests), changes: t.changes, logins: web && !t.inner ? vault.forOrigin(web.origin) : [],
      offer: t.offer && { username: t.offer.username, update: t.offer.update, via: t.offer.via }, ask: t.asks[0] ? { ...t.asks[0], done: undefined } as unknown as Current['ask'] : null,
      allowed: web ? sites.permissions(web.origin) : [], popupsBlocked: t.popupsBlocked,
      copyOf: copy ? { url: copy.url, at: copy.at } : null, bookmark: web ? store.one<{ id: number }>('select id from bookmarks where url=?', url)?.id ?? null : null,
    };
  }
  push() {
    if (this.#dirty) return;
    this.#dirty = true;
    setTimeout(() => {
      this.#dirty = false;
      if (this.base.isDestroyed() || this.ui.webContents.isDestroyed()) return;
      this.ui.webContents.send('state', this.state());
      this.base.setTitle(`${this.active?.label() ?? 'Kudzu'} - Kudzu${this.private ? ' (private)' : ''}`);
    }, 16);
  }
  pushSoon() { this.#soon ??= setTimeout(() => { this.#soon = null; this.push(); }, 300); }
  tell(what: string, arg: unknown) { if (!this.ui.webContents.isDestroyed()) this.ui.webContents.send('tell', what, arg); }
  /** Something typed or clicked: here, or in a new tab. */
  visit(url: string, elsewhere: boolean) {
    this.setOverlay(null);
    const to = asUrl(url) ?? url, bare = !/^[a-z-]+:/i.test(url);
    if (elsewhere || !this.active) return this.add({ url: to, bare });
    if (this.active.copy !== null || this.active.pinned && this.active.site && !to.includes(this.active.site)) return this.add({ url: to, bare, opener: this.active });
    this.active.go(to, undefined, bare);
    return this.active;
  }
}
