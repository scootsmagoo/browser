import { app, desktopCapturer, dialog, session, type DesktopCapturerSource, type Session, type WebContents } from 'electron';
import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Kudzu } from './kudzu.ts';
import type { Tab } from './tab.ts';
import { LOCAL, hostName, isWeb, siteOf } from '../shared/site.ts';

/** Sites that sign you in to other sites. Coming back from one of them is a sign-in, though no password was typed there. */
const SIGN_IN = /^https:\/\/(accounts\.google\.com|appleid\.apple\.com|login\.microsoftonline\.com|login\.live\.com|github\.com\/login\/oauth|gitlab\.com\/oauth|(www|m)\.facebook\.com\/.*(oauth|login)|discord\.com\/(oauth2|login)|id\.twitch\.tv)/;
const ASKS: Record<string, string> = {
  geolocation: 'know where you are', notifications: 'send you notifications', media: 'use your camera or microphone', 'clipboard-read': 'read your clipboard',
  midi: 'use your MIDI devices', midiSysex: 'use your MIDI devices', 'idle-detection': 'know when you are away', 'window-management': 'arrange windows on your screens',
  'storage-access': 'use what it stored about you as its own site', 'top-level-storage-access': 'use what it stored about you as its own site',
};
const QUIET = new Set(['fullscreen', 'clipboard-sanitized-write', 'pointerLock', 'keyboardLock', 'mediaKeySystem', 'speaker-selection']);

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
  #shown = new Map<number, DesktopCapturerSource>(); // what a page was last given to see
  plainHttp = new Set<string>(); // hosts found to have no https
  badCertificates = new Set<string>(); // "host fingerprint" gone on to by hand

  constructor(k: Kudzu) {
    this.k = k;
    this.main = session.fromPartition('persist:main');
    this.secret = session.fromPartition('secret-' + randomBytes(4).toString('hex')); // in memory only
    this.copies = session.fromPartition('copies');
    for (const s of [this.main, this.secret]) this.#setup(s, s === this.secret);
    this.#watch(this.secret, true);
    this.listen();
    this.copies.setPermissionRequestHandler((_wc, _p, cb) => cb(false));
    this.copies.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !/^(cid|data|blob|devtools):/.test(d.url) && !d.url.startsWith(k.memory.folderUrl) }));
  }
  #tab(id: number | undefined) { return id === undefined ? undefined : this.k.byContents.get(id); }

  #setup(s: Session, secret: boolean) {
    const { k } = this, { shield, store } = k;
    shield.guard(s);
    s.setUserAgent(app.userAgentFallback);
    s.setSpellCheckerEnabled(store.settings.spellcheck);
    // A page without an address of its own, as about:blank, gets nothing.
    const origin = (url: string) => { const u = URL.canParse(url) ? new URL(url) : null; return !u ? '' : u.protocol === 'chrome-extension:' ? `chrome-extension://${u.hostname}` : isWeb(url) ? u.origin : ''; };
    const extension = (from: string) => from.startsWith('chrome-extension:') ? s.extensions.getExtension(from.split('/')[2]) : null;
    const may = (from: string, what: string) => !!from && ((extension(from)?.manifest.permissions as unknown[] | undefined)?.includes(IN_MANIFEST[what] ?? ' ') || this.allowed(from, what, secret));
    s.setPermissionCheckHandler((_wc, what, from) => QUIET.has(what) || may(origin(from), what) === true);
    s.setPermissionRequestHandler((wc, what, cb, details) => {
      if (QUIET.has(what)) return cb(true);
      const from = origin(details.requestingUrl), tab = this.#tab(wc?.id);
      if (what === 'openExternal') {
        const to = (details as { externalURL?: string }).externalURL ?? '';
        if (!tab || !tab.hadGesture()) return cb(false);
        return void tab.ask({ text: `Open this ${to.split(':')[0]} link in another app?`, detail: to.slice(0, 120), yes: 'Open', no: 'Cancel' }).then(cb);
      }
      if (what === 'display-capture') return void (tab?.hadGesture() ? this.#choose(tab) : Promise.resolve(false)).then(cb, () => cb(false));
      if (!ASKS[what] || !from) return cb(false);
      const had = may(from, what);
      if (had !== undefined) return cb(had);
      if (!tab) return cb(false); // an extension out of sight: it can ask from a page of its own
      void tab.ask({ text: `Let ${extension(from)?.name ?? hostName(from)} ${ASKS[what]}?`, detail: siteOf(from) !== tab.site ? `It is inside ${tab.site}.` : '', yes: 'Allow', no: 'Block' })
        .then(yes => { this.allow(from, what, yes, secret); cb(yes); });
    });
    s.setDisplayMediaRequestHandler((req, cb) => { const what = this.#shown.get(req.frame?.top?.frameTreeNodeId ?? -1); if (what) cb({ video: what }); else cb({}); });
    // A security key that holds several accounts for the site.
    s.on('select-webauthn-account', (_e, d, cb) => {
      void dialog.showMessageBox(k.front!.base, { message: `Sign in to ${d.relyingPartyId} as`, buttons: [...d.accounts.map(a => a.displayName || a.name || 'Unnamed account'), 'Cancel'], cancelId: d.accounts.length })
        .then(({ response }) => cb(d.accounts[response]?.credentialId ?? null));
    });
    this.k.downloads.watch(s, secret);
  }

  /** Look at every request, or stand aside so that an extension can: Electron gives extensions no say while the browser listens. */
  listen() {
    const handOver = this.filteredBy().length > 0;
    if (handOver === this.#aside) return;
    this.#aside = handOver;
    this.#watch(this.main, !handOver);
  }
  #aside: boolean | null = null;
  /** The extensions that filter requests in place of the shield. */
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
      if (!shield.engine || !this.shieldUp(tab.site, tab.win.private)) return cb({});
      // Many sites hide the referrer, and without the page's address the engine cannot tell a third party from the site itself.
      shield.engine.onBeforeRequest({ ...d, referrer: tab.url }, answer => {
        if (row && (answer.cancel || answer.redirectURL)) { row.blocked++; tab.win.pushSoon(); }
        cb(answer);
      });
    });
    s.webRequest.onBeforeSendHeaders((d, cb) => cb(store.settings.gpc ? { requestHeaders: { ...d.requestHeaders, 'Sec-GPC': '1' } } : {}));
    s.webRequest.onCompleted(d => {
      const tab = this.#tab(d.webContentsId);
      if (!tab || d.resourceType === 'mainFrame' || d.fromCache) return;
      const size = Object.entries(d.responseHeaders ?? {}).find(([k]) => k.toLowerCase() === 'content-length')?.[1], site = siteOf(d.url);
      if (site) tab.row(site).received += Number(size?.[0]) || 0;
      tab.win.pushSoon();
    });
  }

  /** What a page that wants to share the screen may see. Asked every time. */
  async #choose(tab: Tab) {
    const sources = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 0, height: 0 } }), show = sources.slice(0, 9), frame = tab.wc?.mainFrame.frameTreeNodeId;
    if (frame === undefined) return false;
    this.#shown.delete(frame);
    // On Wayland the desktop has already asked, and hands over the one thing that was picked.
    let picked = process.env.XDG_SESSION_TYPE === 'wayland' && sources.length === 1 ? sources[0] : undefined;
    if (!picked) {
      const { response } = await dialog.showMessageBox(tab.win.base, { message: `What may ${tab.site || 'the page'} see?`, detail: 'It sees this until you stop it or leave the page.', buttons: [...show.map(s => s.name.slice(0, 60)), 'Nothing'], defaultId: show.length, cancelId: show.length });
      picked = show[response];
    }
    if (picked) this.#shown.set(frame, picked);
    return !!picked;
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
  }
  permissions(origin: string) { return this.k.store.all<{ what: string; allow: number }>('select what, allow from permissions where origin=?', origin).map(r => ({ what: r.what, allow: !!r.allow })); }
  static asks = ASKS;

  shieldUp(site: string, secret: boolean) { return this.k.store.settings.shield && (secret || !this.filteredBy().length) && !(secret && this.#secretOpen.has(site)) && (!site || (this.k.store.site(site)?.shield ?? 1) === 1); }
  setShield(site: string, on: boolean, secret: boolean) {
    if (secret) { if (on) this.#secretOpen.delete(site); else this.#secretOpen.add(site); return; } // nothing of a private window is written down
    this.k.store.touchSite(site); this.k.store.run('update sites set shield=? where site=?', on ? 1 : 0, site);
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
    this.k.store.run('delete from permissions where site=?', site);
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
  certificate(wc: WebContents, url: string, fingerprint: string) {
    const tab = this.#tab(wc.id);
    if (tab) tab.badCertificate = `${new URL(url).host} ${fingerprint}`;
    return this.badCertificates.has(`${new URL(url).host} ${fingerprint}`);
  }
}
