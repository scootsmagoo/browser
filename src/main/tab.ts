import { WebContentsView, dialog, nativeImage, webFrameMain, type NavigationEntry, type WebContents, type WebPreferences } from 'electron';
import { pathToFileURL } from 'node:url';
import type { Offer } from './fill.ts';
import { bodyOf, pixels } from './body.ts';
import { filePrefs } from './files.ts';
import type { Kudzu } from './kudzu.ts';
import type { Win } from './window.ts';
import { blank } from './page.ts';
import { LOCAL, hostName, isWeb, siteOf } from '../shared/site.ts';
import { INNER, type Ask, type Changes, type Inner, type LedgerRow } from '../shared/types.ts';

export interface Saved {
  entries?: NavigationEntry[]; index?: number; inner?: Inner | null; pinned?: boolean; group?: number | null; muted?: boolean;
  trail?: number | null; way?: (number | null)[]; base?: number | null; usedAt?: number; reading?: string;
}
const strip = (u: string) => u.replace(/[?#].*$/, '');

export class Tab {
  k: Kudzu; id: number; win: Win;
  view: WebContentsView | null = null;
  /** The page that is there; and the address asked for, until there is a page from it. Only the first says who may do what. */
  url = ''; pending: string | null = null; title = ''; icon: string | null = null;
  /** One of Kudzu's own pages, shown in place of the web page. `start` is what the tab opened with: Back leads there in the end. */
  inner: Inner | null = null; start: Inner | null = null;
  entries: NavigationEntry[] = []; index = -1;
  pinned = false; group: number | null = null; muted = false; audible = false; loading = false;
  opener: Tab | null = null; usedAt = Date.now(); arrivedAt = 0;
  error: string | null = null; badCertificate: string | null = null;
  /** The trail it is on; the trail's page for each step of its history; and where it branched off. */
  trail: number | null = null; way: (number | null)[] = []; base: number | null = null;
  been = new Set<string>(); hops = new Set<string>(); // sites in its history, and sites it was only sent through
  ledger = new Map<string, LedgerRow>(); changes: Changes | null = null; read = false; dirty = false; pointed = '';
  offer: Offer | null = null;
  asks: (Ask & { key: string; done: (yes: boolean | null) => void })[] = [];
  waiting: ((now: boolean) => void)[] = []; // questions in a dialog, until this tab is in front
  copy: number | null = null; // the remembered page this shows
  local = false; // a file on this computer
  popupsBlocked = 0;
  page = blank();
  #gestureAt = 0; #visit = 0; #upgrade: { from: string; timer: NodeJS.Timeout } | null = null; #leaving = ''; #going = '';

  constructor(k: Kudzu, win: Win, id: number, saved: Saved = {}) {
    this.k = k; this.win = win; this.id = id;
    this.inner = saved.inner ?? null; this.start = this.inner;
    this.entries = saved.entries ?? []; this.index = saved.index ?? this.entries.length - 1;
    this.pinned = !!saved.pinned; this.group = saved.group ?? null; this.muted = !!saved.muted;
    this.trail = win.private ? null : saved.trail ?? null; this.way = saved.way ?? []; this.base = saved.base ?? null; this.usedAt = saved.usedAt ?? Date.now();
    this.page.want = saved.reading ?? '';
    const at = this.entries[this.index];
    this.local = !!at?.url.startsWith('file:');
    if (at) { this.url = at.url; this.title = at.title; this.icon = this.#storedIcon(at.url); }
    for (const e of this.entries) this.been.add(siteOf(e.url));
  }
  get wc(): WebContents | null { const wc = this.view?.webContents as WebContents | undefined /* gone from the view once destroyed */; return wc && !wc.isDestroyed() ? wc : null; }
  /** What is looked at: the reader, where it is open over the page. */
  get face(): WebContents | null { return this.page.reader?.view.webContents ?? this.wc; }
  get site() { return this.copy ? '' : siteOf(this.url); }
  get shown() { return this.pending ?? this.url; }
  get awake() { return !!this.view; }
  get node() { return this.trail === null ? null : this.way[this.index] ?? null; }
  hadGesture(ms = 5000) { return Date.now() - this.#gestureAt < ms; }
  row(site: string) {
    let row = this.ledger.get(site);
    if (!row) this.ledger.set(site, row = { site, requests: 0, blocked: 0, received: 0, sent: 0 });
    return row;
  }
  save(): Saved {
    // The page state of each step holds its scroll position and half-written forms. Thirty steps are plenty.
    const cut = Math.max(0, this.index - 29);
    return { entries: this.entries.length || !this.pending ? this.entries.slice(cut, this.index + 10) : [{ url: this.pending, title: '' }], index: this.entries.length ? this.index - cut : 0, inner: this.inner, pinned: this.pinned, group: this.group, muted: this.muted,
      trail: this.trail, way: this.way.slice(cut), base: this.base, usedAt: this.usedAt, reading: this.page.reader?.url || this.page.want || undefined };
  }

  // Loading -------------------------------------------------------------------------------------------------------------
  /** Give the tab a page to draw in, picking its history up where it was. */
  wake() {
    if (this.view) return;
    this.#attach(new WebContentsView({ webPreferences: this.#prefs() }));
    if (this.entries.length) {
      this.loading = true;
      this.wc!.navigationHistory.restore({ entries: this.entries, index: this.index }).catch(() => { /* did-fail-load has it */ });
    }
  }
  /** Take over a page that another page opened, so that the two can still talk. */
  adopt(options: Electron.BrowserWindowConstructorOptions & { webContents?: WebContents }) {
    this.inner = this.start = null;
    this.#attach(new WebContentsView({ webContents: options.webContents, webPreferences: options.webPreferences } as Electron.WebContentsViewConstructorOptions));
    return this.wc!;
  }
  #prefs(): WebPreferences {
    if (this.copy) return { session: this.k.sites.copies, sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false };
    if (this.local) return filePrefs(this.k);
    return { session: this.win.private ? this.k.sites.secret : this.k.sites.main, preload: this.k.pagePreload, sandbox: true, contextIsolation: true, nodeIntegration: false,
      nodeIntegrationInSubFrames: true /* only lets preloads into frames, where extensions need them; still sandboxed */, plugins: true /* the PDF viewer */, spellcheck: this.k.store.settings.spellcheck, autoplayPolicy: 'document-user-activation-required', safeDialogs: true, additionalArguments: this.k.store.settings.gpc ? ['--gpc'] : [],
      disableBlinkFeatures: 'DocumentPictureInPictureAPI' /* says yes and shows nothing; without it sites float the video alone */, focusOnNavigation: false /* or a page beside the active one takes the keyboard by going somewhere */,
      ...this.k.face.prefs() };
  }
  /** `bare`: typed without a scheme, so that nobody has said it is https. */
  go(url: string, referrer?: string, bare = false) {
    if (!isWeb(url) && !/^(view-source:http|chrome-extension:)/.test(url)) return;
    this.#endUpgrade();
    if (bare && url.startsWith('https:') && !LOCAL.test(new URL(url).hostname)) {
      const plain = url.replace(/^https:/, 'http:');
      if (this.k.sites.plainHttp.has(new URL(url).hostname)) url = plain; else this.upgrading(plain, 10_000);
    }
    this.wake();
    this.inner = null; this.error = null; this.pending = url; this.loading = true;
    this.wc!.loadURL(url, referrer ? { httpReferrer: referrer } : {}).catch(() => { /* did-fail-load has it */ });
    this.win.layout(); this.win.push();
  }
  goCopy(id: number) {
    this.copy = id; this.inner = null;
    this.wake();
    const page = this.k.memory.page(id)!;
    this.url = page.url; this.title = page.title;
    this.wc!.loadURL(pathToFileURL(this.k.memory.file(id)).href).catch(() => {});
    this.win.layout(); this.win.push();
  }
  goInner(page: Inner) { this.inner = page; if (!this.view) this.start = page; this.win.layout(); this.changed(); }

  get canBack() { return !!this.page.reader || (this.inner ? this.view !== null && this.inner !== this.start : !!this.wc?.navigationHistory.canGoBack() || this.start !== null && !!this.view); }
  get canForward() { return this.inner ? this.view !== null && this.inner === this.start && this.entries.length > 0 : !!this.wc?.navigationHistory.canGoForward(); }
  step(by: -1 | 1) {
    this.wake();
    const history = this.wc!.navigationHistory;
    if (this.page.reader && by < 0 && !this.inner) return void this.k.page.read(this, false);
    if (this.inner) { if (by < 0 ? this.canBack : this.canForward) { this.inner = null; this.win.layout(); this.changed(); } return; }
    if (by < 0 && !history.canGoBack() && this.start && this.view) return this.goInner(this.start);
    if (by < 0 ? history.canGoBack() : history.canGoForward()) { this.error = null; if (by < 0) history.goBack(); else history.goForward(); this.win.layout(); }
  }
  stepTo(index: number) { this.wake(); this.inner = null; this.error = null; this.wc!.navigationHistory.goToIndex(index); this.win.layout(); }
  reload(hard = false) {
    if (this.inner) return this.win.push();
    this.wake(); this.error = null;
    if (hard) this.wc!.reloadIgnoringCache(); else this.wc!.reload();
    this.win.layout(); this.win.push();
  }
  /** An http page is on its way to https instead. If that does not answer, http it is. */
  upgrading(from: string, ms = 5000) {
    this.#endUpgrade();
    this.#upgrade = { from, timer: setTimeout(() => this.#downgrade(), ms) };
  }
  #endUpgrade() { if (this.#upgrade) clearTimeout(this.#upgrade.timer); this.#upgrade = null; }
  #downgrade() {
    const up = this.#upgrade;
    if (!up) return false;
    this.#endUpgrade();
    this.k.sites.plainHttp.add(new URL(up.from).hostname);
    if (this.k.sites.guard?.up) void this.k.sites.tellGuard().then(() => this.go(up.from)); else this.go(up.from);
    return true;
  }
  stop() { this.#endUpgrade(); this.pending = null; this.wc?.stop(); this.win.push(); }
  /** What was being loaded is a download. A tab that was opened for nothing else has done its work. */
  downloading() {
    this.#endUpgrade(); this.pending = null;
    const wc = this.wc;
    if (wc && !this.entries.length && !wc.mainFrame.url) setImmediate(() => { if (this.wc !== wc) return; if (this.win.tabs.length > 1 || this.win.peek === this) this.close(true); else this.goInner('start'); });
    this.win.push();
  }
  mute(on: boolean) { this.muted = on; this.wc?.setAudioMuted(on); this.changed(); }
  /** Give its memory back. History, scroll position and forms come back when it is shown again. */
  sleep() {
    const wc = this.wc;
    if (!wc || this.copy) return;
    this.remember();
    this.#detach();
    wc.close();
    this.loading = this.audible = false;
    this.changed();
  }
  close(force = false) {
    const wc = this.wc;
    if (wc) { if (!this.copy) this.remember(); wc.close({ waitForBeforeUnload: !force }); } else this.win.drop(this);
  }
  #detach() {
    const view = this.view;
    this.view = null; this.k.page.gone(this);
    if (view) { this.win.root.removeChildView(view); this.k.byContents.delete(this.#wcId); }
  }
  #wcId = 0;
  remember() { const h = this.copy ? null : this.wc?.navigationHistory; if (h?.length() && h.getEntryAtIndex(h.getActiveIndex())?.url) { this.entries = h.getAllEntries(); this.index = h.getActiveIndex(); } }
  changed() { this.win.saveTab(this); this.win.push(); }

  #attach(view: WebContentsView) {
    this.view = view;
    const wc = view.webContents, live = () => this.view === view;
    this.#wcId = wc.id;
    this.k.byContents.set(wc.id, this);
    view.setBackgroundColor('#ffffff');
    this.win.root.addChildView(view, 0);
    if (this.muted) wc.setAudioMuted(true);
    if (!this.copy) wc.setWebRTCIPHandlingPolicy(this.k.store.settings.webrtc ? 'default_public_interface_only' : 'default');
    if (!this.copy && !this.local && !this.win.private && this.win.peek !== this) this.k.extensions?.tabAdded(wc, this.win.base);
    this.k.page.attached(this, wc);

    wc.on('did-start-navigation', d => { if (d.isMainFrame && !d.isSameDocument) {
      this.#leaving = this.url; this.#going = d.url; this.badCertificate = null;
      if (this.pending !== null && d.initiator && strip(d.url) !== strip(this.pending)) { this.pending = null; this.win.push(); } // the page went somewhere instead: the bar does not go on saying where you wanted to go
    } });
    // Every document may have stored something; and a redirect is a site you were sent through.
    wc.on('did-frame-navigate', (_e, url) => { const site = siteOf(url); if (site && site === this.site && !this.win.private && !this.copy) this.k.sites.stored(new URL(url).origin, site); });
    wc.on('did-redirect-navigation', d => { if (d.isMainFrame && this.#going) this.hops.add(siteOf(this.#going)); if (d.isMainFrame) this.#going = d.url; });
    wc.on('did-navigate', (_e, url) => { if (live()) this.#arrive(url, false); });
    wc.on('did-navigate-in-page', (_e, url, isMain) => { if (isMain && live()) this.#arrive(url, true); });
    wc.on('did-frame-navigate', (_e, _url, code, _text, isMain, process, routing) => { if (live()) this.k.filler.arrived(this, isMain ? null : webFrameMain.fromId(process, routing)?.frameTreeNodeId ?? -1, code); });
    wc.on('page-title-updated', (_e, title) => {
      if (!live() || this.copy) return;
      this.title = title;
      if (this.#visit) this.k.store.run('update visits set title=? where id=?', title, this.#visit);
      if (this.node !== null) {
        this.k.store.run('update nodes set title=? where id=?', title, this.node);
        this.k.store.run("update trails set title=? where id=? and title=''", title, this.trail);
      }
      this.changed();
    });
    wc.on('page-favicon-updated', (_e, urls) => void this.#fetchIcon(urls));
    wc.on('did-start-loading', () => { if (live()) { this.loading = true; this.win.push(); } });
    wc.on('did-stop-loading', () => { if (live()) {
      this.loading = false; this.remember();
      if (this.pending !== null) { // stopped, or there was nothing to show: the page before is still the one there
        this.pending = null;
        if (!this.entries.length && !this.error && !wc.mainFrame.url) this.goInner('start');
      }
      this.changed(); if (!this.error && !this.copy && !this.inner) void this.k.memory.compare(this); this.k.filler.settled(this); } });
    wc.on('did-fail-load', (_e, code, text, url, isMain) => {
      if (!isMain || !live()) return;
      // Aborted: replaced by something newer, stopped, or a download. Not to be tried again over http.
      if (code === -3) { if (this.#upgrade && URL.canParse(url) && new URL(url).hostname === new URL(this.#upgrade.from).hostname && !this.loading) this.#endUpgrade(); return; }
      if (code !== -105 && code !== -106 /* no such name, no network: http has neither */ && this.#downgrade()) return;
      this.#endUpgrade(); this.pending = null;
      if (isWeb(url)) { this.url = url; this.title = new URL(url).host; }
      this.error = `${text || 'ERR_FAILED'} (${code})`; this.loading = false;
      this.win.layout(); this.win.push();
    });
    wc.on('render-process-gone', (_e, why) => { if (live() && why.reason !== 'clean-exit') { this.error = `The page's process ended (${why.reason}).`; this.win.layout(); this.win.push(); } });
    wc.on('audio-state-changed', e => { this.audible = e.audible; this.k.media.heard(this); this.win.push(); });
    wc.on('dom-ready', () => { if (!this.copy) void this.k.applyMods(wc); });
    wc.on('before-input-event', (e, input) => { if (input.type === 'keyDown') this.#gestureAt = Date.now(); if (this.k.filler.key(this, input)) return e.preventDefault(); if (this.win.shortcut(input)) e.preventDefault(); });
    wc.on('input-event', (_e, input) => {
      if (input.type === 'mouseMove' || input.type === 'mouseLeave') this.edge(input);
      if (input.type !== 'mouseDown' && input.type !== 'mouseUp') return;
      this.#gestureAt = Date.now();
      if (input.type === 'mouseDown') this.win.turnTo(this);
      // Chromium takes these two through the page's history by itself, unless the page wants them. Before its first page is ours.
      if (input.type === 'mouseUp' && (input as Electron.MouseInputEvent).button as string === 'back' && !wc.navigationHistory.canGoBack()) setImmediate(() => live() && this.step(-1));
    });
    wc.on('context-menu', (_e, p) => this.k.menus.page(this, p));
    wc.on('enter-html-full-screen', () => { this.win.turnTo(this); this.win.pageFullscreen(true); });
    wc.on('leave-html-full-screen', () => this.win.pageFullscreen(false));
    wc.on('found-in-page', (_e, r) => this.win.tell('found', { at: r.activeMatchOrdinal, of: r.matches }));
    wc.on('update-target-url', (_e, url) => { if (this.win.shows(this)) this.win.tell('hover', url); });
    wc.on('zoom-changed', (_e, dir) => this.win.zoom(dir === 'in' ? 1 : -1, this));
    wc.on('focus', () => { if (live()) this.win.turnTo(this); }); // a click inside a frame from elsewhere is seen only by this
    wc.on('will-prevent-unload', e => {
      this.win.show(this);
      const leave = dialog.showMessageBoxSync(this.win.base, { message: `Leave ${isWeb(this.url) ? hostName(this.url) : 'this page'}?`, detail: 'What you have entered there may be lost.', buttons: ['Leave', 'Stay'], defaultId: 1, cancelId: 1 });
      if (leave === 0) return e.preventDefault();
      this.#endUpgrade(); this.pending = null;
      this.win.leaving?.(true); this.win.push();
    });
    wc.on('destroyed', () => { this.k.byContents.delete(this.#wcId); if (live()) { this.view = null; this.k.page.gone(this); this.win.drop(this); } });
    wc.setWindowOpenHandler(d => this.#opens(d));
    this.k.face.attached(this, wc);
    if (this.copy || this.local) wc.on('will-navigate', e => { if (this.local && e.url.startsWith('file:')) return; e.preventDefault(); if (isWeb(e.url)) this.win.open(e.url, { opener: this }); }); // a link in a copy leads to the live web
  }
  /** The pointer moved over the page, or left it. */
  edge(input: Electron.InputEvent) { if (!this.win.side) this.win.edge(input.type === 'mouseMove' && (input as Electron.MouseInputEvent).x < 2 && this.view!.getBounds().x < 2); }
  #opens({ url, features, disposition }: Electron.HandlerDetails): Electron.WindowOpenHandlerResponse {
    if (this.copy || this.local) { if (isWeb(url)) setImmediate(() => this.win.open(url, { opener: this })); return { action: 'deny' }; }
    const popupsOk = isWeb(this.url) && this.k.sites.allowed(new URL(this.url).origin, 'popups', this.win.private);
    if (!this.hadGesture() && !popupsOk) { this.popupsBlocked++; this.win.push(); return { action: 'deny' }; }
    if (url && !isWeb(url) && !/^(about:blank|blob:|data:|view-source:)/.test(url) && !(url.startsWith('chrome-extension:') && this.url.startsWith('chrome-extension:'))) return { action: 'deny' };
    if (!popupsOk) this.#gestureAt = 0; // one press, one window
    return { action: 'allow', outlivesOpener: true, createWindow: options => {
      if (disposition === 'new-window' && features) return this.k.openWindow({ private: this.win.private, popup: options }).tabs[0].wc!;
      const tab = disposition === 'new-window' ? this.k.openWindow({ private: this.win.private, empty: true }).add({ adopt: options })
        : this.win.add({ adopt: options, opener: this, show: disposition !== 'background-tab' });
      return tab.wc!;
    } };
  }

  /** The page settled on an address. */
  #arrive(url: string, inPage: boolean) {
    if (this.copy) return;
    const { store, sites } = this.k, history = this.wc!.navigationHistory, at = history.getActiveIndex(), site = siteOf(url), before = this.entries[this.index]?.url ?? '';
    // A step already in the history is somewhere you go back to, not a visit.
    const known = this.entries[at]?.url === url, replaced = !known && at === this.index && this.entries.length > 0;
    this.#endUpgrade();
    this.k.page.arrived(this, url, inPage, known);
    this.url = url; this.pending = null; this.error = null; this.badCertificate = null;
    if (siteOf(before) !== site) this.unasked(); // the questions were another site's
    if (!inPage) { for (const w of this.waiting.splice(0)) w(false); this.dirty = false; this.title = history.getEntryAtIndex(at)?.title || ''; this.popupsBlocked = 0; this.icon = this.#storedIcon(url); }
    if (!inPage || strip(before) !== strip(url)) { this.read = false; this.changes = null; this.arrivedAt = Date.now(); }
    if (this.offer && !this.offer.sites.includes(site)) this.offer = null;
    if (site) {
      this.been.add(site);
      if (!this.win.private) {
        sites.stored(new URL(url).origin, site);
        if (!known && (!inPage || strip(before) !== strip(url))) this.#visit = store.visit(url, site, this.title);
        const via = !inPage && !known && this.#leaving ? sites.signedInVia(this, this.#leaving, url) : null;
        if (via) this.offer = { origin: new URL(url).origin, username: '', password: '', update: false, via, what: 'login', label: '', sites: [site] };
      }
      // A site you were only sent through forgets you at once.
      const hops = [...this.hops].filter(s => !this.been.has(s));
      this.hops.clear();
      if (!this.win.private) sites.release(hops, 0);
    }
    if (this.trail !== null && !this.win.private && isWeb(url)) this.#follow(url, at, known, replaced, inPage && strip(before) === strip(url));
    this.entries = history.getAllEntries(); this.index = at;
    this.win.layout(); this.changed();
    if (!inPage && this.win.active === this && !this.win.overlay) this.win.focus();
  }
  /** Find or grow this step's page on the trail. */
  #follow(url: string, at: number, known: boolean, replaced: boolean, samePage: boolean) {
    const { store } = this.k;
    if (known && this.way[at]) return;
    if (samePage || replaced) {
      const node = this.way[replaced ? at : this.index];
      if (node) { store.run('update nodes set url=?, site=? where id=?', url, siteOf(url), node); this.way.length = at; this.way[at] = node; return; }
    }
    const parent = this.way[at - 1] ?? this.base;
    const again = store.nodes(this.trail!).find(n => n.parent === parent && n.url === url);
    this.way.length = at;
    this.way[at] = again?.id ?? store.addNode(this.trail!, parent, url, this.title);
  }

  #storedIcon(url: string) { return isWeb(url) ? this.k.store.one<{ data: string }>('select data from icons where origin=?', new URL(url).origin)?.data ?? null : null; }
  async #fetchIcon(urls: string[]) {
    const wc = this.wc, page = this.url;
    if (!wc || !isWeb(page) || this.copy) return;
    for (const url of urls.slice(0, 3)) {
      try {
        const stop = new AbortController(), late = setTimeout(() => stop.abort(), 8000), res = url.startsWith('data:') ? await fetch(url) : await wc.session.fetch(url, { signal: stop.signal, credentials: 'omit' });
        let type = (res.headers.get('content-type') ?? '').split(';')[0], data: Buffer | null = null;
        if (res.ok && type.startsWith('image/')) data = await bodyOf(res, 1_500_000);
        clearTimeout(late); if (!data) stop.abort();
        if (!data?.length) continue;
        if (data.length > 12_000 && type !== 'image/svg+xml' && pixels(data) < 20e6) {
          const small = nativeImage.createFromBuffer(data);
          if (!small.isEmpty()) { data = Buffer.from(small.resize({ width: 32, height: 32, quality: 'best' }).toPNG()); type = 'image/png'; }
        }
        if (data.length > 100_000) continue;
        const icon = `data:${type};base64,${data.toString('base64')}`;
        if (!this.win.private) this.k.store.run('insert or replace into icons values(?,?,?)', new URL(page).origin, icon, Date.now());
        if (URL.canParse(this.url) && new URL(this.url).origin === new URL(page).origin) { this.icon = icon; this.win.push(); }
        return;
      } catch { /* the next one, or a leaf */ }
    }
  }

  // Asking, and signing in ----------------------------------------------------------------------------------------------
  /** Null when it was never answered: the page went, or asked for too much at once. The same question twice is one. */
  ask(q: { text: string; detail: string; yes: string; no: string }): Promise<boolean | null> {
    if (this.win.peek === this) return Promise.resolve(null); // only looked at: it gets nothing
    const key = JSON.stringify(q), same = this.asks.find(a => a.key === key);
    if (same) return new Promise(done => { const { done: first } = same; same.done = yes => { first(yes); done(yes); }; });
    if (this.asks.length > 3) return Promise.resolve(null);
    return new Promise(done => { this.asks.push({ id: Date.now() + Math.random(), ...q, key, done }); this.win.layout(); this.win.push(); });
  }
  /** Take back what has not been answered. */
  unasked() { for (const a of this.asks.splice(0)) a.done(null); }
  answer(yes: boolean) { this.asks.shift()?.done(yes); this.win.layout(); this.win.push(); }
  /** A question in a dialog, put once this tab is the one in front and nothing else is being asked. */
  inFront(d: Parameters<Win['askFor']>[0]): Promise<Record<string, string> | null> {
    if (this.win.peek === this || this.waiting.length > 3) return Promise.resolve(null);
    return new Promise(done => { this.waiting.push(now => { if (now) void this.win.askFor(d, this).then(done); else done(null); }); this.win.nextAsk(); });
  }
  /** Is this what the page itself loads, or something from its own site? */
  owns(url: string) { return strip(url) === strip(this.#going) || !!this.site && siteOf(url) === this.site; }

  // Trails --------------------------------------------------------------------------------------------------------------
  /** Draw this tab's history as a trail from here on, what it has already been through included. */
  track() {
    if (this.trail !== null || !this.entries.length || this.win.private) return;
    const { store } = this.k;
    this.trail = store.addTrail(this.title);
    let parent: number | null = null;
    this.way = this.entries.map((e, i) => i > this.index || !isWeb(e.url) ? null : (parent = store.addNode(this.trail!, parent, e.url, e.title)));
    this.group = null; this.pinned = false;
    this.changed();
  }
  untrack() { this.trail = null; this.way = []; this.base = null; this.changed(); }
  label() { return this.inner ? INNER[this.inner] : this.title || this.shown.replace(/^https?:\/\/(www\.)?/, '') || 'New tab'; }
}
