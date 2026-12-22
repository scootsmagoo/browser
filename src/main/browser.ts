import { app, BaseWindow, BrowserWindow, Menu, WebContentsView, clipboard, dialog, ipcMain, nativeTheme, powerMonitor, shell,
  type OnBeforeRequestListenerDetails, type LoadURLOptions, type Input, type WebContents, type Session, session } from 'electron';
import { createHash, randomUUID } from 'node:crypto';
import { appendFile, mkdir, readFile, rm, stat } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Jars, type Jar } from './jars.ts';
import { Shield } from './shield.ts';
import type { PageRow, Store } from './store.ts';
import type { Vault } from './vault.ts';
import { asUrl, isWeb, searchUrl, siteOf } from '../shared/site.ts';
import { passageDiff } from '../shared/diff.ts';
import type { Changes, Current, Found, LedgerRow, State } from '../shared/types.ts';

export const SIDE = 280, BAR = 48, NOTICE = 52;
const READ_MS = 8_000;            // how long a page is looked at before it counts as read
const SLEEP_MS = 30 * 60_000;     // an open leaf nobody looks at gives its memory back
const HOP_MS = 1_200;             // a page that moves on by itself this fast was a redirect, not a stop
const HEADLESS = app.commandLine.getSwitchValue('ozone-platform') === 'headless'; // Electron 45 crashes drawing window buttons there
const COPY = /^kudzu:\/\/page\/(\d+)$/;

interface Pane { view: WebContentsView; jar: Jar | null; crossing: string | null }
interface Leaf {
  id: number; trail: number; node: number | null; usedAt: number;
  pane: Pane | null; next: Pane | null;    // `next` is a page on its way in another jar; the old one stays up until it arrives
  intent: number | null;                    // the node a load is for, when it is a step along the vine and not a new shoot
  loading: boolean; error: string | null; arrivedAt: number; gestureAt: number;
  been: Set<string>;                        // sites this tab has a page of in its history since the start: their jars stay
  hops: Set<string>;                        // sites it was only sent through on the way
  guest: string | null; swapping: number | null; dirty: boolean; read: boolean; pointed: string;
  ledger: Map<string, LedgerRow>; changes: Changes | null;
  half: string; offer: { origin: string; username: string; password: string; update: boolean } | null;
}
type Login = { username: string; password?: string };

export class Browser {
  win: BaseWindow; ui: WebContentsView;
  store: Store; vault: Vault; jars: Jars; shield: Shield; dir: string;
  leaves = new Map<number, Leaf>();
  current: Leaf | null = null;
  overlay: string | null = null;
  finding = false; fullscreen = false;
  #byContents = new Map<number, Leaf>();
  #closed: { trail: number; node: number }[] = [];
  #copies: Session | null = null;
  #dirty = false;

