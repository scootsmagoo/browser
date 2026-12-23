import { app, desktopCapturer, dialog, session, type DesktopCapturerSource, type Session, type WebContents } from 'electron';
import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync, rmSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { HINTS, languages, navigationHints } from './chrome.ts';
import type { Rules, Seen } from '../guard/guard.ts';
import { Guard } from './guard.ts';
import type { Kudzu } from './kudzu.ts';
import type { Tab } from './tab.ts';
import { LOCAL, hostName, isOwnNetwork, isWeb, siteOf } from '../shared/site.ts';

/** Sites that sign you in to other sites. Coming back from one of them is a sign-in, though no password was typed there. */
const SIGN_IN = /^https:\/\/(accounts\.google\.com|appleid\.apple\.com|login\.microsoftonline\.com|login\.live\.com|github\.com\/login\/oauth|gitlab\.com\/oauth|(www|m)\.facebook\.com\/.*(oauth|login)|discord\.com\/(oauth2|login)|id\.twitch\.tv)/;
const ASKS: Record<string, string> = {
  geolocation: 'know where you are', notifications: 'send you notifications', media: 'use your camera or microphone', 'clipboard-read': 'read your clipboard',
  midi: 'use your MIDI devices', midiSysex: 'use your MIDI devices', 'idle-detection': 'know when you are away', 'window-management': 'arrange windows on your screens',
  keyboardLock: 'take every key while it fills the screen, Escape too',
  'local-network': 'reach devices and programs on your own network',
  'storage-access': 'use what it stored about you as its own site', 'top-level-storage-access': 'use what it stored about you as its own site',
};
const QUIET = new Set(['fullscreen', 'clipboard-sanitized-write', 'pointerLock', 'mediaKeySystem', 'screen-wake-lock', 'sensors']);

/** A file that a page's "Save as" dialog has just made: you have named it, which was the question. */
const justMade = (path: string) => { try { const s = statSync(path); return s.isFile() && !s.size && Date.now() - s.mtimeMs < 10_000; } catch { return false; } };

/** What an extension may use unasked, if its manifest says so: its installation was the question. */
const IN_MANIFEST: Record<string, string> = { geolocation: 'geolocation', notifications: 'notifications', 'clipboard-read': 'clipboardRead' };

/**
 * What sites may store, and for how long. All tabs share one session, as in any browser, so history, extensions and
 * sign-ins work across sites. Other sites' cookies are blocked inside a page, and a site you have not kept loses
 * everything it stored when the last tab that has been there closes.
 */
export class Sites {
  k: Kudzu;
  main: Session; secret: Session; copies: Session;
  #origins = new Set<string>();
  #waiting = new Map<string, NodeJS.Timeout>();
  #secretAllowed = new Map<string, boolean>(); #secretOpen = new Set<string>(); // in private windows: what was allowed, and where the shield is down
  #maySee = new Map<number, number>(); // pages that were just told they may ask to see something
  #files = new Set<string>(); #wanted: { origin: string; path: string; folder: boolean; at: number } | null = null; // origins and the files they may change, and what was last refused
  plainHttp = new Set<string>(); // hosts found to have no https
  badCertificates = new Set<string>(); // "host fingerprint" gone on to by hand

