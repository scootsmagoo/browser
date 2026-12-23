import { BaseWindow, WebContentsView, app, nativeTheme, type BrowserWindowConstructorOptions, type Input, type WebContents } from 'electron';
import type { Kudzu } from './kudzu.ts';
import { joined, panes, share, type Pair } from './pairs.ts';
import { Tab, type Saved } from './tab.ts';
import { asUrl, hostName, isWeb } from '../shared/site.ts';
import type { SidePanel } from './sidepanel.ts';
import { keepUp } from './steady.ts';
import { Teller } from '../shared/delta.ts';
import type { Current, DialogInfo, GroupInfo, Inner, State } from '../shared/types.ts';

export const TOP = 48, MARKS = 34, NOTICE = 52;
const HEADLESS = app.commandLine.getSwitchValue('ozone-platform') === 'headless'; // Electron 45 crashes drawing window buttons there
type Adopted = BrowserWindowConstructorOptions & { webContents?: WebContents };
export interface WinSaved { x?: number; y?: number; width?: number; height?: number; max?: boolean; side?: boolean; groups?: GroupInfo[]; active?: number; pairs?: [number, number, number][] }

/** What the file says of a tab. */
const written = new WeakMap<Tab, { entries: unknown; rest: string }>();

/** One window: the interface below, the active tab's page over it. While something is open over the page they trade places. */
export class Win {
  k: Kudzu; id: number; private: boolean; popup: boolean;
  base: BaseWindow; ui: WebContentsView;
  tabs: Tab[] = []; groups: GroupInfo[] = []; active: Tab | null = null;
  pairs: Pair[] = [];
  /** Tabs chosen together with Ctrl and Shift. Empty while there is only the active one. */
  chosen = new Set<Tab>(); #anchor: Tab | null = null; #going = new Set<Tab>();
  /** A page looked at in a panel, and not yet a tab. */ peek: Tab | null = null;
  /** Why the interface lies over the page just now, though nothing is open there: a card, a tab being dragged, the tab list slid out. */
  #lifted = new Set<string>();
  /** The hidden tab list, slid out over the page. */ out = false; menuOpen = false;
  overlay: string | null = null; dialog: (DialogInfo & { tab: Tab | null; done: (values: Record<string, string> | null) => void }) | null = null;
  finding = false; fullscreen = false; sideShown = true;
  lastPopover = { id: '', at: 0 };
  popover: { view: WebContentsView; id: string; width: number; height: number } | null = null;
  /** An extension's side panel, at the right of the page. */
  beside: SidePanel | null = null;
  #pageFull = false; #dirty = false; #soon: NodeJS.Timeout | null = null; #save: NodeJS.Timeout | null = null; #dirtyTabs = new Set<Tab>(); closing = false;
  #teller = new Teller();
  /** Closing, but its tabs stay written down for the next start. */
  keep = false;
  /** While pages are asked whether they can be left: called with true when one wants you to stay. */
  leaving: ((stay: boolean) => void) | null = null; #asking = false;