  constructor(opts: { store: Store; vault: Vault; dir: string; ui: string; preload: string }) {
    this.store = opts.store; this.vault = opts.vault; this.dir = opts.dir;
    this.pagePreload = join(opts.preload, 'page.cjs');
    this.shield = new Shield(id => this.#shieldUp(this.#byContents.get(id)));
    this.jars = new Jars(this.store, this.dir, jar => this.#setupJar(jar));
    this.win = new BaseWindow({
      width: 1440, height: 920, minWidth: 900, minHeight: 560, title: 'Kudzu', backgroundColor: this.#ground(),
      titleBarStyle: 'hidden', ...(HEADLESS ? {} : { titleBarOverlay: this.#titleBar() }),
    });
    this.ui = new WebContentsView({ webPreferences: { preload: join(opts.preload, 'ui.cjs'), sandbox: true } });
    this.ui.setBackgroundColor('#00000000');
    this.win.contentView.addChildView(this.ui);
    this.ui.webContents.on('before-input-event', (e, input) => { if (this.#shortcut(input)) e.preventDefault(); });
    this.ui.webContents.on('will-navigate', e => e.preventDefault());
    this.ui.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    this.ui.webContents.loadFile(opts.ui);
    this.ui.webContents.on('did-finish-load', () => this.push());
    this.win.on('resize', () => this.layout());
    nativeTheme.on('updated', () => { if (!HEADLESS) this.win.setTitleBarOverlay(this.#titleBar()); this.win.setBackgroundColor(this.#ground()); });
    this.#listen();
    this.layout();
    setInterval(() => this.#tick(), 1000);
  }
  pagePreload: string;
  #ground() { return nativeTheme.shouldUseDarkColors ? '#17211f' : '#c9d6cf'; }
  #titleBar() { return { color: this.#ground(), symbolColor: nativeTheme.shouldUseDarkColors ? '#dce7dc' : '#1b3029', height: BAR - 1 }; }

  // Trails and leaves ---------------------------------------------------------------------------------------------------
  restore() {
    for (const row of this.store.all<{ id: number; trail: number; node: number | null; used_at: number }>('select * from leaves order by id'))
      this.leaves.set(row.id, this.#leaf(row.id, row.trail, row.node, row.used_at));
    const last = [...this.leaves.values()].sort((a, b) => b.usedAt - a.usedAt)[0];
    if (last) this.show(last); else this.plant();
  }
  #leaf(id: number, trail: number, node: number | null, usedAt = Date.now()): Leaf {
    return { id, trail, node, usedAt, pane: null, next: null, intent: null, loading: false, error: null, arrivedAt: 0, gestureAt: 0,
      been: new Set(), hops: new Set(), guest: null, swapping: null, dirty: false, read: false, pointed: '', ledger: new Map(), changes: null, half: '', offer: null };
  }
  #sprout(trail: number, node: number | null) {
    const id = this.store.run('insert into leaves(trail, node, used_at) values(?,?,?)', trail, node, Date.now());
    const leaf = this.#leaf(id, trail, node);
    this.leaves.set(id, leaf);
    return leaf;
  }
  /** A new tab: the start page, or a URL. */
  plant(url?: string, show = true, referrer?: string) {
    const bare = [...this.leaves.values()].find(l => l.node === null && !l.next && !l.pane); // one empty tab is enough
    const leaf = bare || this.#sprout(this.store.addTrail(), null);
    if (show) this.show(leaf);
    if (url) this.go(leaf, url, { referrer });
    this.push();
    return leaf;
  }
  /** Open a link beside the page it is on: a branch when that page is on a trail, else simply another tab. */
  branch(from: Leaf, url: string, show: boolean) {
    if (!this.store.tracked(from.trail)) return this.plant(url, show, this.#node(from)?.url);
    const leaf = this.#sprout(from.trail, from.node);
    leaf.arrivedAt = 1; // it did not hop here
    if (show) this.show(leaf);
    this.go(leaf, url, { referrer: this.#node(from)?.url });
    this.push();
    return leaf;
  }
  /** Show this tab's history as a trail from here on, everything it has already been through included. */
  track(leaf: Leaf) { this.store.run('update trails set tracked=1 where id=?', leaf.trail); this.push(); }
  /** Back to ordinary tabs. Each open end takes the way it came with it. */
  untrack(trail: number) {
    const [, ...others] = [...this.leaves.values()].filter(l => l.trail === trail);
    for (const leaf of others) {
      const way = [];
      for (let n = this.#node(leaf); n; n = n.parent ? this.store.node(n.parent) : undefined) way.unshift(n);
      leaf.trail = this.store.addTrail();
      let last: number | null = null;
      for (const n of way) {
        last = this.store.addNode(leaf.trail, last, n.url, n.site);
        this.store.run('update nodes set title=?, at=?, dwell=? where id=?', n.title, n.at, n.dwell, last);
      }
      this.store.run('update leaves set trail=?, node=? where id=?', leaf.trail, last, leaf.id);
      this.store.run('update trails set title=? where id=?', way.at(-1)?.title ?? '', leaf.trail);
      leaf.node = last; leaf.intent = null;
    }
    this.store.run('update trails set tracked=0 where id=?', trail);
    this.push();
  }
  /** Sites no open tab has been to any more lose what they stored. */
  #release(sites: Iterable<string>) {
    const open = [...this.leaves.values()];
    for (const site of sites) if (!open.some(l => l.been.has(site) || l.hops.has(site))) void this.jars.compost(site);
  }
  show(leaf: Leaf) {
    if (this.finding) this.find(null);
    this.current = leaf;
    leaf.usedAt = Date.now();
    this.store.run('update leaves set used_at=? where id=?', leaf.usedAt, leaf.id);
    const node = this.#node(leaf);
    if (node && !leaf.pane && !leaf.next && !leaf.error) this.go(leaf, node.url, { node: node.id });
    this.layout();
    this.#focus();
    this.push();
  }
  close(leaf: Leaf) {
    if (leaf.node !== null) this.#closed.push({ trail: leaf.trail, node: leaf.node });
    this.#drop(leaf, 'pane'); this.#drop(leaf, 'next');
    this.leaves.delete(leaf.id);
    this.store.run('delete from leaves where id=?', leaf.id);
    const siblings = [...this.leaves.values()].filter(l => l.trail === leaf.trail);
    if (!siblings.length) {
      this.store.run('update trails set closed_at=? where id=?', Date.now(), leaf.trail);
      this.store.run('delete from trails where id=? and not exists(select 1 from nodes where trail=trails.id)', leaf.trail);
    }
    this.#release([...leaf.been, ...leaf.hops]);
    if (this.current === leaf) {
      const recent = (siblings.length ? siblings : [...this.leaves.values()]).sort((a, b) => b.usedAt - a.usedAt)[0];
      this.current = null;
      if (recent) this.show(recent); else this.plant();
    }
    this.push();
  }
  /** Go to a page already on a vine: its open leaf if it has one, else wake it as a new leaf there. */
  revive(nodeId: number) {
    const node = this.store.node(nodeId);
    if (!node) return;
    const open = [...this.leaves.values()].find(l => l.node === nodeId);
    if (open) return this.show(open);
    const here = this.current;
    if (here && here.trail === node.trail && here.node !== null && this.#isAncestor(nodeId, here.node)) return this.go(here, node.url, { node: nodeId });
    this.store.run('update trails set closed_at=null where id=?', node.trail);
    this.show(this.#sprout(node.trail, nodeId));
  }
  reopen() { const last = this.#closed.pop(); if (last && this.store.node(last.node)) this.revive(last.node); }
  openTrail(id: number) {
    const open = [...this.leaves.values()].filter(l => l.trail === id).sort((a, b) => b.usedAt - a.usedAt)[0];
    if (open) return this.show(open);
    const node = this.store.nodes(id).at(-1);
    if (node) this.revive(node.id);
  }
  #isAncestor(a: number, of: number) {
    for (let n = this.store.node(of); n; n = n.parent ? this.store.node(n.parent) : undefined) if (n.id === a) return true;
    return false;
  }
  #node(leaf: Leaf) { return leaf.node === null ? undefined : this.store.node(leaf.node); }
  #setNode(leaf: Leaf, node: number) { leaf.node = node; this.store.run('update leaves set node=? where id=?', node, leaf.id); }

  // Loading -------------------------------------------------------------------------------------------------------------
  go(leaf: Leaf, url: string, opts: { node?: number; referrer?: string; load?: LoadURLOptions } = {}) {
    const copy = COPY.exec(url);
    if (!copy && !isWeb(url)) return;
    leaf.intent = opts.node ?? null;
    leaf.error = null;
    this.#drop(leaf, 'next');
    const jar = copy ? null : this.jars.for(siteOf(url));
    if (jar && !leaf.been.has(jar.site)) leaf.hops.add(jar.site);
    let pane = leaf.pane;
    if (!pane || pane.jar !== jar || copy) pane = leaf.next = this.#pane(leaf, jar);
    pane.crossing = opts.referrer && siteOf(opts.referrer) !== siteOf(url) ? opts.referrer : null;
    const target = copy ? pathToFileURL(this.#file(+copy[1], 'mhtml')).href : url;
    const load: LoadURLOptions = { ...opts.load };
    // Another site learns which site you came from, never the page; and nothing when stepping down to plain http.
    if (opts.referrer && isWeb(opts.referrer) && !(opts.referrer.startsWith('https:') && url.startsWith('http:')))
      load.httpReferrer = pane.crossing ? new URL(opts.referrer).origin + '/' : opts.referrer;
    leaf.loading = true;
    pane.view.webContents.loadURL(target, load).catch(() => { /* did-fail-load has it */ });
    this.layout();
    this.push();
  }
  step(leaf: Leaf, by: -1 | 1) {
    const node = this.#node(leaf);
    if (!node) return;
    const to = by < 0 ? (node.parent ? this.store.node(node.parent) : undefined)
      : this.store.nodes(leaf.trail).filter(n => n.parent === node.id).at(-1);
    if (!to) return;
    const history = leaf.pane?.view.webContents.navigationHistory;
    // The engine's own back keeps the scroll position and half-filled forms; it only reaches pages in the same jar.
    if (history && !leaf.error && history.canGoToOffset(by) && history.getEntryAtIndex(history.getActiveIndex() + by)?.url === to.url) {
      leaf.intent = to.id;
      history.goToOffset(by);
    } else this.go(leaf, to.url, { node: to.id });
  }
  reload(leaf: Leaf) {
    const node = this.#node(leaf);
    if (!node) return;
    if (leaf.pane && !leaf.error) { leaf.intent = node.id; leaf.pane.view.webContents.reload(); } else this.go(leaf, node.url, { node: node.id });
  }

  #pane(leaf: Leaf, jar: Jar | null): Pane {
    const view = new WebContentsView({ webPreferences: {
      session: jar ? jar.session : this.#copySession(), sandbox: true, contextIsolation: true, nodeIntegration: false,
      ...(jar ? { preload: this.pagePreload } : { javascript: false }),
    } });
    const pane: Pane = { view, jar, crossing: null };
    view.setBackgroundColor('#ffffff');
    const wc = view.webContents;
    const id = wc.id;
    this.#byContents.set(id, leaf);
    wc.once('destroyed', () => this.#byContents.delete(id));
    const mine = () => leaf.pane === pane || leaf.next === pane;

    wc.on('did-navigate', (_e, url) => {
      if (!mine()) return;
      if (leaf.next === pane) { this.#drop(leaf, 'pane'); leaf.pane = pane; leaf.next = null; }
      pane.crossing = null;
      leaf.error = null; leaf.dirty = false; leaf.read = false; leaf.changes = null;
      if (leaf.guest !== siteOf(url)) leaf.guest = null;
      if (leaf.offer && siteOf(leaf.offer.origin) !== siteOf(url)) leaf.offer = null;
      if (jar) this.#arrive(leaf, url); else if (leaf.intent !== null) { this.#setNode(leaf, leaf.intent); leaf.intent = null; leaf.arrivedAt = Date.now(); } else this.#arriveCopy(leaf, url);
      this.layout(); this.push();
      if (this.current === leaf) this.#focus();
    });
    wc.on('did-navigate-in-page', (_e, url, isMain) => { if (isMain && mine() && jar) { this.#arrive(leaf, url, true); this.push(); } });
    wc.on('page-title-updated', (_e, title) => {
      if (leaf.pane !== pane || leaf.node === null) return;
      this.store.run('update nodes set title=? where id=?', title, leaf.node);
      this.store.run(`update trails set title=? where id=? and (title='' or (select count(*) from nodes where trail=trails.id) = 1)`, title, leaf.trail);
      this.push();
    });
    wc.on('did-start-loading', () => { if (mine()) { leaf.loading = true; this.push(); } });
    wc.on('did-stop-loading', () => { if (mine()) { leaf.loading = false; this.push(); if (jar && leaf.pane === pane && !leaf.error) void this.#compare(leaf, pane); } });
    wc.on('did-fail-load', (_e, code, text, url, isMain) => {
      if (isMain && leaf.swapping === id && (code === -3 || code === -20)) { leaf.swapping = null; return; } // it goes on in another jar
      if (!isMain || !mine() || code === -3 /* aborted: replaced by something newer, or a download */) {
        if (isMain && leaf.next === pane) { this.#drop(leaf, 'next'); leaf.loading = false; this.push(); }
        return;
      }
      if (leaf.next === pane) { this.#drop(leaf, 'pane'); leaf.pane = pane; leaf.next = null; }
      if (isWeb(url)) this.#arrive(leaf, url);
      leaf.error = `${text || 'ERR_FAILED'} (${code})`;
      leaf.loading = false;
      this.layout(); this.push();
    });
    wc.on('render-process-gone', (_e, why) => { if (mine() && why.reason !== 'clean-exit') { leaf.error = `The page's process ended (${why.reason}).`; this.layout(); this.push(); } });
    wc.on('dom-ready', () => { if (jar) void this.#applyMods(wc); });
    wc.on('before-input-event', (e, input) => { if (input.type === 'keyDown') leaf.gestureAt = Date.now(); if (this.#shortcut(input)) e.preventDefault(); });
    wc.on('input-event', (_e, input) => { if (input.type === 'mouseDown') leaf.gestureAt = Date.now(); });
    wc.on('context-menu', (_e, p) => this.#menu(leaf, wc, p));
    wc.on('enter-html-full-screen', () => { this.fullscreen = true; this.layout(); });
    wc.on('leave-html-full-screen', () => { this.fullscreen = false; this.layout(); });
    wc.on('found-in-page', (_e, r) => this.tell('found', { at: r.activeMatchOrdinal, of: r.matches }));
    wc.setWindowOpenHandler(({ url, features, disposition }) => {
      if (Date.now() - leaf.gestureAt > 3000) return { action: 'deny' }; // nobody clicked: a pop-up
      // A sized window is a sign-in or payment pop-up that talks back to its opener, so it has to share the opener's jar.
      if (disposition === 'new-window' && features && (isWeb(url) || url === 'about:blank'))
        return { action: 'allow', overrideBrowserWindowOptions: { autoHideMenuBar: true, webPreferences: { sandbox: true, preload: undefined } } };
      if (isWeb(url)) setImmediate(() => this.branch(leaf, url, disposition !== 'background-tab'));
      return { action: 'deny' };
    });
    wc.on('did-create-window', popup => this.#popup(popup, leaf));
    return pane;
  }
  /** Pop-ups have no address bar, so the title says where they are and in whose jar. */
  #popup(popup: BrowserWindow, leaf: Leaf) {
    const name = () => { try { popup.setTitle(`${new URL(popup.webContents.getURL()).host} (opened by ${this.#node(leaf)?.site ?? 'a page'})`); } catch { popup.setTitle('Pop-up'); } };
    popup.on('page-title-updated', e => { e.preventDefault(); name(); });
    popup.webContents.on('did-navigate', name);
    popup.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  }
  #drop(leaf: Leaf, which: 'pane' | 'next') {
    const pane = leaf[which];
    leaf[which] = null;
    if (!pane) return;
    this.win.contentView.removeChildView(pane.view);
    if (!pane.view.webContents.isDestroyed()) pane.view.webContents.close();
  }

  /** The page settled on a URL: find or grow its node on the vine. */
  #arrive(leaf: Leaf, url: string, inPage = false) {
    const now = Date.now(), site = siteOf(url), node = this.#node(leaf);
    const intent = leaf.intent;
    leaf.intent = null;
    const strip = (u: string) => u.replace(/[?#].*$/, '');
    if (intent !== null && this.store.node(intent)) {
      this.#setNode(leaf, intent);
    } else if (node && (node.url === url || (inPage && strip(node.url) === strip(url)))) {
      this.store.run('update nodes set url=? where id=?', url, node.id);
      if (inPage) return;
    } else if (node?.parent && this.store.node(node.parent)?.url === url) {
      this.#setNode(leaf, node.parent); // the page called history.back()
    } else {
      const children = node ? this.store.nodes(leaf.trail).filter(n => n.parent === node.id) : [];
      const again = children.find(n => n.url === url);
      const hopped = node && !children.length && leaf.arrivedAt > 1 && now - leaf.arrivedAt < HOP_MS && leaf.gestureAt < leaf.arrivedAt
        && ![...this.leaves.values()].some(l => l !== leaf && l.node === node.id);
      if (again) this.#setNode(leaf, again.id);
      else if (hopped) this.store.run('update nodes set url=?, site=?, title=? where id=?', url, site, '', node.id);
      else this.#setNode(leaf, this.store.addNode(leaf.trail, node?.id ?? null, url, site));
    }
    if (node?.site !== site || !inPage) this.store.visit(site);
    leaf.arrivedAt = now; leaf.read = false;
    // A site you were only bounced through forgets you at once.
    leaf.been.add(site);
    if (leaf.pane?.jar) leaf.been.add(leaf.pane.jar.site);
    const hops = [...leaf.hops].filter(s => !leaf.been.has(s));
    leaf.hops.clear();
    this.#release(hops);
    if (inPage) leaf.changes = null;
  }
  #arriveCopy(leaf: Leaf, file: string) {
    const page = this.store.one<PageRow>('select * from pages where id=?', Number(/(\d+)\.mhtml$/.exec(file)?.[1]));
    if (!page) return;
    const node = this.store.addNode(leaf.trail, leaf.node, `kudzu://page/${page.id}`, page.site);
    this.store.run('update nodes set title=? where id=?', page.title, node);
    this.store.run(`update trails set title=? where id=? and title=''`, page.title, leaf.trail);
    this.#setNode(leaf, node);
    leaf.arrivedAt = Date.now();
  }

  // Jars at work --------------------------------------------------------------------------------------------------------
  #setupJar(jar: Jar) {
    const s = jar.session;
    this.shield.guard(s);
    s.webRequest.onBeforeRequest((d, cb) => {
      const leaf = d.webContentsId === undefined ? undefined : this.#byContents.get(d.webContentsId);
      if (d.resourceType === 'mainFrame') {
        const swap = leaf && this.#mustSwap(leaf, jar, d);
        if (swap) {
          // Stopped first: a load that is only cancelled puts an error page over the one you are on, which a download leaves you with.
          leaf.swapping = d.webContentsId!; d.webContents?.stop(); cb({ cancel: true }); setImmediate(swap);
        } else { leaf?.ledger.clear(); cb({}); }
        return;
      }
      const row = leaf && this.#ledger(leaf, d.url);
      if (row) { row.requests++; row.sent += d.uploadData?.reduce((n, u) => n + (u.bytes?.length ?? 0), 0) ?? 0; }
      if (!this.shield.engine || !this.#shieldUp(leaf)) return cb({});
      // Many sites hide the referrer, and without the page's address the engine cannot tell a third party from the site itself.
      const from = leaf && this.#node(leaf)?.url;
      this.shield.engine.onBeforeRequest(from ? { ...d, referrer: from } : d, answer => {
        if (row && (answer.cancel || answer.redirectURL)) { row.blocked++; this.pushSoon(); }
        cb(answer);
      });
    });
    s.webRequest.onBeforeSendHeaders((d, cb) => {
      const leaf = d.webContentsId === undefined ? undefined : this.#byContents.get(d.webContentsId);
      const from = d.resourceType === 'mainFrame' && [leaf?.next, leaf?.pane].find(p => p?.view.webContents.id === d.webContentsId)?.crossing;
      if (!from) return cb({});
      void this.#crossSiteHeaders(s, d.url, d.method, from, d.requestHeaders).then(requestHeaders => cb({ requestHeaders }), () => cb({ cancel: true }));
    });
    s.webRequest.onCompleted(d => {
      const leaf = d.webContentsId === undefined ? undefined : this.#byContents.get(d.webContentsId);
      if (!leaf || d.resourceType === 'mainFrame' || d.fromCache) return;
      const size = Object.entries(d.responseHeaders ?? {}).find(([k]) => k.toLowerCase() === 'content-length')?.[1];
      const row = this.#ledger(leaf, d.url);
      if (row) row.received += Number(size?.[0]) || 0;
      this.pushSoon();
    });
    const quiet = new Set(['fullscreen', 'clipboard-sanitized-write', 'pointerLock']);
    const granted = new Set<string>();
    s.setPermissionCheckHandler((_wc, permission, origin) => quiet.has(permission) || granted.has(permission + ' ' + origin.replace(/\/$/, '')));
    s.setPermissionRequestHandler((_wc, permission, cb, details) => {
      if (quiet.has(permission)) return cb(true);
      const asks: Record<string, string> = { geolocation: 'know where you are', notifications: 'send you notifications', media: 'use your camera or microphone', 'clipboard-read': 'read your clipboard' };
      if (!asks[permission] || !URL.canParse(details.requestingUrl)) return cb(false);
      const origin = new URL(details.requestingUrl).origin;
      if (granted.has(permission + ' ' + origin)) return cb(true);
      void dialog.showMessageBox(this.win, { message: `Let ${origin} ${asks[permission]}?`, detail: 'Until you quit Kudzu or close the last tab on this site.', buttons: ['Allow', 'Deny'], defaultId: 1, cancelId: 1 })
        .then(({ response }) => { if (response === 0) granted.add(permission + ' ' + origin); cb(response === 0); });
    });
  }
  #ledger(leaf: Leaf, url: string) {
    const site = siteOf(url);
    if (!site) return null;
    let row = leaf.ledger.get(site);
    if (!row) leaf.ledger.set(site, row = { site, requests: 0, blocked: 0, received: 0, sent: 0 });
    return row;
  }
  #shieldUp(leaf: Leaf | undefined) {
    const site = leaf && this.#node(leaf)?.site;
    return !site || (this.store.site(site)?.shield ?? 1) === 1;
  }
  /** A page load leaving the jar's site goes on in the other site's own jar. Returns how, or null to let it be. */
  #mustSwap(leaf: Leaf, jar: Jar, d: OnBeforeRequestListenerDetails): (() => void) | null {
    const to = siteOf(d.url);
    if (!to || to === jar.site) { leaf.guest = null; return null; }
    if (leaf.guest === to) return null;
    const pane = [leaf.pane, leaf.next].find(p => p?.view.webContents.id === d.webContentsId);
    const from = pane?.crossing ?? this.#node(leaf)?.url;
    let load: LoadURLOptions | undefined;
    if (d.method !== 'GET') {
      // A form posted across sites (single sign-on, payments) is sent again from the right jar. One with files in it
      // cannot be, so it stays here as this jar's guest.
      const parts = d.uploadData ?? [];
      if (d.method !== 'POST' || !parts.length || parts.some(p => p.file || p.blobUUID)) { leaf.guest = to; return null; }
      load = { postData: parts.map(p => ({ type: 'rawData' as const, bytes: p.bytes })), extraHeaders: 'Content-Type: application/x-www-form-urlencoded' };
    }
    return () => {
      if (!this.leaves.has(leaf.id)) return;
      const intent = leaf.intent ?? undefined;
      this.go(leaf, d.url, { node: intent, referrer: from && isWeb(from) ? from : jar.site ? `https://${jar.site}/` : undefined, load });
    };
  }
  /**
   * A load started by the browser counts as "typed by the user": every cookie is sent, SameSite=Strict included. But
   * this one was started by another site's page, so the cookie rules for that are put back by hand. Without this any
   * page could post a form to a kept site as you.
   */
  async #crossSiteHeaders(s: Session, url: string, method: string, from: string, headers: Record<string, string>) {
    const allowed = method === 'GET' || method === 'HEAD' ? ['no_restriction', 'lax', 'unspecified'] : ['no_restriction'];
    const jar = (await s.cookies.get({ url })).filter(c => allowed.includes(c.sameSite));
    const out = Object.fromEntries(Object.entries(headers).filter(([k]) => !/^(cookie|sec-fetch-site|origin)$/i.test(k)));
    if (jar.length) out.Cookie = jar.map(c => c.name ? `${c.name}=${c.value}` : c.value).join('; ');
    out['Sec-Fetch-Site'] = 'cross-site';
    if (method !== 'GET' && method !== 'HEAD') out.Origin = new URL(from).origin;
    return out;
  }
  /** Remembered pages open in a session with no network and no scripts. */
  #copySession() {
    if (this.#copies) return this.#copies;
    const s = this.#copies = session.fromPartition('copies');
    s.setPermissionRequestHandler((_wc, _p, cb) => cb(false));
    s.webRequest.onBeforeRequest((d, cb) => {
      const inside = /^(cid|data|blob|devtools):/.test(d.url) || d.url.startsWith(pathToFileURL(join(this.dir, 'archive') + '/').href);
      cb({ cancel: !inside });
      const leaf = d.webContentsId === undefined ? undefined : this.#byContents.get(d.webContentsId);
      if (!inside && leaf && d.resourceType === 'mainFrame' && isWeb(d.url)) setImmediate(() => this.go(leaf, d.url)); // a link in a copy leads to the live web
    });
    return s;
  }

  // Keeping and passwords -----------------------------------------------------------------------------------------------
  keep(leaf: Leaf) { if (leaf.pane?.jar) this.jars.keep(leaf.pane.jar); this.push(); }
  async unkeep(site: string) {
    const names = this.vault.list().filter(l => siteOf(l.origin) === site).length;
    const { response } = await dialog.showMessageBox(this.win, { message: `Stop keeping ${site}?`, buttons: ['Stop keeping', 'Cancel'], defaultId: 0, cancelId: 1,
      detail: `You will be signed out and everything it stored is wiped.${names ? ` Your saved password${names > 1 ? 's stay' : ' stays'} in the vault.` : ''}` });
    if (response !== 0) return;
    await this.jars.unkeep(site);
    this.#reloadSite(site);
  }
  async forget(site: string) {
    const count = this.store.one<{ n: number }>('select count(*) n from pages where site=?', site)!.n;
    const logins = this.vault.list().filter(l => siteOf(l.origin) === site);
    const { response } = await dialog.showMessageBox(this.win, { type: 'warning', message: `Forget ${site} completely?`, buttons: ['Forget it', 'Cancel'], defaultId: 1, cancelId: 1,
      detail: `Removes its visits, ${count} remembered page${count === 1 ? '' : 's'}, ${logins.length} saved login${logins.length === 1 ? '' : 's'}, your edits to it and everything it stored. This cannot be undone.` });
    if (response !== 0) return;
    for (const l of [...this.leaves.values()]) if (this.#node(l)?.site === site) this.close(l);
    await this.jars.unkeep(site);
    for (const p of this.store.all<{ id: number }>('select id from pages where site=?', site)) await this.#rmPage(p.id);
    for (const l of logins) this.vault.remove(l.id);
    await rm(this.#modFile(site), { force: true });
    // Pages after it on a vine hang on to the page before it.
    for (const n of this.store.all<{ id: number; parent: number | null }>('select id, parent from nodes where site=? order by id desc', site)) {
      this.store.run('update nodes set parent=? where parent=?', n.parent, n.id);
      this.store.run('delete from nodes where id=?', n.id);
    }
    this.store.run('delete from sites where site=?', site);
    this.store.run('delete from trails where closed_at is not null and not exists(select 1 from nodes where trail=trails.id)');
    this.push();
  }
  #reloadSite(site: string) {
    for (const l of this.leaves.values()) {
      const node = this.#node(l);
      if (node?.site !== site || !l.pane) continue;
      this.#drop(l, 'next'); this.#drop(l, 'pane');
      if (l === this.current) this.go(l, node.url, { node: node.id });
    }
    this.push();
  }
  #loginUsed(leaf: Leaf, origin: string, seen: Login) {
    if (!seen.password) { leaf.half = seen.username; return; }
    const username = seen.username || leaf.half;
    const known = this.vault.locked() ? undefined : this.vault.match(origin, username);
    if (known?.password === seen.password) { this.vault.used(known.id); return; }
    leaf.offer = { origin, username, password: seen.password, update: !!known };
    this.layout(); this.push();
  }
  acceptOffer(leaf: Leaf) {
    if (!leaf.offer) return;
    const { origin, username, password } = leaf.offer;
    this.vault.save(origin, username, password);
    leaf.offer = null;
    if (!this.store.site(siteOf(origin))?.jar) {
      const jar = leaf.pane?.jar?.site === siteOf(origin) ? leaf.pane.jar : null;
      if (jar) this.jars.keep(jar); else this.jars.keepSite(siteOf(origin));
    }
    this.layout(); this.push();
  }
  fill(leaf: Leaf, id: number) {
    const login = this.vault.get(id), frame = leaf.pane?.view.webContents.mainFrame;
    if (!login || !frame || frame.origin !== login.origin) return;
    frame.send('fill', { origin: login.origin, username: login.username, password: login.password });
    this.vault.used(id);
    this.#focus();
  }

  // Remembering ---------------------------------------------------------------------------------------------------------
  #tick() {
    const leaf = this.current, now = Date.now();
    for (const l of this.leaves.values())
      if (l !== leaf && l.pane && !l.dirty && !l.offer && now - l.usedAt > SLEEP_MS && !l.pane.view.webContents.isCurrentlyAudible()) { this.#drop(l, 'next'); this.#drop(l, 'pane'); this.push(); }
    if (!leaf || leaf.node === null || !leaf.pane || leaf.error || this.overlay) return;
    leaf.usedAt = now;
    if (!this.win.isFocused() && !process.env.KUDZU_TEST) return;
    if (powerMonitor.getSystemIdleTime() > 90) return;
    const site = this.#node(leaf)!.site;
    this.store.run('update nodes set dwell = dwell + 1000 where id=?', leaf.node);
    this.store.run('update sites set dwell = dwell + 1000, last_at = ? where site=?', now, site);
    if (!leaf.read && !leaf.loading && now - leaf.arrivedAt >= this.readMs) { leaf.read = true; void this.remember(leaf); }
  }
  readMs = Number(process.env.KUDZU_TEST && process.env.KUDZU_READ_MS) || READ_MS;

  async #extract(leaf: Leaf, pane: Pane): Promise<{ url: string; text: string; hash: string } | null> {
    const wc = pane.view.webContents, node = this.#node(leaf);
    if (!node || !isWeb(node.url) || leaf.guest || !this.store.remembers(node.site)) return null;
    const reply = 'extracted-' + randomUUID();
    const got = await new Promise<{ text: string; hasPassword: boolean } | null>(done => {
      const give = setTimeout(() => { ipcMain.removeAllListeners(reply); done(null); }, 5000);
      ipcMain.once(reply, (e, r) => { clearTimeout(give); done(e.sender === wc ? r : null); });
      wc.send('extract', reply);
    });
    // A page asking for a password is not something to keep a copy of. And it may have moved on while we asked.
    if (!got || got.hasPassword || got.text.length < 80 || leaf.pane !== pane || this.#node(leaf)?.url !== node.url) return null;
    return { url: node.url.replace(/#.*$/, ''), text: got.text, hash: createHash('sha256').update(got.text).digest('hex') };
  }
  async #compare(leaf: Leaf, pane: Pane) {
    const node = this.#node(leaf), old = node && this.store.lastPage(node.url.replace(/#.*$/, ''));
    if (!old || Date.now() - old.seen_at < (process.env.KUDZU_TEST ? 0 : 10 * 60_000)) return;
    const now = await this.#extract(leaf, pane);
    if (!now || now.hash === old.hash) return;
    const diff = passageDiff(old.text, now.text);
    if (diff.added.length || diff.removed.length) { leaf.changes = { since: old.seen_at, added: diff.added.slice(0, 60), removed: diff.removed.slice(0, 60) }; this.push(); }
  }
  /** Keep the page as it is on screen: its text for search, a full copy to open later, and a picture. */
  async remember(leaf: Leaf) {
    const pane = leaf.pane;
    if (!pane) return null;
    const got = await this.#extract(leaf, pane);
    if (!got) return null;
    const last = this.store.lastPage(got.url), now = Date.now();
    if (last?.hash === got.hash) { this.store.run('update pages set seen_at=? where id=?', now, last.id); this.push(); return last.id; }
    const node = this.#node(leaf)!;
    const id = this.store.run('insert into pages(url, site, title, at, seen_at, hash, text) values(?,?,?,?,?,?,?)', got.url, node.site, node.title || got.url, now, now, got.hash, got.text);
    this.push();
    try {
      await mkdir(join(this.dir, 'archive'), { recursive: true });
      await pane.view.webContents.savePage(this.#file(id, 'mhtml'), 'MHTML');
      if ((await stat(this.#file(id, 'mhtml'))).size > 40e6) await rm(this.#file(id, 'mhtml'));
    } catch { /* the text is kept even when the copy fails */ }
    return id;
  }
  #file(id: number, ext: string) { return join(this.dir, 'archive', `${id}.${ext}`); }
  async #rmPage(id: number) { await rm(this.#file(id, 'mhtml'), { force: true }); this.store.run('delete from pages where id=?', id); }
  async forgetPage(id: number) { await this.#rmPage(id); this.push(); }
  openCopy(id: number, leaf = this.current) {
    const page = this.store.one<PageRow>('select * from pages where id=?', id);
    if (!page) return;
    if (!leaf || leaf.node !== null) leaf = this.plant();
    this.go(leaf, existsSync(this.#file(id, 'mhtml')) ? `kudzu://page/${id}` : page.url);
  }

  // Edits to sites: plain CSS files ------------------------------------------------------------------------------------
  #modFile(site: string) { return join(this.dir, 'mods', site.replace(/[^a-z0-9.-]/gi, '_') + '.css'); }
  #modCount(site: string) { try { return (readFileSync(this.#modFile(site), 'utf8').match(/\{/g) ?? []).length; } catch { return 0; } }
  async #applyMods(wc: WebContents) {
    const css = await readFile(this.#modFile(siteOf(wc.getURL())), 'utf8').catch(() => '');
    if (css && !wc.isDestroyed()) await wc.insertCSS(css, { cssOrigin: 'user' });
  }
  async removeForGood(leaf: Leaf, selector: string) {
    const site = this.#node(leaf)?.site;
    if (!site || !selector || /[{};@]|\/\*|\*\//.test(selector)) return;
    await mkdir(join(this.dir, 'mods'), { recursive: true });
    const rule = `${selector} { display: none !important }\n`;
    await appendFile(this.#modFile(site), rule);
    await leaf.pane?.view.webContents.insertCSS(rule, { cssOrigin: 'user' });
    this.push();
  }

  // The window ----------------------------------------------------------------------------------------------------------
  layout() {
    const { width, height } = this.win.getContentBounds();
    this.ui.setBounds({ x: 0, y: 0, width, height });
    const root = this.win.contentView;
    const shown = this.current && !this.current.error ? this.current.pane : null;
    for (const leaf of this.leaves.values()) for (const pane of [leaf.pane, leaf.next])
      if (pane && pane !== shown) { pane.view.setVisible(false); if (!root.children.includes(pane.view)) root.addChildView(pane.view, 0); }
    if (shown) {
      const top = BAR + (this.current!.offer || this.finding ? NOTICE : 0);
      shown.view.setBounds(this.fullscreen ? { x: 0, y: 0, width, height } : { x: SIDE, y: top, width: Math.max(0, width - SIDE), height: Math.max(0, height - top) });
      shown.view.setVisible(true);
      if (this.overlay ? root.children.at(-1) !== this.ui : root.children.at(-1) !== shown.view) root.addChildView(this.overlay ? this.ui : shown.view);
    }
  }
  setOverlay(name: string | null) {
    if (name && this.fullscreen) return;
    this.overlay = name;
    this.layout();
    if (name) this.ui.webContents.focus(); else this.#focus();
    this.push();
  }
  #focus() {
    if (this.overlay || this.finding || !this.current?.pane || this.current.error) this.ui.webContents.focus();
    else this.current.pane.view.webContents.focus();
  }
  find(text: string | null, forward = true) {
    const wc = this.current?.pane?.view.webContents;
    if (text === null) { this.finding = false; this.tell('findOver', null); wc?.stopFindInPage('keepSelection'); this.layout(); this.#focus(); this.push(); return; }
    if (text) wc?.findInPage(text, { forward }); else wc?.stopFindInPage('clearSelection');
  }
  #zoom(by: number) {
    const wc = this.current?.pane?.view.webContents;
    if (wc) { wc.setZoomLevel(by === 0 ? 0 : Math.max(-4, Math.min(5, wc.getZoomLevel() + by * 0.5))); this.push(); }
  }
  #cycle(by: number) {
    const all = this.#ordered(), i = all.indexOf(this.current!);
    if (all.length) this.show(all[(i + by + all.length) % all.length]);
  }
  /** As the sidebar has them: tabs, then trails. */
  #ordered() {
    const on = new Map([...this.leaves.values()].map(l => [l.trail, +this.store.tracked(l.trail)]));
    return [...this.leaves.values()].sort((a, b) => on.get(a.trail)! - on.get(b.trail)! || a.trail - b.trail || a.id - b.id);
  }
  /** Returns true when the key was Kudzu's. */
  #shortcut(i: Input): boolean {
    if (i.type !== 'keyDown') return false;
    const leaf = this.current, key = i.key.toLowerCase(), mod = i.control || i.meta;
    const run = (fn: () => void) => { setImmediate(fn); return true; };
    if (key === 'escape' && this.overlay) return run(() => this.setOverlay(null));
    if (key === 'escape' && this.finding) return run(() => this.find(null));
    if (key === 'f5') return run(() => leaf && this.reload(leaf));
    if (key === 'f12' || (mod && i.shift && key === 'i')) return run(() => leaf?.pane?.view.webContents.toggleDevTools());
    if (i.alt && key === 'arrowleft') return run(() => leaf && this.step(leaf, -1));
    if (i.alt && key === 'arrowright') return run(() => leaf && this.step(leaf, 1));
    if (!mod || i.alt) return false;
    if (key === 'tab') return run(() => this.#cycle(i.shift ? -1 : 1));
    if (key === 't') return run(() => i.shift ? this.reopen() : (this.setOverlay(null), this.plant()));
    if (key === 'w') return run(() => leaf && this.close(leaf));
    if (key === 'l' || key === 'k') return run(() => this.setOverlay('palette'));
    if (key === 'r') return run(() => leaf && this.reload(leaf));
    if (key === 'f' && leaf?.pane) return run(() => { this.finding = true; this.layout(); this.ui.webContents.focus(); this.push(); this.tell('find', null); });
    if (key === '=' || key === '+') return run(() => this.#zoom(1));
    if (key === '-') return run(() => this.#zoom(-1));
    if (key === '0') return run(() => this.#zoom(0));
    return false;
  }
  #menu(leaf: Leaf, wc: WebContents, p: Electron.ContextMenuParams) {
    const items: Electron.MenuItemConstructorOptions[] = [], line = { type: 'separator' as const };
    if (isWeb(p.linkURL)) items.push(
      { label: this.store.tracked(leaf.trail) ? 'Open as a branch of this trail' : 'Open in a new tab', click: () => this.branch(leaf, p.linkURL, false) },
      ...(this.store.tracked(leaf.trail) ? [{ label: 'Open in a tab off the trail', click: () => { this.plant(p.linkURL, true, this.#node(leaf)?.url); } }] : []),
      { label: 'Copy link', click: () => clipboard.writeText(p.linkURL) }, line);
    if (p.isEditable) items.push({ role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }, line);
    else if (p.selectionText.trim()) {
      const q = p.selectionText.trim().slice(0, 200);
      items.push({ role: 'copy' }, { label: `Search for “${q.length > 30 ? q.slice(0, 30) + '…' : q}”`, click: () => this.branch(leaf, searchUrl(q), true) }, line);
    }
    if (p.mediaType === 'image' && isWeb(p.srcURL)) items.push({ label: 'Save image…', click: () => wc.downloadURL(p.srcURL) }, line);
    items.push({ label: 'Back', click: () => this.step(leaf, -1) }, { label: 'Reload', click: () => this.reload(leaf) });
    if (leaf.pane?.jar) {
      const selector = leaf.pointed;
      items.push(line, { label: 'Remember this page now', click: () => void this.remember(leaf) });
      if (selector) items.push({ label: 'Remove this for good', click: () => void this.removeForGood(leaf, selector) });
    }
    items.push(line, { label: 'Inspect', click: () => wc.inspectElement(p.x, p.y) });
    Menu.buildFromTemplate(items).popup({ window: this.win });
  }

  // Talking to the interface --------------------------------------------------------------------------------------------
  #listen() {
    const from = (e: Electron.IpcMainEvent) => {
      const leaf = this.#byContents.get(e.sender.id);
      return leaf?.pane?.view.webContents === e.sender && e.senderFrame === e.sender.mainFrame ? leaf : null;
    };
    ipcMain.on('login-used', (e, seen: Login) => {
      const leaf = from(e), origin = e.senderFrame?.origin;
      if (!leaf || leaf.guest || !origin || !(origin.startsWith('https://') || /^http:\/\/([^/]*\.)?localhost(:\d+)?$/.test(origin))) return;
      if (typeof seen?.username === 'string' && (seen.password === undefined || typeof seen.password === 'string')) this.#loginUsed(leaf, origin, seen);
    });
    ipcMain.on('dirty', e => { const leaf = from(e); if (leaf) leaf.dirty = true; });
    ipcMain.on('pointed', (e, selector) => { const leaf = from(e); if (leaf) leaf.pointed = typeof selector === 'string' ? selector.slice(0, 500) : ''; });
    ipcMain.handle('act', (e, name: string, ...args: unknown[]) => {
      if (e.sender !== this.ui.webContents) throw new Error('not yours');
      return this.act(name, args);
    });
  }
  async act(name: string, args: any[]): Promise<unknown> {
    const leaf = this.current, site = leaf && this.#node(leaf)?.site;
    switch (name) {
      case 'open': { // from the palette or the start page
        const url = args[0] as string;
        this.setOverlay(null);
        if (args[1] || !leaf) this.plant(url); else { leaf.arrivedAt = 1; this.go(leaf, url); } // you left it: not a redirect
        return;
      }
      case 'plant': this.setOverlay(null); return void this.plant();
      case 'show': { const l = this.leaves.get(args[0]); if (l) this.show(l); return; }
      case 'close': { const l = this.leaves.get(args[0]); if (l) this.close(l); return; }
      case 'closeTrail': for (const l of [...this.leaves.values()]) if (l.trail === args[0]) this.close(l); return;
      case 'track': return leaf ? this.track(leaf) : undefined;
      case 'untrack': return this.untrack(args[0]);
      case 'revive': this.setOverlay(null); return this.revive(args[0]);
      case 'trail': this.setOverlay(null); return this.openTrail(args[0]);
      case 'copy': this.setOverlay(null); return this.openCopy(args[0], args[1] ? null : leaf);
      case 'back': return leaf ? this.step(leaf, -1) : undefined;
      case 'forward': return leaf ? this.step(leaf, 1) : undefined;
      case 'reload': return leaf ? this.reload(leaf) : undefined;
      case 'stop': (leaf?.next ?? leaf?.pane)?.view.webContents.stop(); return;
      case 'overlay': return this.setOverlay(args[0]);
      case 'find': return this.find(args[0], args[1]);
      case 'ask': return this.ask(args[0]);
      case 'sites': return this.store.sites();
      case 'keep': return leaf ? this.keep(leaf) : undefined;
      case 'unkeep': return site ? this.unkeep(site) : undefined;
      case 'forget': this.setOverlay(null); return site ? this.forget(site) : undefined;
      case 'remember': if (site) { this.store.run('update sites set remember=? where site=?', args[0] ? 1 : 0, site); if (leaf) leaf.read = false; this.push(); } return;
      case 'shield': if (site && leaf) { this.store.run('update sites set shield=? where site=?', args[0] ? 1 : 0, site); this.reload(leaf); } return;
      case 'editMods': if (site) await shell.openPath(this.#modFile(site)); return;
      case 'offer': if (leaf) { if (args[0]) this.acceptOffer(leaf); else { leaf.offer = null; this.layout(); this.push(); } } return;
      case 'fill': return leaf ? this.fill(leaf, args[0]) : undefined;
      case 'logins': return this.vault.list();
      case 'reveal': return this.vault.get(args[0])?.password;
      case 'copyPassword': { const l = this.vault.get(args[0]); if (l) clipboard.writeText(l.password); return; }
      case 'removeLogin': this.vault.remove(args[0]); return this.push();
      case 'importLogins': return this.#importLogins();
    }
  }
  async #importLogins() {
    const why = this.vault.locked();
    if (why) throw new Error(why);
    const { filePaths } = await dialog.showOpenDialog(this.win, { title: 'Passwords exported from another browser', filters: [{ name: 'CSV', extensions: ['csv'] }], properties: ['openFile'] });
    if (!filePaths[0]) return null;
    const origins = this.vault.importCsv(await readFile(filePaths[0], 'utf8'));
    for (const site of new Set(origins.map(siteOf))) this.jars.keepSite(site);
    this.push();
    return { count: origins.length, file: filePaths[0] };
  }
  /** What the palette shows for what has been typed. */
  ask(text: string): Found[] {
    const q = text.trim(), low = q.toLowerCase(), out: Found[] = [];
    const open: Found[] = this.#ordered().flatMap(l => {
      const n = this.#node(l);
      return n && l !== this.current && (n.title + ' ' + n.url).toLowerCase().includes(low) ? [{ kind: 'leaf' as const, id: l.id, title: n.title || n.url, detail: n.site }] : [];
    });
    if (!q) return open.slice(0, 8);
    const url = asUrl(q);
    const sites = this.store.sites().filter(s => s.site.includes(low)).sort((a, b) => b.visits - a.visits).slice(0, 3)
      .map((s): Found => ({ kind: 'site', title: s.site, detail: `${s.visits} visit${s.visits === 1 ? '' : 's'}`, url: `https://${s.site}/`, at: s.last }));
    if (url) out.push({ kind: 'go', title: url, detail: 'Go there', url });
    if (!url && sites[0]?.title.startsWith(low)) out.push(sites.shift()!);
    out.push({ kind: 'search', title: q, detail: 'Search with DuckDuckGo', url: searchUrl(q) });
    out.push(...open.slice(0, 4), ...sites);
    out.push(...this.store.search(q).map((p): Found => ({ kind: 'page', id: p.id, title: p.title, detail: p.bit, url: p.url, at: p.at })));
    out.push(...this.store.all<{ id: number; title: string; closed_at: number }>(
      `select distinct t.id, t.title, t.closed_at from trails t join nodes n on n.trail=t.id where t.closed_at is not null and t.tracked
       and instr(lower(t.title || ' ' || n.title || ' ' || n.url), ?) order by t.closed_at desc limit 5`, low)
      .map((t): Found => ({ kind: 'trail', id: t.id, title: t.title || 'Untitled trail', detail: `${this.store.nodes(t.id).length} pages`, at: t.closed_at })));
    const seen = new Set(out.map(f => f.url));
    out.push(...this.store.all<{ url: string; title: string; site: string; at: number }>(
      `select url, title, site, max(at) at from nodes where url like 'http%' and instr(lower(title || ' ' || url), ?) group by url order by at desc limit 12`, low)
      .filter(n => !seen.has(n.url)).slice(0, 5).map((n): Found => ({ kind: 'past', title: n.title || n.url, detail: n.site, url: n.url, at: n.at })));
    return out;
  }
  state(): State {
    const trails = this.store.all<{ id: number; title: string; tracked: number }>('select id, title, tracked from trails where closed_at is null order by tracked, id')
      .map(t => ({ ...t, tracked: !!t.tracked }));
    return {
      overlay: this.overlay, vaultLocked: this.vault.locked(),
      kept: this.store.all<{ site: string }>('select site from sites where jar is not null').map(r => r.site),
      trails: trails.map(t => ({ ...t, nodes: this.store.nodes(t.id), leaves: this.#ordered().filter(l => l.trail === t.id)
        .map(l => ({ id: l.id, node: l.node, awake: !!(l.pane || l.next), loading: l.loading })) })).filter(t => t.leaves.length),
      current: this.current && this.#current(this.current),
    };
  }
  #current(leaf: Leaf): Current {
    const node = this.#node(leaf), url = node?.url ?? '', web = isWeb(url) ? new URL(url) : null, copy = COPY.exec(url);
    const page = copy ? this.store.one<PageRow>('select * from pages where id=?', +copy[1]) : web ? this.store.lastPage(url.replace(/#.*$/, '')) : undefined;
    const row = node && this.store.site(node.site);
    return {
      leaf: leaf.id, trail: leaf.trail, tracked: this.store.tracked(leaf.trail), url, title: node?.title ?? '', site: node?.site ?? '', host: web?.host ?? '', secure: web?.protocol === 'https:',
      loading: leaf.loading, error: leaf.error, canBack: !!node?.parent, canForward: !!node && this.store.nodes(leaf.trail).some(n => n.parent === node.id),
      jar: copy ? 'copy' : !node ? 'none' : row?.jar ? 'kept' : 'throwaway', guest: leaf.guest,
      remember: !!node && this.store.remembers(node.site), remembered: !copy && page ? page.id : null, shield: (row?.shield ?? 1) === 1, mods: node ? this.#modCount(node.site) : 0,
      ledger: [...leaf.ledger.values()].sort((a, b) => b.blocked - a.blocked || b.requests - a.requests), changes: leaf.changes,
      logins: web && !leaf.guest ? this.vault.forOrigin(web.origin) : [], offer: leaf.offer && { username: leaf.offer.username, update: leaf.offer.update },
      copyOf: copy && page ? { url: page.url, at: page.at } : null, zoom: leaf.pane ? Math.round(leaf.pane.view.webContents.getZoomFactor() * 100) : 100,
    };
  }
  push() {
    if (this.#dirty) return;
    this.#dirty = true;
    setTimeout(() => {
      this.#dirty = false;
      if (this.win.isDestroyed() || this.ui.webContents.isDestroyed()) return;
      this.ui.webContents.send('state', this.state());
      this.win.setTitle(`${(this.current && this.#node(this.current)?.title) || 'New tab'} · Kudzu`);
    }, 16);
  }
  #soon: NodeJS.Timeout | null = null;
  pushSoon() { this.#soon ??= setTimeout(() => { this.#soon = null; this.push(); }, 300); }
  tell(what: string, arg: unknown) { this.ui.webContents.send('tell', what, arg); }
}