  constructor(k: Kudzu) {
    this.k = k;
    this.main = session.fromPartition('persist:main');
    this.secret = session.fromPartition('secret-' + randomBytes(4).toString('hex')); // in memory only
    this.copies = session.fromPartition('copies');
    for (const s of [this.main, this.secret]) this.#setup(s, s === this.secret);
    this.#watch(this.secret, true);
    void this.listen();
    this.copies.setPermissionRequestHandler((_wc, _p, cb) => cb(false));
    this.copies.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !/^(cid|data|blob|devtools):/.test(d.url) && !d.url.startsWith(k.memory.folderUrl) }));
  }
  #tab(id: number | undefined) { return id === undefined ? undefined : this.k.byContents.get(id); }

  #setup(s: Session, secret: boolean) {
    const { k } = this, { shield, store } = k;
    shield.guard(s);
    s.setUserAgent(app.userAgentFallback, languages());
    s.setSpellCheckerEnabled(store.settings.spellcheck);
    // A page without an address of its own, as about:blank, gets nothing.
    const origin = (url: string) => { const u = URL.canParse(url) ? new URL(url) : null; return !u ? '' : u.protocol === 'chrome-extension:' ? `chrome-extension://${u.hostname}` : isWeb(url) ? u.origin : ''; };
    const extension = (from: string) => from.startsWith('chrome-extension:') ? s.extensions.getExtension(from.split('/')[2]) : null;
    const may = (from: string, what: string) => !!from && ((extension(from)?.manifest.permissions as unknown[] | undefined)?.includes(IN_MANIFEST[what] ?? ' ') || this.allowed(from, what, secret));
    s.setPermissionCheckHandler((_wc, what, from, details) => what === 'fileSystem' ? this.#mayChange(origin(from), details) : QUIET.has(what) || what === 'persistent-storage' && this.k.store.kept(siteOf(from)) || may(origin(from), what === 'speaker-selection' ? 'media' : what) === true);
    s.setPermissionRequestHandler((wc, what, cb, details) => {
      if (QUIET.has(what) || what === 'speaker-selection') return cb(true);
      const from = origin(details.requestingUrl), tab = this.#tab(wc?.id);
      if (what === 'openExternal') {
        const to = (details as { externalURL?: string }).externalURL ?? '';
        if (!tab || !tab.hadGesture()) return cb(false);
        return void tab.ask({ text: `Let ${from ? hostName(from) : 'this page'} open a ${to.split(':')[0]} link in another app?`, detail: to.slice(0, 120), yes: 'Open', no: 'Cancel' }).then(yes => cb(!!yes));
      }
      // An old way of asking names what it wants by itself and never comes to the choice below, and here the two look the same. So this question is about everything.
      if (what === 'display-capture') return void (tab?.hadGesture() ? tab.ask({ text: `Let ${hostName(from)} see your screen?`, detail: 'It could see everything on it, until you stop it or leave the page.', yes: 'Go on', no: 'Cancel' }) : Promise.resolve(false)).then(yes => {
        const frame = tab?.wc?.mainFrame.frameTreeNodeId;
        if (yes && frame !== undefined) this.#maySee.set(frame, Date.now());
        cb(!!yes);
      });
      if (!ASKS[what] || !from) return cb(false);
      // As its own site it has all that already. Elsewhere it is worth a question only if there may be something to use.
      if (what === 'storage-access' || what === 'top-level-storage-access') { const site = siteOf(from); if (site === tab?.site) return cb(true); if (!store.kept(site) && !this.#inUse(site)) return cb(false); }
      const had = may(from, what);
      if (had !== undefined) return cb(had);
      if (!tab) return cb(false); // an extension out of sight: it can ask from a page of its own
      void tab.ask({ text: `Let ${extension(from)?.name ?? hostName(from)} ${ASKS[what]}?`, detail: siteOf(from) !== tab.site ? `It is inside ${tab.site}.` : '', yes: 'Allow', no: 'Block' })
        .then(yes => { if (yes !== null) this.allow(from, what, yes, secret); cb(!!yes); });
    });
    s.setDisplayMediaRequestHandler((req, cb) => {
      const frame = req.frame?.top?.frameTreeNodeId ?? -1, tab = [...k.byContents.values()].find(t => t.wc?.mainFrame.frameTreeNodeId === frame), fresh = Date.now() - (this.#maySee.get(frame) ?? 0) < 10_000;
      this.#maySee.delete(frame);
      void (tab && fresh ? this.#choose(tab) : Promise.resolve(null)).then(what => { if (what) cb({ video: what }); else cb({}); }, () => cb({}));
    });
    // A security key that holds several accounts for the site.
    s.on('select-webauthn-account', (_e, d, cb) => {
      if (k.passkeys.chosen([...k.byContents.values()].find(t => t.wc?.mainFrame.frameTreeNodeId === d.frame?.top?.frameTreeNodeId)?.wc)) return cb(d.accounts[0]?.credentialId ?? null); // from the vault, and already picked
      void dialog.showMessageBox(k.front!.base, { message: `Sign in to ${d.relyingPartyId} as`, buttons: [...d.accounts.map(a => a.displayName || a.name || 'Unnamed account'), 'Cancel'], cancelId: d.accounts.length })
        .then(({ response }) => cb(d.accounts[response]?.credentialId ?? null));
    });
    this.k.downloads.watch(s, secret);
  }

  /** Look at every request here; or from an extension of our own, while others want to look too: Electron gives them no say while the browser itself listens. */
  async listen() {
    const aside = !!this.guard && !!this.k.extensions?.watching();
    if (aside === this.#aside) return;
    this.#aside = aside;
    if (!aside) { this.#fell = false; this.#watch(this.main, true); this.guard?.stop(); return; }
    try {
      await this.guard!.start(this.#rules(), await this.k.shield.bytes(), [...this.k.tabs()].filter(t => t.wc && !t.win.private && !t.copy).map(t => [t.wc!.id, t.url]));
      if (this.#aside) { this.#fell = false; this.#watch(this.main, false); }
    } catch (e) { console.error('shield: it cannot stand beside the extensions, so it stands alone:', (e as Error).message); this.#lost(false); }
  }
  #aside: boolean | null = null; guard: Guard | null = null; #falls = 0; #fell = false;
  guardFrom(dist: string) { this.guard = new Guard({ session: this.main, dist, seen: all => this.#seen(all), lost: () => this.#lost(true) }); this.k.shield.fresh = bytes => this.guard!.engine(bytes); }
  /** Its process is gone. Requests are looked at here until it is back. */
  #lost(again: boolean) {
    this.#aside = false; this.#fell = true;
    this.#alone();
    this.guard!.stop();
    if (again && ++this.#falls < 5) setTimeout(() => void this.listen(), 1000);
  }
  #rules(): Rules {
    const { settings } = this.k.store;
    return { shield: settings.shield && !this.filteredBy().length, open: this.k.store.all<{ site: string }>('select site from sites where not shield').map(r => r.site), gpc: settings.gpc, https: settings.https, plain: [...this.plainHttp], hints: HINTS,
      ...Object.fromEntries([1, 0].map(yes => [yes ? 'reach' : 'apart', this.k.store.all<{ origin: string }>("select origin from permissions where what='local-network' and allow=?", yes).map(r => r.origin)])) as { reach: string[]; apart: string[] } };
  }
  /** Without the guard only one can look. That is the shield, unless you said that it is your blocker. */
  #alone() { this.#watch(this.main, !this.filteredBy().length); }
  /** Something the guard goes by has changed. Done once it knows. */
  async tellGuard() { if (this.guard?.up) await this.guard.tell(this.#rules()); else if (this.#fell) this.#alone(); }
  #seen(all: Seen[]) {
    for (const s of all) {
      const tab = this.#tab(s.tab);
      if (!tab) continue;
      if ('left' in s) { tab.ledger.clear(); this.k.extensions?.stopped(s.tab, 0); } else if ('upgraded' in s) tab.upgrading(s.upgraded); else if ('reach' in s) { if (isWeb(tab.url) && !isOwnNetwork(tab.url)) void this.#mayReach(tab, ' If you allow it, load the page again.'); } else {
        const row = tab.row(s.site);
        for (const key of ['requests', 'blocked', 'sent', 'received'] as const) row[key] += s[key];
        if (s.others) this.k.extensions?.stopped(s.tab, s.others);
        tab.win.pushSoon();
      }
    }
  }
  /** The extensions that filter requests in place of the shield, when that is what the settings say. */
  filteredBy() { return this.k.store.settings.filter === 'extensions' ? this.k.extensions?.filtering() ?? [] : []; }
  #watch(s: Session, on: boolean) {
    const { shield, store } = this.k;
    if (!on) { s.webRequest.onBeforeRequest(null); s.webRequest.onBeforeSendHeaders(null); s.webRequest.onCompleted(null); return; }
    s.webRequest.onBeforeRequest((d, cb) => {
      const tab = this.#tab(d.webContentsId);
      if (d.resourceType === 'mainFrame') {
        const u = URL.canParse(d.url) ? new URL(d.url) : null;
        if (tab && u && d.method === 'GET' && this.shouldUpgrade(d.url)) {
          tab.upgrading(d.url);
          u.protocol = 'https:';
          return cb({ redirectURL: u.href });
        }
        tab?.ledger.clear();
        return cb({});
      }
      if (!tab) return cb({}); // extensions' own requests, and the browser's
      const site = siteOf(d.url);
      const row = site ? tab.row(site) : null;
      if (row) { row.requests++; row.sent += d.uploadData?.reduce((n, u) => n + (u.bytes?.length ?? 0), 0) ?? 0; }
      const pass = () => { if (isOwnNetwork(d.url) && isWeb(tab.url) && !isOwnNetwork(tab.url) && !isOwnNetwork(d.referrer) /* a page there, just before word that the tab has arrived */) void this.#mayReach(tab).then(yes => cb({ cancel: !yes })); else cb({}); };
      if (!shield.engine || !this.shieldUp(tab.site, tab.win.private)) return pass();
      // Many sites hide the referrer, and without the page's address the engine cannot tell a third party from the site itself.
      shield.engine.onBeforeRequest({ ...d, referrer: tab.url }, answer => {
        if (row && (answer.cancel || answer.redirectURL)) { row.blocked++; tab.win.pushSoon(); }
        if (answer.cancel || answer.redirectURL) cb(answer); else pass();
      });
    });
    s.webRequest.onBeforeSendHeaders((d, cb) => {
      const hints = d.resourceType === 'mainFrame' || d.resourceType === 'subFrame' ? navigationHints(d.url) : null;
      cb(store.settings.gpc || hints ? { requestHeaders: { ...hints, ...d.requestHeaders, ...(store.settings.gpc ? { 'Sec-GPC': '1' } : {}) } } : {});
    });
    s.webRequest.onCompleted(d => {
      const tab = this.#tab(d.webContentsId);
      if (!tab || d.resourceType === 'mainFrame' || d.fromCache) return;
      const size = Object.entries(d.responseHeaders ?? {}).find(([k]) => k.toLowerCase() === 'content-length')?.[1], site = siteOf(d.url);
      if (site) tab.row(site).received += Number(size?.[0]) || 0;
      tab.win.pushSoon();
    });
  }

  /** A page holds only files you picked or dropped there, and may read them. Electron never asks about changing them: it is refused, and the page's side (preload/chrome.ts) then has `letChange` ask. */
  #mayChange(origin: string, { fileAccessType, filePath = '', isDirectory }: Electron.PermissionCheckHandlerHandlerDetails) {
    if (fileAccessType === 'readable') return true;
    if (!origin) return false;
    if (justMade(filePath)) this.#files.add(`${origin} ${filePath}`);
    for (let p = filePath; ; p = dirname(p)) { if (this.#files.has(`${origin} ${p}`)) return true; if (p === dirname(p)) break; }
    this.#wanted = { origin, path: filePath, folder: !!isDirectory, at: Date.now() };
    return false;
  }
  async letChange(tab: Tab, origin: string) {
    const w = this.#wanted;
    this.#wanted = null;
    if (!w || w.origin !== origin || Date.now() - w.at > 3000 || !tab.hadGesture()) return false;
    const yes = await tab.ask({ text: `Let ${hostName(origin)} change ${w.folder ? 'everything in ' : ''}${basename(w.path)}?`, detail: 'Until you close Kudzu.', yes: 'Allow', no: 'Block' });
    if (yes) this.#files.add(`${origin} ${w.path}`);
    return !!yes;
  }

  #reaching = new Map<string, Promise<boolean>>();
  /** A page from the web wants something on this computer or the network at home. Chrome asks first; Electron lets it. */
  #mayReach(tab: Tab, more = ''): Promise<boolean> {
    const { origin } = new URL(tab.url), secret = tab.win.private, had = this.allowed(origin, 'local-network', secret), key = `${tab.id} ${origin}`;
    if (had !== undefined) return Promise.resolve(had);
    let asked = this.#reaching.get(key);
    if (!asked) this.#reaching.set(key, asked = tab.ask({ text: `Let ${hostName(origin)} ${ASKS['local-network']}?`, detail: 'Few sites need this.' + more, yes: 'Allow', no: 'Block' }).then(yes => { if (yes !== null) this.allow(origin, 'local-network', yes, secret); return !!yes; }).finally(() => this.#reaching.delete(key)));
    return asked;
  }

  /** What a page that wants to share the screen may see. Asked every time. */
  async #choose(tab: Tab): Promise<DesktopCapturerSource | null> {
    const sources = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 0, height: 0 } }), show = sources.slice(0, 9);
    // On Wayland the desktop has already asked, and hands over the one thing that was picked.
    let picked = process.env.XDG_SESSION_TYPE === 'wayland' && sources.length === 1 ? sources[0] : undefined;
    if (!picked) {
      const { response } = await dialog.showMessageBox(tab.win.base, { message: `What may ${tab.site || 'the page'} see?`, detail: 'It sees this until you stop it or leave the page.', buttons: [...show.map(s => s.name.slice(0, 60)), 'Nothing'], defaultId: show.length, cancelId: show.length });
      picked = show[response];
    }
    return picked ?? null;
  }

  shouldUpgrade(url: string) { const u = new URL(url); return u.protocol === 'http:' && this.k.store.settings.https && !u.port && !LOCAL.test(u.hostname) && !this.plainHttp.has(u.hostname); }

  // Permissions last as long as the site does ---------------------------------------------------------------------------
  allowed(origin: string, what: string, secret: boolean): boolean | undefined {
    if (secret) return this.#secretAllowed.get(origin + ' ' + what);
    const row = this.k.store.one<{ allow: number }>('select allow from permissions where origin=? and what=?', origin, what);
    return row && !!row.allow;
  }
  allow(origin: string, what: string, yes: boolean, secret: boolean) {
    if (secret) { this.#secretAllowed.set(origin + ' ' + what, yes); return; }
    this.k.store.run('insert or replace into permissions values(?,?,?,?)', origin, siteOf(origin), what, yes ? 1 : 0);
    if (what === 'local-network') void this.tellGuard();
  }
  permissions(origin: string) { return this.k.store.all<{ what: string; allow: number }>('select what, allow from permissions where origin=?', origin).map(r => ({ what: r.what, allow: !!r.allow })); }
  static asks = ASKS;

  shieldUp(site: string, secret: boolean) { return this.k.store.settings.shield && (secret || !this.filteredBy().length) && !(secret && this.#secretOpen.has(site)) && (!site || (this.k.store.site(site)?.shield ?? 1) === 1); }
  setShield(site: string, on: boolean, secret: boolean) {
    if (secret) { if (on) this.#secretOpen.delete(site); else this.#secretOpen.add(site); return; } // nothing of a private window is written down
    this.k.store.touchSite(site); this.k.store.run('update sites set shield=? where site=?', on ? 1 : 0, site); void this.tellGuard();
  }

  // Forgetting ----------------------------------------------------------------------------------------------------------
  /** Note an origin that may have stored something, so that forgetting its site can find it. */
  stored(origin: string, site: string) {
    if (this.#origins.has(origin)) return;
    this.#origins.add(origin);
    this.k.store.run('insert or ignore into origins values(?,?)', origin, site);
  }
  #inUse(site: string) { return this.k.parked.has(site) || [...this.k.tabs()].some(t => !t.win.private && (t.been.has(site) || t.hops.has(site))); }
  /** A tab has let go of these sites. They are forgotten a little later, so that reopening the tab still finds them. */
  release(sites: Iterable<string>, after = this.k.graceMs) {
    if (!this.k.store.settings.forget) return;
    for (const site of sites) {
      if (!site || this.k.store.kept(site) || this.#inUse(site)) continue;
      clearTimeout(this.#waiting.get(site));
      const go = () => { this.#waiting.delete(site); if (this.k.store.settings.forget && !this.k.store.kept(site) && !this.#inUse(site)) return this.wipe(site); };
      if (after) this.#waiting.set(site, setTimeout(go, after)); else void go();
    }
  }
  /** Everything a site stored goes, also what other sites stored inside its pages. */
  async wipe(site: string) {
    const origins = this.k.store.all<{ origin: string }>('select origin from origins where site=?', site).map(r => r.origin);
    for (const o of origins) this.#origins.delete(o);
    this.k.store.run('delete from permissions where site=?', site); void this.tellGuard();
    try { await this.main.clearData({ origins: [...new Set([...origins, `https://${site}`, `http://${site}`])] }); } catch (e) { return console.error('forgetting', (e as Error).message); }
    // Only now: cut off before this, the next start still knows what to look for. A page may have stored something meanwhile.
    for (const o of origins) if (!this.#origins.has(o)) this.k.store.run('delete from origins where origin=?', o);
  }
  /** At start: sites that no restored tab has been to, and that nobody kept. Also what a crash left behind. */
  async sweep() {
    if (!this.k.store.settings.forget) return;
    for (const { site } of this.k.store.all<{ site: string }>('select distinct site from origins')) if (!this.k.store.kept(site) && !this.#inUse(site)) await this.wipe(site);
  }
  /** At quit: do not wait for what is about to be forgotten. */
  async flush() {
    const sites = [...this.#waiting.keys()];
    for (const t of this.#waiting.values()) clearTimeout(t);
    this.#waiting.clear();
    for (const site of sites) if (!this.k.store.kept(site) && !this.#inUse(site)) await this.wipe(site);
  }
  async endSecret() { this.#secretAllowed.clear(); this.#secretOpen.clear(); this.k.downloads.forgetSecret(); await Promise.allSettled([this.secret.clearData(), this.secret.clearAuthCache()]); }

  keep(site: string, on: boolean) {
    this.k.store.touchSite(site);
    this.k.store.run('update sites set kept=? where site=?', on ? 1 : 0, site);
  }
  /** Where a tab came from says that this page load ends a sign-in elsewhere. Returns that place's host. */
  signedInVia(tab: Tab, from: string, to: string): string | null {
    if (!SIGN_IN.test(from) || !isWeb(to) || siteOf(from) === siteOf(to) || tab.win.private || this.k.store.kept(siteOf(to)) || !this.k.store.settings.forget) return null;
    return new URL(from).host;
  }

  /** The first versions gave each site a session of its own. Bring over the kept ones' own cookies, not those of others embedded there. */
  async adoptOldJars(userData: string) {
    const { store } = this.k, dir = join(userData, 'Partitions'), row = store.one<{ value: string }>("select value from settings where key='oldJars'");
    if (!row) return;
    const left = JSON.parse(row.value) as { site: string; jar: string }[], opened = new Set<string>();
    for (const old of [...left]) {
      if (existsSync(join(dir, old.jar))) try {
        opened.add(old.jar);
        for (const c of await session.fromPartition('persist:' + old.jar).cookies.get({})) {
          const host = (c.domain ?? '').replace(/^\./, '');
          if (siteOf('https://' + host) !== old.site) continue;
          await this.main.cookies.set({ url: `${c.secure ? 'https' : 'http'}://${host}${c.path ?? '/'}`, name: c.name, value: c.value, path: c.path, secure: c.secure, httpOnly: c.httpOnly, sameSite: c.sameSite,
            ...(c.hostOnly ? {} : { domain: c.domain }), ...(c.expirationDate ? { expirationDate: c.expirationDate } : {}) }).catch(() => { /* expired meanwhile */ });
        }
        await this.main.cookies.flushStore();
      } catch (e) { console.error('moving the cookies of', old.site, (e as Error).message); continue; } // again at the next start
      left.splice(left.indexOf(old), 1);
      store.run("update settings set value=? where key='oldJars'", JSON.stringify(left));
    }
    // What was opened just now cannot be removed before the next start.
    if (existsSync(dir)) for (const name of readdirSync(dir)) if (/^jar-[0-9a-f]{16}$/.test(name) && !opened.has(name) && !left.some(o => o.jar === name)) rmSync(join(dir, name), { recursive: true, force: true });
    if (!left.length && !opened.size) store.run("delete from settings where key='oldJars'");
  }
  /** `app` hears of these for every session. */
  /** Gone on to by hand, though it could not prove who it is. */
  excepted(host: string) { return [...this.badCertificates].some(c => c.startsWith(host + ' ')); }
  certificate(wc: WebContents, url: string, fingerprint: string, isMain: boolean) {
    const tab = this.#tab(wc.id);
    if (tab && isMain) tab.badCertificate = `${new URL(url).host} ${fingerprint}`;
    return this.badCertificates.has(`${new URL(url).host} ${fingerprint}`);
  }
}