  constructor(k: Kudzu, id: number, o: { private?: boolean; popup?: Adopted; saved?: WinSaved }) {
    this.k = k; this.id = id; this.private = !!o.private; this.popup = !!o.popup;
    const s = o.saved ?? {};
    this.groups = s.groups ?? []; this.sideShown = s.side ?? true;
    const size = o.popup ? { width: Math.max(360, o.popup.width ?? 520), height: Math.max(320, (o.popup.height ?? 640) + Math.round(TOP * k.store.settings.uiZoom / 100)) } : { width: s.width ?? 1440, height: s.height ?? 920 };
    this.base = new BaseWindow({ ...size, ...(s.x !== undefined ? { x: s.x, y: s.y } : {}), minWidth: this.popup ? 320 : 640, minHeight: 320, title: 'Kudzu', backgroundColor: this.#ground(),
      titleBarStyle: 'hidden', ...(HEADLESS ? {} : { titleBarOverlay: this.#titleBar() }) });
    this.ui = new WebContentsView({ webPreferences: { preload: k.uiPreload, sandbox: true, zoomFactor: this.scale } });
    this.ui.setBackgroundColor('#00000000');
    this.root.setBackgroundColor(this.#ground()); // seen around two pages side by side
    this.root.addChildView(this.ui);
    const wc = this.ui.webContents;
    wc.on('before-input-event', (e, input) => { if (this.shortcut(input)) e.preventDefault(); });
    wc.on('input-event', (_e, input) => {
      const button = (input as Electron.MouseInputEvent).button as string;
      if (input.type === 'mouseUp' && (button === 'back' || button === 'forward')) this.active?.step(button === 'back' ? -1 : 1);
    });
    wc.on('will-navigate', e => e.preventDefault());
    keepUp(wc);
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.on('context-menu', (_e, p) => { if (p.isEditable) k.menus.field(this); });
    void wc.loadFile(k.uiFile);
    wc.on('did-finish-load', () => { this.#teller.reset(); this.push(); });
    for (const e of ['resize', 'maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen'] as const) this.base.on(e as 'resize', () => { this.fullscreen = this.base.isFullScreen(); this.layout(); this.saveSoon(); });
    this.base.on('move', () => this.saveSoon());
    this.base.on('focus', () => { k.last = this; if (this.active?.wc && !this.private) k.extensions?.tabSelected(this.active.wc); });
    this.base.on('close', e => { if (!this.closing) { e.preventDefault(); this.close(); } });
    if (s.max) this.base.maximize();
    this.layout();
  }
  get root() { return this.base.contentView; }
  #ground() { return this.private ? '#241c2b' : nativeTheme.shouldUseDarkColors ? '#17211f' : '#c9d6cf'; }
  #titleBar() { return { color: this.#ground(), symbolColor: this.private || nativeTheme.shouldUseDarkColors ? '#dce7dc' : '#1b3029', height: Math.round(TOP * this.scale) - 1 }; }
  retheme() { if (!HEADLESS) this.base.setTitleBarOverlay(this.#titleBar()); this.base.setBackgroundColor(this.#ground()); this.root.setBackgroundColor(this.#ground()); }

  // Tabs ----------------------------------------------------------------------------------------------------------------
  add(o: { url?: string; bare?: boolean; inner?: Inner; opener?: Tab | null; show?: boolean; adopt?: Adopted; saved?: Saved; index?: number; id?: number; referrer?: string } = {}): Tab {
    if (!o.url && !o.adopt && !o.saved && !o.inner && !this.private && !this.popup) o = { ...o, url: this.k.extensions?.newTab() ?? undefined }; // an extension's page in place of ours
    const tab = new Tab(this.k, this, o.id ?? this.k.newTabId(this.private || this.popup), o.saved ?? (o.url || o.adopt ? {} : { inner: o.inner ?? 'start' }));
    if (this.peek && o.show !== false) setImmediate(() => this.overlay === 'peek' && this.setOverlay(null));
    let at = o.index ?? this.tabs.length;
    if (o.opener && o.opener === this.peek) o.opener = this.active;
    if (o.opener && o.opener.win === this) {
      // Beside the page it came from, after others opened from there; and in the same company.
      tab.opener = o.opener;
      at = this.tabs.indexOf(this.pair(o.opener)?.right ?? o.opener) + 1;
      while (this.tabs[at]?.opener === o.opener) at++;
      tab.group = o.opener.group;
      if (o.opener.trail !== null) { tab.trail = o.opener.trail; tab.base = o.opener.node; }
    }
    if (!tab.pinned) at = Math.max(at, this.tabs.filter(t => t.pinned).length);
    if (this.tabs[at] && this.half(this.tabs[at]) === this.tabs[at - 1]) at++; // not between two that are side by side
    this.tabs.splice(at, 0, tab);
    if (o.adopt) tab.adopt(o.adopt);
    if (o.url) tab.go(o.url, o.referrer, o.bare);
    if (o.show !== false) this.show(tab);
    this.saveOrder(); this.push();
    return tab;
  }
  /** Everything that was in a window that was written down. */
  fill(tabs: { id?: number; was: number; saved: Saved }[], saved: WinSaved, show = true) {
    const now = new Map(tabs.map(({ id, was, saved }) => [was, this.add({ id, saved, show: false })]));
    for (const [l, r, part] of saved.pairs ?? []) { const left = now.get(l), right = now.get(r); if (left && right) this.pairs.push({ left, right, share: share(part) }); }
    this.#gather();
    if (show) this.show(now.get(saved.active ?? 0) ?? [...this.tabs].sort((a, b) => b.usedAt - a.usedAt)[0]);
  }
  open(url: string, o: { opener?: Tab | null; show?: boolean } = {}) { return this.add({ url, ...o, referrer: o.opener?.url && isWeb(o.opener.url) ? new URL(o.opener.url).origin + '/' : undefined }); }
  show(tab: Tab) {
    if (!this.tabs.includes(tab)) return;
    if (this.peek) this.setOverlay(null);
    if (this.finding && this.active !== tab) this.find(null);
    // Going to look at another tab by hand breaks the tie: closing it then goes to its neighbour, not back to its opener.
    if (this.active && this.active !== tab && tab.opener !== this.active && this.half(tab) !== this.active) for (const t of this.tabs) if (t.opener === tab.opener) t.opener = null;
    const d = this.dialog;
    if (d?.tab && d.tab !== tab) { // it belongs to the page that asked, and waits there
      this.dialog = null; this.overlay = null;
      d.tab.waiting.unshift(now => { if (now) void this.askFor(d, d.tab).then(d.done); else d.done(null); });
    }
    this.active = tab; this.#anchor = tab; this.chosen.clear(); this.#going.delete(tab);
    for (const t of [tab, this.half(tab)]) if (t) { t.usedAt = Date.now(); if (!t.inner) t.wake(); }
    this.closePopover();
    this.layout(); this.focus(); this.saveTab(tab); this.push();
    if (tab.wc && !this.private) this.k.extensions?.tabSelected(tab.wc);
    this.nextAsk();
  }
  /** Where a link leads, over the page it is on. */
  peekAt(url: string, from: Tab) {
    this.setOverlay('peek');
    this.peek = new Tab(this.k, this, this.k.newTabId(this.private || this.popup));
    this.peek.go(url, isWeb(from.url) ? new URL(from.url).origin + '/' : undefined);
    this.focus();
  }
  #unpeek() {
    const t = this.peek;
    if (!t) return;
    this.peek = null;
    if (this.#pageFull) this.pageFullscreen(false);
    t.unasked();
    for (const w of t.waiting.splice(0)) w(false);
    if (t.view) this.root.removeChildView(t.view);
    t.wc?.close();
    if (!this.private) this.k.sites.release([...t.been, ...t.hops]);
  }
  /** It is worth a tab after all, and is one, just as it is. */
  keepPeek() {
    const t = this.peek, from = this.active;
    if (!t || !from) return;
    this.peek = null; t.opener = from; t.group = from.group;
    this.tabs.splice(this.tabs.indexOf(this.pair(from)?.right ?? from) + 1, 0, t);
    this.tabs = [...this.tabs.filter(t => t.pinned), ...this.tabs.filter(t => !t.pinned)];
    if (t.wc && !this.private) this.k.extensions?.tabAdded(t.wc, this.base);
    this.setOverlay(null); this.show(t); this.saveOrder();
  }
  /** The other side of a pair was clicked in. The click has the keyboard follow it, and nothing may move under the pointer. */
  turnTo(tab: Tab) {
    if (this.active === tab || !this.shows(tab) || this.overlay) return;
    if (this.finding) this.active!.wc?.stopFindInPage('keepSelection');
    this.active = tab; this.#anchor = tab; this.chosen.clear(); tab.usedAt = Date.now();
    this.closePopover(); this.layout(); this.saveTab(tab); this.push();
    if (tab.wc && !this.private) this.k.extensions?.tabSelected(tab.wc);
    this.nextAsk();
  }

  // Side by side --------------------------------------------------------------------------------------------------------
  pair(tab: Tab | null) { return this.pairs.find(p => p.left === tab || p.right === tab) ?? null; }
  /** The tab beside this one. */
  half(tab: Tab | null) { const p = this.pair(tab); return !p ? null : p.left === tab ? p.right : p.left; }
  /** Is it on the screen? */
  shows(tab: Tab) { return this.active === tab || this.peek === tab || !!this.active && this.half(this.active) === tab; }
  /** Put `come` on one side of `stay`. */
  join(stay: Tab, come: Tab, side: 'left' | 'right' = 'right') {
    if (stay === come || this.popup || stay.win !== this || come.win !== this) return;
    const part = this.half(stay) === come ? this.pair(stay)!.share : 0.5;
    this.pairs = this.pairs.filter(p => ![p.left, p.right].some(t => t === stay || t === come));
    if (come.trail === null) { come.pinned = stay.pinned; come.group = stay.group; }
    this.pairs.push(side === 'left' ? { left: come, right: stay, share: part } : { left: stay, right: come, share: part });
    this.#gather(); this.show(this.active && [stay, come].includes(this.active) ? this.active : come); this.saveOrder();
  }
  /** A new tab beside this one, or the page a link leads to. */
  openBeside(tab: Tab, url?: string) { const t = url ? this.open(url, { opener: tab, show: false }) : this.add({ index: this.tabs.indexOf(tab) + 1, show: false }); this.join(tab, t); this.show(t); }
  part(tab: Tab) { this.pairs = this.pairs.filter(p => p !== this.pair(tab)); this.layout(); this.saveSoon(); this.push(); }
  setShare(x: number) { const p = this.pair(this.active); if (p) { p.share = share(x); this.layout(); this.saveSoon(); this.push(); } }
  /** These with the tabs beside them, in the order of the list. */
  #company(tabs: Tab | Tab[]) { const all = new Set([tabs].flat().flatMap(t => [t, this.half(t)])); return this.order().filter(t => all.has(t)); }

  // Several at once -----------------------------------------------------------------------------------------------------
  /** What something done to this tab is done to: all that are chosen, if it is one of them. */
  picked(tab = this.active) { return !tab ? [] : this.chosen.has(tab) ? this.order().filter(t => this.chosen.has(t)) : [tab]; }
  /** Ctrl+click, Shift+click, and the two together. The last one clicked is the one shown. */
  choose(tab: Tab, how: 'toggle' | 'range' | 'more') {
    const had = this.chosen.size ? this.chosen : new Set(this.active ? [this.active] : []), from = this.#anchor && this.tabs.includes(this.#anchor) ? this.#anchor : this.active ?? tab;
    let now = new Set(how === 'range' ? [] : had), anchor = from, show: Tab = tab;
    if (how === 'toggle') {
      anchor = tab;
      if (!now.has(tab)) now.add(tab); else if (now.size > 1) { now.delete(tab); show = this.active === tab ? [...now][0] : this.active!; }
    } else {
      const folded = new Set(this.groups.filter(g => g.folded).map(g => g.id)), order = this.order().filter(t => t === tab || t === from || !folded.has(t.group ?? -1)), ends = [order.indexOf(from), order.indexOf(tab)].sort((a, b) => a - b);
      now = new Set([...now, ...order.slice(ends[0], ends[1] + 1)]);
    }
    this.show(show);
    this.#anchor = anchor; if (now.size > 1) this.chosen = now;
  }
  /** The tab shown next is none of those that are going too. */
  closeTabs(tabs: Tab[]) { this.#going = new Set(tabs); for (const t of tabs) t.close(); }

  /** The tab is gone: tidy up after it and show the next one. */
  drop(tab: Tab) {
    const at = this.tabs.indexOf(tab);
    if (tab === this.peek) return this.setOverlay(null);
    if (this.leaving) return this.leaving(false); // its page let go: from here on it sleeps
    if (at < 0 || this.keep) return; // the page goes, the tab stays written down
    if (!this.closing) this.k.closedTabs.tab(this, tab, at);
    tab.unasked();
    for (const w of tab.waiting.splice(0)) w(false);
    if (this.dialog?.tab === tab) this.answerDialog(null);
    const beside = this.half(tab), order = this.order().filter(t => t === tab || !this.#going.has(t)), next = order[order.indexOf(tab) + 1], prev = order[order.indexOf(tab) - 1];
    const sibling = tab.opener && this.tabs.find(t => t !== tab && t.opener === tab.opener && this.tabs.indexOf(t) > at && !this.#going.has(t));
    this.tabs.splice(at, 1);
    this.pairs = this.pairs.filter(p => p.left !== tab && p.right !== tab); this.chosen.delete(tab); this.#going.delete(tab); if (this.chosen.size < 2) this.chosen.clear();
    for (const t of this.tabs) if (t.opener === tab) t.opener = tab.opener;
    if (tab.trail !== null && ![...this.k.tabs()].some(t => t.trail === tab.trail)) this.k.store.run('update trails set closed_at=? where id=?', Date.now(), tab.trail);
    if (!this.private) { this.k.store.run('delete from tabs where id=?', tab.id); this.k.sites.release([...tab.been, ...tab.hops]); }
    this.groups = this.groups.filter(g => this.tabs.some(t => t.group === g.id));
    if (this.closing) return;
    if (!this.tabs.length) return this.close();
    if (this.active === tab) { this.active = null; this.show(beside || sibling || (tab.opener && this.tabs.includes(tab.opener) && !this.#going.has(tab.opener) ? tab.opener : next ?? prev ?? this.tabs[0])); } else if (beside === this.active) this.layout();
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
    this.#unpeek();
    this.closing = true;
    this.keep = this.k.quitting || this.k.lastNormal(this);
    this.flush(true);
    if (this.keep) for (const t of this.tabs) for (const site of t.been) this.k.parked.add(site); else this.k.closedTabs.window(this);
    for (const t of [...this.tabs]) { t.wc?.close(); this.drop(t); }
    this.closePopover(); this.beside?.close();
    this.ui.webContents.close();
    this.base.destroy();
    this.k.windowClosed(this);
  }
  /** As the sidebar has them: pinned, then the others, then those on trails. */
  order() { const rank = (t: Tab) => t.trail !== null ? 2 : t.pinned ? 0 : 1; return [...this.tabs].sort((a, b) => rank(a) - rank(b) || (a.trail ?? 0) - (b.trail ?? 0)); }
  /** Put tabs before another one (null: last), in a group or out of it. Two side by side move together. */
  move(tabs: Tab | Tab[], before: Tab | null, group: number | null, pinned?: boolean) {
    const moving = this.#company(tabs).filter(t => t.trail === null);
    if (before) before = this.pair(before)?.left ?? before;
    while (before && moving.includes(before)) before = this.tabs[this.tabs.indexOf(before) + 1] ?? null;
    const rest = this.tabs.filter(t => !moving.includes(t));
    for (const t of moving) { t.pinned = pinned ?? t.pinned; t.group = t.pinned ? null : group; }
    rest.splice(before ? rest.indexOf(before) : rest.length, 0, ...moving);
    this.tabs = [...rest.filter(t => t.pinned), ...rest.filter(t => !t.pinned)];
    this.#gather(); this.saveOrder(); this.push();
  }
  /** One place up or down, with the keys. */
  nudge(by: -1 | 1) {
    const moving = this.active ? this.#company(this.picked()) : [], at = moving.map(t => this.tabs.indexOf(t)), past = this.tabs[by < 0 ? Math.min(...at) - 1 : Math.max(...at) + 1];
    if (!past || past.pinned !== moving[0].pinned) return;
    const before = by < 0 ? past : this.tabs[this.tabs.indexOf(this.pair(past)?.right ?? past) + 1] ?? null;
    this.move(moving, before, before?.group ?? null);
  }
  /** Tabs of one group stand together, where the first of them is; so do two that are side by side. */
  #gather() {
    const out = new Set<Tab>(), put = (t: Tab) => { const p = this.pair(t); for (const x of p && joined(p) ? [p.left, p.right] : [t]) out.add(x); };
    for (const t of this.tabs) if (t.group === null) put(t); else if (!out.has(t)) this.tabs.filter(o => o.group === t.group).forEach(put);
    this.tabs = [...out];
    this.groups = this.groups.filter(g => this.tabs.some(t => t.group === g.id));
  }
  group(tabs: Tab | Tab[], id: number | null) {
    if (id === -1) { id = Math.max(0, ...this.groups.map(g => g.id)) + 1; this.groups.push({ id, name: '', colour: ['creek', 'gold', 'clay', 'bloom', 'leaf', 'slate'][(id - 1) % 6], folded: false }); }
    for (const t of this.#company(tabs)) { t.group = id; t.pinned = false; if (t.trail !== null) t.untrack(); }
    this.#gather(); this.saveOrder(); this.push();
    return id;
  }
  /** Its name is typed where it stands. */
  nameGroup(id: number) { this.ui.webContents.focus(); this.tell('rename', id); }
  /** Take tabs from another window as they are, pages and all. A group that comes whole stays one, and so do two side by side. */
  take(tabs: Tab | Tab[], index = this.tabs.length) {
    const from = [tabs].flat()[0]?.win;
    if (!from || from === this || from.private !== this.private) return;
    const moving = from.#company(tabs), order = from.order(), last = order.indexOf(moving.at(-1)!), next = [...order.slice(last + 1), ...order.slice(0, last).reverse()].find(t => !moving.includes(t));
    if (from.dialog?.tab && moving.includes(from.dialog.tab)) from.answerDialog(null);
    if (from.finding && moving.includes(from.active!)) from.find(null);
    const show = moving.includes(from.active!) ? from.active! : moving[0], groups = new Map<number, number>();
    for (const g of from.groups) if (from.tabs.every(t => t.group !== g.id || moving.includes(t))) { const id = Math.max(0, ...this.groups.map(x => x.id)) + 1; groups.set(g.id, id); this.groups.push({ ...g, id }); }
    from.tabs = from.tabs.filter(t => !moving.includes(t));
    for (const p of from.pairs) if (moving.includes(p.left)) this.pairs.push(p);
    from.pairs = from.pairs.filter(p => !moving.includes(p.left)); from.chosen.clear();
    for (const t of moving) {
      for (const v of this.k.page.views(t)) { from.root.removeChildView(v); this.root.addChildView(v, 0); }
      if (from.popup && !this.private) t.id = this.k.newTabId(false); // a pop-up's tabs are not written down, and have no number to be written under
      t.win = this; t.group = groups.get(t.group ?? 0) ?? null; t.opener = null;
    }
    this.tabs.splice(index, 0, ...moving);
    this.tabs = [...this.tabs.filter(t => t.pinned), ...this.tabs.filter(t => !t.pinned)];
    this.#gather();
    if (from.active === show) { from.active = null; if (next) from.show(next); }
    if (!from.tabs.length) from.close(); else { from.#gather(); from.saveOrder(); from.push(); }
    this.saveOrder(); this.show(show);
  }

  // Layout --------------------------------------------------------------------------------------------------------------
  get asker() { const h = this.half(this.active); return [this.active, h].find(t => t && (t.offer || t.asks.length)) ?? this.active; }
  /** Lay the interface over the page, or let the page have its place again. */
  lift(why: string, on: boolean) { if (this.#lifted.has(why) === on) return; if (on) this.#lifted.add(why); else this.#lifted.delete(why); this.layout(); }
  /** The pointer is at the left edge. If it stays there a moment, the hidden tabs come out. */
  edge(near: boolean) { if (!near || this.side) { clearTimeout(this.#edge); this.#edge = undefined; } else this.#edge ??= setTimeout(() => { this.#edge = undefined; this.slide(true); }, 110); }
  #edge: NodeJS.Timeout | undefined;
  slide(on: boolean) {
    if (this.out === on || on && (this.side || this.popup || this.#pageFull || this.overlay) || !on && this.menuOpen) return;
    this.out = on; this.lift('side', on); this.push();
  }
  get side() { return this.popup || !this.sideShown ? 0 : this.k.store.settings.side; }
  /** The interface's own zoom: its measures are in its pixels, the views' bounds in the window's. */
  get scale() { return this.k.store.settings.uiZoom / 100; }
  get marksShown() { return !this.popup && this.k.store.settings.bookmarksBar; }
  layout() {
    if (this.base.isDestroyed()) return;
    this.k.filler.hide(this); // the list under a field: what it stood beside has moved
    const { width, height } = this.base.getContentBounds(), root = this.root, tab = this.active;
    this.ui.setBounds({ x: 0, y: 0, width, height });
    // Counted in the interface's own pixels, which its size in the settings makes larger or smaller.
    const z = this.scale, W = width / z, H = height / z, set = (view: WebContentsView, r: Electron.Rectangle) => { const x = Math.round(r.x * z), y = Math.round(r.y * z); view.setBounds({ x, y, width: Math.max(0, Math.round((r.x + r.width) * z) - x), height: Math.max(0, Math.round((r.y + r.height) * z) - y) }); };
    const bare = this.#pageFull, pair = bare ? null : this.pair(tab), side = this.side || (this.popup ? 0 : 1) /* where the pointer finds the edge */, asker = this.asker;
    const top = TOP + (this.marksShown ? MARKS : 0) + (asker?.offer || asker?.asks.length || this.finding ? NOTICE : 0), area = bare ? { x: 0, y: 0, width: W, height: H } : { x: side, y: top, width: Math.max(0, W - side - (this.beside?.width ?? 0)), height: Math.max(0, H - top) };
    const at = pair ? panes(pair.share, area) : [area], shown = (pair ? [pair.left, pair.right] : [tab]).flatMap((t, i) => t?.wc && !t.error && !t.inner ? [{ view: t.page.reader?.view ?? t.view!, at: at[i] }] : []);
    for (const t of this.tabs) for (const v of this.k.page.views(t)) if (!shown.some(s => s.view === v)) v.setVisible(false);
    for (const s of shown) { set(s.view, s.at); s.view.setBorderRadius(pair ? 7 : 0); s.view.setVisible(true); }
    // The interface over the pages, or under them.
    const ui = root.children.indexOf(this.ui), above = (v: WebContentsView) => root.children.indexOf(v) > ui;
    const covers = !this.#pageFull && (!!this.overlay || this.#lifted.size > 0);
    if (!shown.length && !this.beside || covers) { if (root.children.filter(v => v !== this.popover?.view && v !== this.peek?.view).at(-1) !== this.ui) root.addChildView(this.ui); }
    else for (const s of shown) if (!above(s.view)) root.addChildView(s.view);
    this.beside?.place({ x: W, y: top, width: 0, height: Math.max(0, H - top) }, set, covers, bare);
    if (this.peek?.view) {
      const v = this.peek.view, x = Math.round(this.side + W * 0.06), y = TOP + 24 + 44; // the frame around it is in tabs.css
      set(v, bare ? area : { x: x + 1, y, width: Math.round(W * 0.94) - x - 2, height: Math.max(0, Math.round(H * 0.95) - y - 1) }); v.setBorderRadius(bare ? 0 : 9);
      v.setVisible(!this.peek.error && !this.peek.inner);
      if (root.children.at(-1) !== v) root.addChildView(v);
    }
    if (this.popover) {
      const p = this.popover, bar = Math.round(TOP * this.scale), w = Math.min(p.width, width - 16), h = Math.min(p.height, height - bar - 12);
      p.view.setBounds({ x: width - w - 12, y: bar + 4, width: w, height: h });
      if (root.children.at(-1) !== p.view) root.addChildView(p.view);
    }
  }
  /** Off to another tab: what is open over the page goes, but a question of the page's waits there with it. */
  clearOver() { if (!(this.overlay === 'dialog' && this.dialog?.tab)) this.setOverlay(null); }
  setOverlay(name: string | null) {
    if (this.overlay === 'dialog' && this.dialog && name !== 'dialog') this.answerDialog(null);
    if (name && name === this.overlay) this.tell('again', null);
    if (this.overlay === 'picture' && name !== 'picture') this.k.page.letPicture(this);
    this.overlay = name;
    if (name !== 'peek') this.#unpeek();
    if (name) this.closePopover();
    this.layout();
    if (name) this.ui.webContents.focus(); else this.focus();
    this.push();
    if (!name) this.nextAsk();
  }
  focus() {
    if (this.popover) return this.popover.view.webContents.focus();
    if (this.peek?.wc && !this.peek.error) return this.peek.wc.focus();
    const tab = this.active;
    if (this.overlay || this.finding || !tab?.wc || tab.inner || tab.error) this.ui.webContents.focus(); else tab.face!.focus();
  }
  pageFullscreen(on: boolean) {
    const was = this.#pageFull;
    this.#pageFull = on;
    if (on !== was) this.base.setFullScreen(on);
    this.layout();
    if (on !== was) this.#tellFull(on);
  }
  /** A page that fills the screen can draw a whole browser: for a moment it is said whose picture this is. */
  #tellFull(on: boolean) {
    if (this.#full) { clearTimeout(this.#full.timer); if (!this.base.isDestroyed()) this.root.removeChildView(this.#full.view); if (!this.#full.view.webContents.isDestroyed()) this.#full.view.webContents.close(); this.#full = null; }
    const t = this.active;
    if (!on || !t) return;
    const view = new WebContentsView({ webPreferences: { session: this.k.sites.copies, sandbox: true, contextIsolation: true, javascript: false } }), z = this.scale, wide = this.base.getContentBounds().width, width = Math.min(wide, Math.round(460 * z));
    const who = (t.site ? hostName(t.url) : 'This page').replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`);
    view.setBackgroundColor('#00000000'); view.setBounds({ x: Math.round((wide - width) / 2), y: Math.round(18 * z), width, height: Math.round(46 * z) });
    void view.webContents.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(`<!doctype html><style>body{margin:0;height:100vh;display:grid;place-items:center;font:${14 * z}px system-ui,sans-serif;color:#e8f0e4;background:#17211f;border-radius:${10 * z}px;overflow:hidden;white-space:nowrap}</style><p><b>${who}</b> fills the screen. Esc leaves.`)).catch(() => {});
    this.root.addChildView(view);
    this.#full = { view, timer: setTimeout(() => this.#tellFull(false), 4000) };
  }
  #full: { view: WebContentsView; timer: NodeJS.Timeout } | null = null;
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
    const wc = this.active?.face;
    if (text === null) { this.finding = false; wc?.stopFindInPage('keepSelection'); this.layout(); this.focus(); this.push(); return; }
    if (text) wc?.findInPage(text, { forward }); else wc?.stopFindInPage('clearSelection');
  }
  zoom(by: number, tab = this.active) { if (tab) this.k.page.zoom(tab, by); }
  toggleSide() { this.sideShown = !this.sideShown; this.menuOpen = false; this.slide(false); this.layout(); this.saveSoon(); this.push(); }

  // Keys ----------------------------------------------------------------------------------------------------------------
  /** Returns true when the key was Kudzu's, or an extension's. */
  shortcut(i: Input, given = false): boolean { const wc = this.active?.wc; return (given ? this.#own(i) : this.k.face.commands.key(this, i, i => this.#own(i))) || !!wc && !this.private && !this.overlay && !!this.k.extensions?.shortcut(i, wc); }
  #own(i: Input): boolean {
    if (i.type !== 'keyDown') return false;
    const tab = this.peek ?? this.active, key = i.key.toLowerCase(), mod = i.control || i.meta, { k } = this;
    const run = (fn: () => unknown) => { setImmediate(() => { if (!this.closing) void fn(); }); return true; };
    if (key === 'escape') {
      if (this.overlay) return run(() => this.setOverlay(null));
      if (this.finding) return run(() => this.find(null));
      if (tab?.loading && !tab.inner) { tab.stop(); return false; }
      return false;
    }
    const paged = k.page.shortcut(this, i);
    if (paged) return run(paged);
    if (key === 'f5') return run(() => tab?.reload(mod || i.shift));
    if (key === 'f11') return run(() => this.base.setFullScreen(!this.base.isFullScreen()));
    if (key === 'f12' || (mod && i.shift && (key === 'i' || key === 'j'))) return run(() => tab?.wc?.toggleDevTools());
    if (key === 'f6' || (i.alt && !mod && key === 'd')) return run(() => this.setOverlay('omni'));
    if (key === 'f3') return run(() => this.#find());
    if (i.alt && !mod && key === 'arrowleft') return run(() => tab?.step(-1));
    if (i.alt && !mod && key === 'arrowright') return run(() => tab?.step(1));
    if (i.alt && !mod && key === 'home') return run(() => k.face.home(this));
    if (i.alt && !mod && (key === 'e' || key === 'f')) return run(() => k.menus.main(this));
    if (i.alt && !mod && i.shift && key === 'n') return run(() => { const at = this.active; if (at && !this.peek && !this.half(at)) this.openBeside(at); });
    if (!mod || i.alt) return false;
    if (key === 'tab' || key === 'pagedown' || key === 'pageup') {
      const back = key === 'pageup' || (key === 'tab' && i.shift), order = this.order();
      if (i.shift && key !== 'tab') return run(() => this.nudge(back ? -1 : 1));
      return run(() => { const at = order.indexOf(this.active!); this.clearOver(); this.show(order[(at + (back ? -1 : 1) + order.length) % order.length]); });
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
      case 'w': case 'f4': return run(() => this.peek ? this.setOverlay(null) : this.closeTabs(this.picked()));
      case 'l': return run(() => this.setOverlay('omni'));
      case 'k': case 'e': return run(() => this.setOverlay('search'));
      case 'r': return run(() => tab?.reload());
      case 'd': return run(() => k.star(this));
      case 'h': return run(() => k.inner(this, 'history'));
      case 'j': return run(() => k.inner(this, 'downloads'));
      case ',': return run(() => k.inner(this, 'settings'));
      case 'p': return run(() => tab?.face?.print({}, () => {}));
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
  #find() { if (!this.active?.wc || this.active.inner || this.peek) return; this.finding = true; this.layout(); this.ui.webContents.focus(); this.push(); this.tell('find', null); }

  // Saving ----------------------------------------------------------------------------------------------------------------
  saveTab(tab: Tab) { if (this.private || this.popup || tab.copy !== null) return; this.#dirtyTabs.add(tab); this.saveSoon(); }
  saveOrder() { for (const t of this.tabs) this.saveTab(t); if (!this.private) this.k.extensions?.tabsMoved(); }
  save(): WinSaved { return { ...this.base.getNormalBounds(), max: this.base.isMaximized(), side: this.sideShown, groups: this.groups, active: this.active?.id, pairs: this.pairs.map(p => [p.left.id, p.right.id, p.share]) }; }
  saveSoon() { this.#save ??= setTimeout(() => this.flush(), 800); }
  /** `all`: every tab as it is this moment, not just those that have changed since they were last written. */
  flush(all = false) {
    if (this.#save) clearTimeout(this.#save);
    this.#save = null;
    if (this.private || this.popup || this.base.isDestroyed()) return;
    const { store } = this.k;
    const now = new Map<Tab, { entries: unknown; rest: string }>();
    try { store.tx(() => {
      store.run('insert or replace into windows values(?,?)', this.id, JSON.stringify(this.save()));
      if (all) for (const t of this.tabs) if (t.copy === null) this.#dirtyTabs.add(t);
      for (const t of this.#dirtyTabs) if (this.tabs.includes(t)) {
        // Most are marked only because one before them came or went: for those, no more than their place.
        t.remember();
        const rest = JSON.stringify({ ...t.save(), entries: 0 }), was = written.get(t), pos = this.tabs.indexOf(t), row = was?.entries === t.entries && was.rest === rest && store.one<{ win: number; pos: number }>('select win, pos from tabs where id=?', t.id);
        if (!row) store.run('insert or replace into tabs values(?,?,?,?)', t.id, this.id, pos, JSON.stringify(t.save())); else if (row.win !== this.id || row.pos !== pos) store.run('update tabs set win=?, pos=? where id=?', this.id, pos, t.id);
        now.set(t, { entries: t.entries, rest });
      }
    }); } catch (e) { return console.error('the open tabs could not be written down:', (e as Error).message); } // a full disk must not keep a window from closing
    this.#dirtyTabs.clear(); for (const [t, w] of now) written.set(t, w);
  }

  // Talking to the interface --------------------------------------------------------------------------------------------
  state(): State {
    const { store, vault, downloads, extensions } = this.k, kept = new Set(store.all<{ site: string }>('select site from sites where kept').map(r => r.site));
    const trails = [...new Set(this.tabs.map(t => t.trail))].filter(t => t !== null).sort((a, b) => a - b);
    return {
      win: { id: this.id, private: this.private, popup: this.popup, side: this.side, fullscreen: this.fullscreen, out: this.out, beside: this.beside && { id: this.beside.id, title: this.beside.title, width: this.beside.width } },
      tabs: this.tabs.map(t => ({ id: t.id, title: t.label(), url: t.shown, icon: t.inner ? null : t.icon, inner: t.inner, kept: kept.has(t.site), pinned: t.pinned, group: t.group, trail: t.trail,
        awake: t.awake || !!t.inner, loading: t.loading, audible: t.audible, muted: t.muted, chosen: this.chosen.has(t), half: this.half(t)?.id ?? null })),
      groups: this.groups,
      trails: trails.map(id => ({ id, title: store.one<{ title: string }>('select title from trails where id=?', id)?.title ?? '', nodes: store.nodes(id),
        leaves: this.tabs.filter(t => t.trail === id).map(t => ({ id: t.id, node: t.node, awake: t.awake, loading: t.loading })) })),
      current: this.active && this.#current(this.active), split: this.#split(), peek: this.peek && { title: this.peek.label(), host: URL.canParse(this.peek.shown) ? hostName(this.peek.shown) : '', loading: this.peek.loading, error: this.peek.error }, media: this.k.media.of(this), overlay: this.overlay, dialog: this.dialog && { ...this.dialog, done: undefined, tab: undefined } as DialogInfo, finding: this.finding,
      bar: this.marksShown ? store.bookmarks() : [], downloads: downloads.recent(this.private), extensions: this.private ? [] : extensions?.list(this.active?.wc ?? null) ?? [],
      settings: store.settings, vaultLocked: vault.locked(), canReopen: this.k.closed.length > 0, news: this.k.updates.news(), filters: this.private ? [] : (extensions?.filtering() ?? []).map(x => x.name),
    };
  }
  /** What the interface draws itself on the other side: Kudzu's own page, an error, or what that page asks. */
  #split(): State['split'] {
    const p = this.pair(this.active), other = this.half(this.active);
    return p && other && { left: p.left.id, right: p.right.id, share: p.share, other: other.inner || other.error || other === this.asker ? this.#current(other) : null };
  }
  #current(t: Tab): Current {
    const { store, vault, memory, sites } = this.k, url = t.url, pending = t.pending !== null && !t.inner, web = isWeb(url) && !t.copy && !pending ? new URL(url) : null, copy = t.copy ? memory.page(t.copy) : null, row = store.site(t.site);
    return {
      id: t.id, url: t.inner ? (t.inner === 'start' ? '' : `kudzu://${t.inner}`) : this.k.extensions?.newTab() === t.shown ? '' : t.shown, pending, title: t.label(), site: pending ? '' : t.site, host: web?.host ?? '', secure: web?.protocol === 'https:' && !sites.excepted(web.host), inner: t.inner, trail: t.trail,
      loading: t.loading, error: t.error, certificate: !!t.badCertificate && !!t.error, canBack: t.canBack, canForward: t.canForward, zoom: t.wc && !t.page.reader ? Math.round(t.wc.getZoomFactor() * 100) : 100,
      kept: !!row?.kept, remember: store.remembers(t.site), remembered: web ? memory.last(url)?.id ?? null : null, shield: sites.shieldUp(t.site, this.private), mods: this.k.modCount(t.site),
      ledger: [...t.ledger.values()].sort((a, b) => b.blocked - a.blocked || b.requests - a.requests), changes: t.changes, logins: web && !t.inner ? vault.forOrigin(web.origin) : [],
      offer: t.offer && { username: t.offer.username, update: t.offer.update, via: t.offer.via, what: t.offer.what, label: t.offer.label, host: isWeb(t.offer.origin) ? hostName(t.offer.origin) : '' }, ask: t.asks[0] ? { ...t.asks[0], done: undefined } as unknown as Current['ask'] : null,
      allowed: web ? sites.permissions(web.origin) : [], popupsBlocked: t.popupsBlocked,
      copyOf: copy ? { url: copy.url, at: copy.at } : null, bookmark: web ? store.one<{ id: number }>('select id from bookmarks where url=?', url)?.id ?? null : null,
      later: web ? this.k.face.waiting(url) : null,
      page: this.k.page.current(t),
    };
  }
  push() {
    if (this.#dirty) return;
    this.#dirty = true;
    setTimeout(() => {
      this.#dirty = false;
      if (this.base.isDestroyed() || this.ui.webContents.isDestroyed() || this.ui.webContents.isCrashed()) return;
      const news = this.#teller.next(this.state());
      if (news) this.ui.webContents.send('state', news);
      this.base.setTitle(`${this.active?.label() ?? 'Kudzu'} - Kudzu${this.private ? ' (private)' : ''}`);
    }, 16);
  }
  pushSoon() { this.#soon ??= setTimeout(() => { this.#soon = null; this.push(); }, 300); }
  tell(what: string, arg: unknown) { if (!this.ui.webContents.isDestroyed() && !this.ui.webContents.isCrashed()) this.ui.webContents.send('tell', what, arg); }
  /** Something typed or clicked: here, or in a new tab. */
  visit(url: string, elsewhere: boolean) {
    this.setOverlay(null);
    const to = asUrl(url) ?? url, bare = !/^[a-z-]+:/i.test(url);
    if (elsewhere || !this.active) return this.add({ url: to, bare });
    if (this.active.copy !== null || this.active.local || this.active.pinned && this.active.site && !to.includes(this.active.site)) return this.add({ url: to, bare, opener: this.active });
    this.active.go(to, undefined, bare);
    return this.active;
  }
}
