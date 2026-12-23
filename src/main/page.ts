import { ClipboardItem, WebContentsView, app, clipboard, ipcMain, nativeImage, nativeTheme, shell, type Input, type MenuItemConstructorOptions, type WebContents } from 'electron';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Kudzu } from './kudzu.ts';
import type { Tab } from './tab.ts';
import type { Win } from './window.ts';
import { Translator, known } from './translate.ts';
import { wholePage } from './picture.ts';
import { languageOf, normal } from '../shared/language.ts';
import { lookCss, readerHtml, spoken } from '../shared/reader.ts';
import { isWeb, siteOf } from '../shared/site.ts';
import type { PageInfo } from '../shared/types.ts';

interface Reading { url: string; view: WebContentsView; css: string; /** For reading aloud. */ words: { lang: string; parts: string[] } }
/** What a tab's page can have done with it. */
export interface PageState {
  article: boolean; language: string | null;
  /** The reader over the page; and one left by a link, which Back comes to again. */
  reader: Reading | null; left: Reading | null; /** Open the reader once this address is there. */ want: string;
  turned: { run: number; from: string; to: string; step: 'fetching' | 'working' | 'done'; part: number; error: string | null; stop: AbortController; out: number } | null;
  /** Translated here, and so on to the next page of the site. */ follow: { site: string; from: string; to: string } | null;
  dark: boolean;
}
export const blank = (): PageState => ({ article: false, language: null, reader: null, left: null, want: '', turned: null, follow: null, dark: false });
const bare = (u: string) => u.replace(/#.*$/, '');
const RTL = /^(ar|fa|he|ur|ug)$/;
/** Chrome's steps. */
const ZOOMS = [25, 33, 50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200, 250, 300, 400, 500];
type Item = MenuItemConstructorOptions;

/** Things done with a page: reading it in peace, translating it, darkening it, taking pictures of it. */
export class Page {
  k: Kudzu; translator: Translator;
  #run = 0; #font = ''; #picture = new WeakMap<Win, { png: Buffer; name: string; path?: string }>();
  constructor(k: Kudzu) {
    this.k = k; this.translator = new Translator(k.dir);
    k.store.db.exec('create table if not exists page_choices(site text primary key, dark int)');
    const from = (e: Electron.IpcMainEvent) => { const tab = k.byContents.get(e.sender.id); return tab && tab.wc === e.sender && !tab.copy && e.senderFrame === e.sender.mainFrame ? tab : null; };
    ipcMain.on('page:seen', (e, seen) => { const tab = from(e); if (tab) this.#seen(tab, seen); });
    ipcMain.on('page:translate', (e, ask) => { const tab = from(e); if (tab) void this.#translate(tab, ask); });
    ipcMain.on('page:translating', (e, on) => { const tab = from(e), t = tab?.page.turned; if (tab && t && t.run === on?.run && t.step !== 'fetching') { t.step = on.state === 'done' ? 'done' : 'working'; tab.win.push(); } });
    nativeTheme.on('updated', () => { for (const tab of k.tabs()) for (const r of [tab.page.reader, tab.page.left]) if (r) void this.#dress(r); });
  }

  // The life of a tab -------------------------------------------------------------------------------------------------------
  attached(tab: Tab, wc: WebContents) { if (!tab.copy) this.#darken(tab, wc, tab.pending ?? tab.url); }
  /** The page settled on an address. `known`: a step of its history. */
  arrived(tab: Tab, url: string, inPage: boolean, known: boolean) {
    const p = tab.page, stay = p.reader?.url === bare(url);
    if (inPage && stay) return;
    if (p.reader) { // left by a link, it is there for Back; loaded anew, it is made anew
      if (stay) { this.#drop(p.reader); p.want = bare(url); } else { this.#drop(p.left); p.left = p.reader; }
      p.reader = null;
    }
    if (known && p.left?.url === bare(url)) { p.reader = p.left; p.left = null; }
    if (inPage) { p.article = false; tab.wc?.send('page:look'); return; }
    p.article = false; p.language = null;
    if (p.turned) { p.turned.stop.abort(); p.turned = null; }
    if (p.follow && p.follow.site !== siteOf(url)) p.follow = null;
    if (p.want !== bare(url)) p.want = '';
    if (tab.wc) this.#darken(tab, tab.wc, url);
  }
  /** The tab gives its page up. */
  gone(tab: Tab) {
    const p = tab.page;
    if (p.reader) p.want = p.reader.url;
    this.#drop(p.reader); this.#drop(p.left); p.turned?.stop.abort();
    Object.assign(p, blank(), { want: p.want, follow: p.follow });
  }
  views(tab: Tab) { return [tab.view, tab.page.reader?.view, tab.page.left?.view].filter(v => !!v); }
  current(tab: Tab): PageInfo {
    const p = tab.page, t = p.turned, { settings } = this.k.store, to = this.#target();
    const foreign = !!p.language && known(p.language) && p.language !== to && !this.#mine().has(p.language) && !settings.translateNever.includes(p.language);
    return { article: p.article, reading: !!p.reader, language: p.language, offer: settings.translate && foreign, target: to, dark: p.dark,
      translated: t && { from: t.from, to: t.to, step: t.step, part: t.part, error: t.error } };
  }
  /** Languages of the person's own, as the system has them: never offered to be translated. */
  #mine() { return new Set([this.#target(), ...app.getPreferredSystemLanguages().map(normal)]); }
  #target() { return this.k.store.settings.translateTo || app.getPreferredSystemLanguages().map(normal).find(known) || 'en'; }

  #seen(tab: Tab, seen: { article?: unknown; lang?: unknown; sample?: unknown } | null) {
    const p = tab.page, was = p.language;
    p.article = seen?.article === true;
    // Once translated, the page's words are no longer its own.
    if (!p.turned) p.language = languageOf(typeof seen?.lang === 'string' ? seen.lang.slice(0, 20) : '', typeof seen?.sample === 'string' ? seen.sample.slice(0, 8000) : '');
    if (p.want && p.want === bare(tab.url)) { p.want = ''; if (!p.reader) void this.read(tab, true); }
    if (!p.turned && p.language && p.language !== was) {
      const f = p.follow, { settings } = this.k.store, to = this.#target();
      if (f && f.from === p.language) void this.translate(tab, f.from, f.to);
      else if (settings.translateAlways.includes(p.language) && p.language !== to && !this.translator.missing(p.language, to).length) void this.translate(tab, p.language, to);
    }
    tab.win.push();
  }

  // The reader ----------------------------------------------------------------------------------------------------------------
  /**
   * The article, set again from an allow-list, in a view of its own over the page: scripts are off there, and it has the page's
   * address, so that pictures load as they would for the page. The page itself waits underneath as it was.
   */
  async read(tab: Tab, on = !tab.page.reader) {
    const p = tab.page, wc = tab.wc, url = bare(tab.url);
    if (!on) { this.#drop(p.reader); p.reader = null; if (tab.win.overlay === 'reader') tab.win.setOverlay(null); tab.win.layout(); if (tab === tab.win.active) tab.win.focus(); tab.changed(); return true; }
    if (!wc || p.reader || tab.copy || tab.error || tab.inner || !isWeb(url)) return false;
    const reply = 'article-' + randomUUID();
    const got = await new Promise<Record<string, unknown> | null>(done => {
      const give = setTimeout(() => { ipcMain.removeAllListeners(reply); done(null); }, 8000);
      ipcMain.once(reply, (e, a) => { clearTimeout(give); done(e.sender === wc && e.senderFrame === wc.mainFrame && a && typeof a === 'object' ? a : null); });
      wc.send('page:article', reply);
    });
    if (tab.wc !== wc || bare(tab.url) !== url || p.reader) return false;
    if (!got || !Array.isArray(got.body) || !got.body.length) { tab.win.tell('hover', 'There is no article to be found on this page.'); return false; }
    this.#font ||= readFileSync(join(import.meta.dirname, 'ui/fonts/overpass.woff2')).toString('base64');
    const html = readerHtml({ url, title: got.title, byline: got.byline, lang: got.lang, rtl: got.rtl, body: got.body }, this.#font);
    const view = new WebContentsView({ webPreferences: { session: tab.win.private ? this.k.sites.secret : this.k.sites.main, sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false, spellcheck: false } });
    const title = typeof got.title === 'string' ? got.title.slice(0, 300) : '', words = { lang: (p.turned ? p.turned.to : p.language) ?? 'en', parts: [...spoken([title]), ...spoken(got.body)] };
    const r: Reading = { url, view, css: '', words }, here = view.webContents;
    p.reader = r;
    this.k.byContents.set(here.id, tab); // its pictures are the page's, to the shield as well
    here.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
    here.on('will-navigate', e => { e.preventDefault(); if (isWeb(e.url)) tab.go(e.url, url); });
    here.setWindowOpenHandler(d => { if (isWeb(d.url)) setImmediate(() => tab.win.open(d.url, { opener: tab, show: d.disposition !== 'background-tab' })); return { action: 'deny' }; });
    here.on('before-input-event', (e, input) => { if (tab.win.shortcut(input)) e.preventDefault(); });
    here.on('focus', () => tab.win.turnTo(tab));
    here.on('input-event', (_e, input) => { if (input.type === 'mouseMove' || input.type === 'mouseLeave') tab.edge(input); if (input.type === 'mouseDown') tab.win.turnTo(tab); const { button } = input as Electron.MouseInputEvent; if (input.type === 'mouseUp' && (button as string === 'back' || button as string === 'forward')) tab.step(button as string === 'back' ? -1 : 1); });
    here.on('context-menu', (_e, m) => this.k.menus.page(tab, m));
    here.on('found-in-page', (_e, f) => tab.win.tell('found', { at: f.activeMatchOrdinal, of: f.matches }));
    here.on('update-target-url', (_e, to) => { if (tab.win.shows(tab)) tab.win.tell('hover', to); });
    here.on('zoom-changed', (_e, dir) => this.zoom(tab, dir === 'in' ? 1 : -1));
    here.on('render-process-gone', () => { if (p.reader === r) void this.read(tab, false); });
    here.on('did-finish-load', () => void this.#dress(r));
    view.setVisible(false);
    tab.win.root.addChildView(view, 0);
    await here.loadURL('data:text/html;charset=utf-8;base64,' + Buffer.from(html).toString('base64'), { baseURLForDataURL: url }).catch(() => { /* a picture's trouble is not the article's */ });
    if (p.reader !== r || here.isDestroyed()) return false;
    await this.#dress(r);
    tab.win.layout(); if (tab === tab.win.active) tab.win.focus();
    tab.changed();
    return true;
  }
  async #dress(r: Reading) {
    const wc = r.view.webContents, { reader } = this.k.store.settings, dark = nativeTheme.shouldUseDarkColors;
    if (wc.isDestroyed()) return;
    r.view.setBackgroundColor(reader.paper === 'sepia' ? '#f4ead7' : reader.paper === 'dark' || reader.paper === 'kudzu' && dark ? '#17211f' : '#fbfcf9');
    const old = r.css;
    r.css = await wc.insertCSS(lookCss(reader, dark)).catch(() => '');
    if (old && !wc.isDestroyed()) await wc.removeInsertedCSS(old).catch(() => {});
  }
  #drop(r: Reading | null) {
    if (!r) return;
    const wc = r.view.webContents, tab = this.k.byContents.get(wc.id);
    this.k.byContents.delete(wc.id);
    if (tab && !tab.win.base.isDestroyed()) tab.win.root.removeChildView(r.view);
    if (!wc.isDestroyed()) wc.close();
  }

  // Translation -----------------------------------------------------------------------------------------------------------------
  /** `yes`: fetch what is needed for it, as the person has just agreed to. */
  async translate(tab: Tab, from: string, to: string, yes = false) {
    const p = tab.page, wc = tab.wc;
    if (!wc || tab.copy || tab.inner || !known(from) || !known(to) || from === to || !isWeb(tab.url)) return;
    const need = this.translator.missing(from, to);
    if (need.length && !yes) { if (tab === tab.win.active) tab.win.setOverlay('translate'); return; }
    if (p.reader) await this.read(tab, false); // it is made of the page's words
    this.original(tab);
    const t = p.turned = { run: ++this.#run, from, to, step: need.length ? 'fetching' as const : 'working' as const, part: 0, error: null, stop: new AbortController(), out: 0 } as NonNullable<PageState['turned']>;
    tab.win.push();
    try {
      if (need.length) await this.translator.fetch(need, !tab.win.private, part => { t.part = part; tab.win.pushSoon(); }, t.stop.signal);
    } catch (e) {
      if (p.turned !== t) return;
      if (t.stop.signal.aborted) p.turned = null; else t.error = `It could not be fetched: ${(e as Error).message}.`;
      tab.win.push(); return;
    }
    if (p.turned !== t || tab.wc !== wc) return;
    t.step = 'working'; p.language = from; p.follow = { site: tab.site, from, to };
    wc.send('translate', t.run, to, RTL.test(to));
    if (tab === tab.win.active && tab.win.overlay === 'translate') tab.win.setOverlay(null);
    tab.win.push();
  }
  original(tab: Tab) {
    const p = tab.page;
    p.follow = null;
    if (!p.turned) return;
    p.turned.stop.abort(); p.turned = null;
    tab.wc?.send('translate-undo'); tab.win.push();
  }
  async #translate(tab: Tab, ask: { run?: unknown; id?: unknown; texts?: unknown } | null) {
    const t = tab.page.turned, wc = tab.wc!;
    if (!t || t.step === 'fetching' || ask?.run !== t.run || typeof ask.id !== 'number' || !Array.isArray(ask.texts) || ask.texts.length > 24 || t.out >= 2) return;
    const texts = ask.texts.map(x => ({ text: typeof x?.text === 'string' ? x.text.slice(0, 20_000) : '', marked: x?.marked === true }));
    if (texts.some(x => !x.text.trim())) return;
    t.out++;
    let got: (string | null)[] = [];
    try { got = await this.translator.translate(t.from, t.to, texts); } catch (e) { if (tab.page.turned === t) { t.error = `The translator failed: ${(e as Error).message}.`; tab.win.push(); } } finally { t.out--; }
    if (tab.page.turned === t && !wc.isDestroyed()) wc.send('translated', t.run, ask.id, got);
  }

  // Dark pages -------------------------------------------------------------------------------------------------------------------
  wantsDark(site: string) { const own = this.k.store.one<{ dark: number | null }>('select dark from page_choices where site=?', site)?.dark ?? null; return own === null ? this.k.store.settings.darkPages : !!own; }
  /** The engine's own way: pages are asked for their dark theme, and what is still light is darkened as it is drawn. Dark ones are left alone. */
  #darken(tab: Tab, wc: WebContents, url: string) {
    const site = siteOf(url), on = isWeb(url) && (this.#secretDark.get(tab.win.private ? site : ' ') ?? this.wantsDark(site));
    if (on === tab.page.dark) return;
    tab.page.dark = on;
    tab.view?.setBackgroundColor(on ? '#121212' : '#ffffff');
    try {
      if (!wc.debugger.isAttached()) wc.debugger.attach('1.3');
      void Promise.all([wc.debugger.sendCommand('Emulation.setAutoDarkModeOverride', on ? { enabled: true } : {}), wc.debugger.sendCommand('Emulation.setEmulatedMedia', { features: on ? [{ name: 'prefers-color-scheme', value: 'dark' }] : [] })]).catch(() => { /* the page has gone */ });
    } catch (e) { console.error('dark pages:', (e as Error).message); }
  }
  #secretDark = new Map<string, boolean>(); // chosen in private windows
  setDark(tab: Tab, on: boolean) {
    if (!tab.site) return;
    if (tab.win.private) this.#secretDark.set(tab.site, on);
    else if (on === this.k.store.settings.darkPages) this.k.store.run('delete from page_choices where site=?', tab.site); else this.k.store.run('insert or replace into page_choices values(?,?)', tab.site, on ? 1 : 0);
    this.darkenAll();
  }
  darkenAll() { for (const t of this.k.tabs()) if (t.wc && !t.copy) { this.#darken(t, t.wc, t.url); t.win.push(); } }
  /** The last private window has closed. */
  endSecret() { this.#secretDark.clear(); this.translator.forgetHeld(); }
  forget(site: string) { this.k.store.run('delete from page_choices where site=?', site); }

  // Zoom: Chromium keeps it for each site by itself --------------------------------------------------------------------------------
  zoom(tab: Tab, by: number) {
    const { wc } = tab;
    if (!wc) return;
    if (tab.page.reader) { const { reader } = this.k.store.settings; return this.look({ size: by === 0 ? 20 : reader.size + by }); }
    const pdf = this.pdf(tab);
    if (pdf) return void pdf.executeJavaScript(`{ const v = document.querySelector('pdf-viewer'); ${by === 0 ? 'v.viewport.setZoom(1)' : by > 0 ? 'v.onZoomIn()' : 'v.onZoomOut()'}; 0 }`).catch(() => { /* not ready for it yet */ });
    const now = Math.round(wc.getZoomFactor() * 100);
    if (by === 0) wc.setZoomLevel(this.k.face.level); else wc.setZoomFactor((by > 0 ? ZOOMS.find(z => z > now + 1) ?? 500 : ZOOMS.findLast(z => z < now - 1) ?? 25) / 100);
    this.k.face.zoomed(tab); tab.win.push();
  }
  /** Chromium's PDF viewer, where that is the page: it zooms by itself, and the page around it is only its frame. */
  pdf(tab: Tab) { return tab.wc?.mainFrame.frames.find(f => f.url.startsWith('chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/')) ?? null; }
  look(change: Partial<Kudzu['store']['settings']['reader']>) {
    const now = { ...this.k.store.settings.reader, ...change };
    this.k.set('reader', { face: now.face === 'sans' ? 'sans' : 'serif', size: Math.max(13, Math.min(34, Math.round(+now.size) || 20)), width: (['narrow', 'medium', 'wide'] as const).find(w => w === now.width) ?? 'medium', paper: (['kudzu', 'light', 'sepia', 'dark'] as const).find(x => x === now.paper) ?? 'kudzu' });
    for (const tab of this.k.tabs()) for (const r of [tab.page.reader, tab.page.left]) if (r) void this.#dress(r);
  }

  // Pictures -----------------------------------------------------------------------------------------------------------------------
  /** `area` in the page's view, in the interface's pixels. */
  async picture(win: Win, what: 'seen' | 'area' | 'whole', area?: { x: number; y: number; width: number; height: number }) {
    const tab = win.active, wc = tab?.face, view = tab?.page.reader?.view ?? tab?.view;
    if (!tab || !wc || !view || tab.inner) return null;
    let png: Buffer;
    if (what === 'whole') png = await wholePage(wc, !tab.page.reader);
    else {
      const b = view.getBounds(), n = (v: unknown, most: number) => Math.max(0, Math.min(most, Math.round(Number(v) * win.scale) || 0));
      const x = n(area?.x, b.width), y = n(area?.y, b.height), rect = what === 'area' ? { x, y, width: n(area?.width, b.width - x), height: n(area?.height, b.height - y) } : undefined;
      if (rect && (rect.width < 4 || rect.height < 4)) return null;
      png = (await wc.capturePage(rect)).toPNG();
    }
    if (!png.length) throw new Error('the page gave no picture');
    this.#picture.set(win, { png, name: (tab.title || tab.site || 'page').replace(/[/\\:*?"<>|\x00-\x1f\s]+/g, ' ').trim().slice(0, 80) });
    win.setOverlay('picture');
    return true;
  }
  letPicture(win: Win) { this.#picture.delete(win); }
  #shot(win: Win) {
    const p = this.#picture.get(win);
    if (!p) return null;
    const width = p.png.readUInt32BE(16), height = p.png.readUInt32BE(20);
    // What is long is shown by its top.
    const image = width * height < 60e6 ? nativeImage.createFromBuffer(p.png) : null, top = image && height > width * 2 ? image.crop({ x: 0, y: 0, width, height: width * 2 }) : image;
    return { width, height, bytes: p.png.length, image: top && !top.isEmpty() ? (top.getSize().width > 900 ? top.resize({ width: 900, quality: 'good' }) : top).toDataURL() : null };
  }
  async #savePicture(win: Win) {
    const p = this.#picture.get(win), { downloads, store } = this.k, folder = downloads.folder();
    if (!p) return null;
    await mkdir(folder, { recursive: true });
    let path = join(folder, `${p.name}.png`);
    for (let i = 1; existsSync(path); i++) path = join(folder, `${p.name} (${i}).png`);
    await writeFile(path, p.png, { flag: 'wx' });
    if (!win.private) store.run('insert into downloads(url, path, got, size, state, at) values(?,?,?,?,?,?)', win.active?.url.slice(0, 2000) ?? '', path, p.png.length, (await stat(path)).size, 'done', Date.now());
    p.path = path;
    win.push();
    return path;
  }

  // Keys, menus, and the interface --------------------------------------------------------------------------------------------------
  shortcut(win: Win, i: Input): (() => unknown) | null {
    const key = i.key.toLowerCase(), tab = win.active, plain = !i.control && !i.meta && !i.alt && !i.shift;
    if (!tab?.wc || tab.inner || win.popup) return null;
    if (key === 'f9' && plain) return () => this.read(tab);
    if (key === 'x' && i.control && i.shift && !i.alt) return () => win.setOverlay(win.overlay === 'snap' ? null : 'snap');
    return null;
  }
  menu(win: Win): Item[] {
    const tab = win.active, page = !!tab?.wc && !tab.inner && !tab.copy && isWeb(tab.url), p = tab?.page;
    return [
      { label: 'Reader view', type: 'checkbox', checked: !!p?.reader, accelerator: 'F9', registerAccelerator: false, enabled: page, click: () => { if (tab) void this.read(tab); } },
      ...(p?.turned ? [{ label: 'Show the original', click: () => this.original(tab!) }] : [{ label: 'Translate this page…', enabled: page, click: () => win.setOverlay('translate') }]),
      { label: 'Darken this site', type: 'checkbox', checked: !!p?.dark, enabled: page, click: () => { if (tab) this.setDark(tab, !tab.page.dark); } },
      { label: 'Take a picture…', accelerator: 'Ctrl+Shift+X', registerAccelerator: false, enabled: !!tab?.wc && !tab.inner, click: () => win.setOverlay('snap') },
      { label: 'QR code of the address', enabled: page, click: () => win.setOverlay('qr') },
    ];
  }
  async act(win: Win, name: string, a: any[]): Promise<unknown> {
    const tab = win.active, { settings } = this.k.store, code = (v: unknown) => typeof v === 'string' && known(v) ? v : '';
    switch (name) {
      case 'read': return tab && this.read(tab);
      case 'words': return tab?.page.reader?.words ?? null;
      case 'look': return this.look(Object(a[0]));
      case 'translate': return tab && this.translate(tab, code(a[0]), code(a[1]), !!a[2]);
      case 'original': return tab && this.original(tab);
      case 'needs': return code(a[0]) && code(a[1]) ? this.translator.missing(code(a[0]), code(a[1])) : [];
      case 'models': return this.translator.list();
      case 'removeModel': return this.translator.remove(String(a[0]));
      case 'never': case 'always': { const list = name === 'never' ? 'translateNever' : 'translateAlways', c = code(a[0]); if (c) this.k.set(list, [...settings[list].filter(x => x !== c), ...(a[1] ? [c] : [])]); return; }
      case 'dark': return tab && this.setDark(tab, a[0] === undefined ? !tab.page.dark : !!a[0]);
      case 'picture': return this.picture(win, a[0], a[1]);
      case 'shot': return this.#shot(win);
      case 'copyPicture': { const p = this.#picture.get(win); if (!p) return false; await clipboard.write([new ClipboardItem({ 'image/png': new Blob([new Uint8Array(p.png)], { type: 'image/png' }) })]); return true; }
      case 'savePicture': return this.#savePicture(win);
      case 'showPicture': { const path = this.#picture.get(win)?.path; if (path) shell.showItemInFolder(path); return; }
    }
  }
}
