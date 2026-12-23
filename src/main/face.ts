import { WebContentsView, app, clipboard, dialog, nativeImage, webContents, type WebContents, type WebPreferences } from 'electron';
import { execFile } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Commands } from './commands.ts';
import { browsers } from './imports.ts';
import type { Kudzu } from './kudzu.ts';
import { Omni } from './omni.ts';
import type { Tab } from './tab.ts';
import type { Win } from './window.ts';
import { languagesOf, type Settings } from '../shared/settings.ts';
import { asUrl, isWeb, siteOf } from '../shared/site.ts';
import type { LaterInfo, SiteRecord, TaskInfo } from '../shared/types.ts';

const DESKTOP = 'kudzu.desktop';
const run = (file: string, ...args: string[]) => new Promise<string | null>(done => { execFile(file, args, { timeout: 5000 }, (e, out) => done(e ? null : out.trim())); });

/** What the interface does that is not about one page: commands, the reading list, the page about sites, tasks, looks, the first start. */
export class Face {
  k: Kudzu; commands: Commands; omni: Omni;
  constructor(k: Kudzu) {
    this.k = k; this.commands = new Commands(k); this.omni = new Omni(k);
    k.store.db.exec(`create table if not exists later(id integer primary key, url text not null unique, title text not null, site text not null, at int not null, read int);
      create table if not exists zooms(host text primary key, level real not null)`);
    const languages = languagesOf(k.store.settings);
    if (languages.length) { this.#languages(); for (const s of [k.sites.main, k.sites.secret]) s.setUserAgent(app.userAgentFallback, languages.join(',')); }
  }

  async act(win: Win, name: string, a: any[]): Promise<unknown> {
    const { k, omni, commands } = this, { store } = k, tab = win.active, web = !!tab?.wc && !tab.inner && isWeb(tab.url);
    switch (name) {
      case 'command': win.setOverlay(null); return commands.run(win, commands.byId(a[0]));
      case 'record': commands.recording = a[0] ? win : null; return;
      case 'bind': return commands.bind(a[0], a[1]);
      // the address bar
      case 'picked': return omni.learn(win, String(a[0]), String(a[1]));
      case 'drop': return omni.drop(a[0]);
      case 'goTo': return omni.goTo(win, String(a[0]), !!a[1]);
      case 'window': k.openWindow({ url: asUrl(a[0]) ?? a[0], private: win.private }); return win.setOverlay(null);
      case 'copyText': return clipboard.writeText(String(a[0]));
      case 'addressMenu': return k.menus.address(win);
      case 'addKeyword': return omni.addKeyword(win, { key: '', name: '', url: '' });
      case 'tiles': return win.private ? [] : omni.top(a[0] ?? 8);
      // this tab
      case 'pin': if (tab) win.move(tab, null, null, !tab.pinned); return;
      case 'mute': return tab?.mute(!tab.muted);
      case 'duplicate': if (tab) k.duplicate(tab); return;
      case 'closeOthers': for (const t of win.tabs.filter(t => t !== tab && !t.pinned)) t.close(); return;
      case 'sleepOthers': for (const t of win.tabs) if (t !== tab && !t.dirty && !t.audible) t.sleep(); return;
      case 'copyAddress': if (web) await clipboard.writeText(tab!.url); return;
      case 'pdf': if (web) await k.savePdf(tab!); return;
      case 'keep': if (web && !win.private) { k.sites.keep(tab!.site, !store.kept(tab!.site)); k.pushAll(); } return;
      case 'shield': if (web) { k.sites.setShield(tab!.site, !k.sites.shieldUp(tab!.site, win.private), win.private); tab!.reload(); } return;
      case 'home': return this.home(win);
      case 'mark': { const url = asUrl(String(a[0])); if (url && isWeb(url)) { const id = store.addBookmark(a[2] ?? 1, String(a[1] || url).slice(0, 300), url); if (a[3]) k.setBookmark(id, { parent: a[2] ?? 1, before: a[3] }); k.pushAll(); } return; }
      case 'restOfBar': return k.menus.folder(win, 1, a[0]);
      // the reading list
      case 'later': if (web && !win.private) this.later(tab!.url, tab!.title, win); return;
      case 'reading': return store.all<LaterInfo>("select id, url, title, site, at, read, (select data from icons where origin = substr(url, 1, instr(substr(url, 9) || '/', '/') + 7)) icon from later order by read is not null, at desc");
      case 'setRead': store.run('update later set read=? where id=?', a[1] ? Date.now() : null, a[0]); return k.pushAll();
      case 'unlist': store.run('delete from later where id=?', a[0]); return k.pushAll();
      // sites
      case 'sites': return this.sites();
      case 'stored': return this.#stored(a[0]);
      case 'site': return this.#setSite(a[0], a[1], a[2], a[3]);
      case 'forgetSite': return k.forget(win, String(a[0]));
      // tasks
      case 'tasks': return this.tasks();
      case 'endTask': for (const t of [...k.tabs()]) if (t.wc?.getOSProcessId() === a[0]) t.wc!.forcefullyCrashRenderer(); return;
      // looks, and the first start
      case 'picture': return await readFile(this.#picture).then(b => `data:image/jpeg;base64,${b.toString('base64')}`, () => null);
      case 'choosePicture': return this.#choosePicture(win);
      case 'welcome': return { browsers: browsers(), ...await this.default() };
      case 'default': return this.default();
      case 'makeDefault': k.set('askedDefault', true); await run('xdg-settings', 'set', 'default-web-browser', DESKTOP); return this.default();
      case 'welcomed': k.set('welcomed', true); return tab?.inner === 'welcome' ? tab.goInner('start') : undefined;
    }
  }
  changed(key: keyof Settings) {
    if (key === 'languages') this.#languages();
    if (key === 'uiZoom') for (const w of this.k.windows) { w.ui.webContents.setZoomFactor(w.scale); w.retheme(); w.layout(); }
    if (key === 'zoom') for (const t of this.k.tabs()) this.#zoomTo(t);
  }

  // Looks ---------------------------------------------------------------------------------------------------------------------
  prefs(): WebPreferences { const { font, minFont } = this.k.store.settings; return { defaultFontSize: font, defaultMonospaceFontSize: Math.max(minFont, Math.round(font * 13 / 16)), minimumFontSize: minFont }; }
  get level() { return Math.log(this.k.store.settings.zoom / 100) / Math.log(1.2); }
  attached(tab: Tab, wc: WebContents) { wc.on('did-navigate', () => this.#zoomTo(tab)); }
  #zoomTo(tab: Tab) {
    const host = tab.wc && isWeb(tab.wc.getURL()) ? new URL(tab.wc.getURL()).hostname : '';
    if (host && !tab.copy) tab.wc!.setZoomLevel(this.k.store.one<{ level: number }>('select level from zooms where host=?', host)?.level ?? this.level);
  }
  /** A site's zoom was changed by hand: it stays with the site. */
  zoomed(tab: Tab) {
    const { wc, win } = tab, host = wc && isWeb(wc.getURL()) ? new URL(wc.getURL()).hostname : '';
    if (!host || win.private) return;
    if (Math.abs(wc!.getZoomLevel() - this.level) < .01) this.k.store.run('delete from zooms where host=?', host); else this.k.store.run('insert or replace into zooms values(?,?)', host, wc!.getZoomLevel());
  }
  #languages() {
    const list = languagesOf(this.k.store.settings);
    for (const s of [this.k.sites.main, this.k.sites.secret]) {
      const can = list.map(l => s.availableSpellCheckerLanguages.find(x => x === l) ?? s.availableSpellCheckerLanguages.find(x => x.split('-')[0] === l.split('-')[0])).filter(l => l !== undefined);
      if (can.length) s.setSpellCheckerLanguages([...new Set(can)]);
    }
  }
  get #picture() { return join(this.k.dir, 'new-tab.jpg'); }
  async #choosePicture(win: Win) {
    const { filePaths } = await dialog.showOpenDialog(win.base, { title: 'A picture for the new tab page', filters: [{ name: 'Pictures', extensions: ['jpg', 'jpeg', 'png'] }], properties: ['openFile'] });
    if (!filePaths[0]) return false;
    let image = nativeImage.createFromPath(filePaths[0]);
    if (image.isEmpty()) throw new Error('That picture could not be read. JPEG and PNG work.');
    if (image.getSize().width > 2560) image = image.resize({ width: 2560, quality: 'best' });
    await writeFile(this.#picture, image.toJPEG(84));
    return true;
  }
  home(win: Win) { const { home } = this.k.store.settings; if (home && asUrl(home)) win.visit(home, false); else win.active?.goInner('start'); }

  // The first start ----------------------------------------------------------------------------------------------------------
  firstStart() {
    const { store } = this.k;
    if (store.settings.welcomed || process.env.KUDZU_TEST && !process.env.KUDZU_WELCOME) return;
    if (store.one('select 1 from visits')) this.k.set('welcomed', true); else this.k.front?.active?.goInner('welcome');
  }
  /** Is Kudzu what opens links from other programs; and could it be? */
  async default() {
    const file = join(process.env.XDG_DATA_HOME ?? join(homedir(), '.local/share'), 'applications', DESKTOP);
    return { can: process.platform === 'linux' && existsSync(file), is: process.platform === 'linux' && await run('xdg-settings', 'get', 'default-web-browser') === DESKTOP };
  }

  // The reading list ---------------------------------------------------------------------------------------------------------
  later(url: string, title: string, win: Win) {
    if (!isWeb(url)) return;
    this.k.store.run('insert into later(url, title, site, at) values(?,?,?,?) on conflict(url) do update set read=null, at=excluded.at', url, (title || url).slice(0, 300), siteOf(url), Date.now());
    this.k.pushAll();
    win.tell('told', 'Added to the reading list');
  }
  /** This page on the list, while it is still to be read. */
  waiting(url: string) { return this.k.store.one<{ id: number }>('select id from later where url=? and read is null', url)?.id ?? null; }

  // Sites ---------------------------------------------------------------------------------------------------------------------
  /** Every site that has something of its own here: a choice of yours, or something it stored. */
  async sites(): Promise<SiteRecord[]> {
    const { store, vault, sites } = this.k, out = new Map<string, SiteRecord>();
    const of = (site: string) => { let r = out.get(site); if (!r) out.set(site, r = { site, icon: null, last: 0, visits: 0, kept: false, remember: null, shield: true, allowed: [], zoom: [], logins: 0, pages: 0, mods: 0, cookies: 0, stored: 0 }); return r; };
    for (const s of store.all<{ site: string; kept: number; remember: number | null; shield: number }>('select site, kept, remember, shield from sites where kept or remember is not null or not shield')) Object.assign(of(s.site), { kept: !!s.kept, remember: s.remember === null ? null : !!s.remember, shield: !!s.shield });
    for (const p of store.all<{ origin: string; site: string; what: string; allow: number }>('select * from permissions order by origin')) of(p.site || p.origin).allowed.push({ origin: p.origin, what: p.what, allow: !!p.allow });
    for (const z of store.all<{ host: string; level: number }>('select host, level from zooms order by host')) of(siteOf('https://' + z.host)).zoom.push(z);
    for (const l of vault.list()) of(siteOf(l.origin)).logins++;
    for (const { site } of store.all<{ site: string }>('select distinct site from origins')) of(site);
    for (const c of await sites.main.cookies.get({})) { const site = siteOf('https://' + (c.domain ?? '').replace(/^\./, '')); if (site) of(site).cookies++; }
    for (const f of existsSync(join(this.k.dir, 'mods')) ? readdirSync(join(this.k.dir, 'mods')) : []) if (f.endsWith('.css')) { const site = f.slice(0, -4), n = this.k.modCount(site); if (n) of(site).mods = n; }
    for (const r of out.values()) {
      const s = store.one<{ visits: number; last_at: number }>('select visits, last_at from sites where site=?', r.site);
      r.visits = s?.visits ?? 0; r.last = s?.last_at ?? 0; r.pages = store.one<{ n: number }>('select count(*) n from pages where site=?', r.site)!.n;
      r.icon = store.one<{ data: string }>("select data from icons where origin like '%//' || ? or origin like '%.' || ? order by length(origin) limit 1", r.site, r.site)?.data ?? null;
    }
    return [...out.values()].sort((a, b) => a.site.localeCompare(b.site));
  }
  /** How much they stored, in bytes. Chromium tells it to DevTools only, so a page nobody sees asks as DevTools would. */
  async #stored(list: string[]): Promise<Record<string, number>> {
    const out: Record<string, number> = {}, view = new WebContentsView({ webPreferences: { session: this.k.sites.main, sandbox: true } }), wc = view.webContents;
    try {
      await wc.loadURL('about:blank'); wc.debugger.attach();
      for (const { origin, site } of this.k.store.all<{ origin: string; site: string }>('select origin, site from origins')) if (list.includes(site))
        out[site] = (out[site] ?? 0) + ((await wc.debugger.sendCommand('Storage.getUsageAndQuota', { origin }).catch(() => null))?.usage ?? 0);
    } finally { wc.close(); }
    return out;
  }
  async #setSite(site: string, what: string, value: any, origin?: string) {
    const { store, sites } = this.k;
    if (what === 'kept') { sites.keep(site, !!value); if (!value) sites.release([site], 0); }
    if (what === 'shield') sites.setShield(site, !!value, false);
    if (what === 'remember') { store.touchSite(site); store.run('update sites set remember=? where site=?', value === null ? null : value ? 1 : 0, site); }
    if (what === 'allow' && origin) sites.allow(origin, value.what, !!value.allow, false);
    if (what === 'ask' && origin) { store.run('delete from permissions where origin=? and what=?', origin, value); void this.k.sites.tellGuard(); }
    if (what === 'zoom') { store.run('delete from zooms where host=?', value); for (const t of this.k.tabs()) this.#zoomTo(t); }
    if (what === 'wipe') await sites.wipe(site);
    this.k.pushAll();
  }
  /** Clearing the history takes along what was typed. Forgetting a site takes all that is here about it. */
  forget(site: string | null, since = 0) {
    this.omni.forget(site, since);
    if (site === null) return;
    this.k.store.run('delete from later where site=?', site);
    for (const { host } of this.k.store.all<{ host: string }>('select host from zooms')) if (siteOf('https://' + host) === site) this.k.store.run('delete from zooms where host=?', host);
  }

  // Tasks ---------------------------------------------------------------------------------------------------------------------
  tasks(): TaskInfo[] {
    const tabs = new Map<number, Tab[]>(), ours = new Set([...this.k.windows].map(w => w.ui.webContents.getOSProcessId())), extensions = new Map((this.k.extensions?.list(null) ?? []).map(x => [x.id, x]));
    for (const t of this.k.tabs()) if (t.wc) { const pid = t.wc.getOSProcessId(); tabs.set(pid, [...tabs.get(pid) ?? [], t]); }
    const others = new Map(webContents.getAllWebContents().filter(w => w.getURL().startsWith('chrome-extension:')).map(w => [w.getOSProcessId(), extensions.get(new URL(w.getURL()).hostname)?.name]));
    return app.getAppMetrics().map((m): TaskInfo => {
      const here = tabs.get(m.pid) ?? [], own = ours.has(m.pid);
      const [kind, name] = m.type === 'Browser' ? ['Kudzu', 'The browser itself'] : own ? ['Kudzu', 'Its windows'] : here.length ? ['Page', here.map(t => t.label()).join(', ')] : others.get(m.pid) ? ['Extension', others.get(m.pid)!]
        : m.type === 'Tab' ? ['Page', 'Extensions, workers, and frames from other sites'] : m.type === 'GPU' ? ['Kudzu', 'Drawing (GPU)'] : [m.type === 'Utility' ? 'Helper' : 'Kudzu', (m.name ?? m.serviceName ?? m.type).replace(/ Service$/, '')];
      return { pid: m.pid, name, kind, icon: here[0]?.icon ?? null, memory: ownMemory(m.pid) ?? m.memory.workingSetSize * 1024, cpu: m.cpu.percentCPUUsage, tabs: here.map(t => t.id), mayEnd: here.length > 0 };
    }).sort((a, b) => b.memory - a.memory);
  }
}
/** What ending a process would give back: the memory it shares with none. */
function ownMemory(pid: number) { try { const [, all, shared] = readFileSync(`/proc/${pid}/statm`, 'utf8').split(' ').map(Number); return (all - shared) * 4096; } catch { return null; } }
