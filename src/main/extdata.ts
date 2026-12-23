import { rm } from 'node:fs/promises';
import { basename, isAbsolute, normalize } from 'node:path';
import { runInNewContext } from 'node:vm';
import type { Closed } from './closed.ts';
import type { Any, Call, Extensions, Live } from './extensions.ts';
import type { Kudzu } from './kudzu.ts';
import type { Saved } from './tab.ts';
import type { Win } from './window.ts';
import { BAR, OTHER } from './store.ts';
import { isWeb, siteOf } from '../shared/site.ts';
import type { BookmarkInfo, DownloadInfo, GroupInfo } from '../shared/types.ts';

const COLOURS: [string, string][] = [['slate', 'grey'], ['creek', 'blue'], ['clay', 'red'], ['gold', 'yellow'], ['bloom', 'purple'], ['leaf', 'green'], ['bloom', 'pink'], ['creek', 'cyan'], ['clay', 'orange']];
const list = <T>(v: T | T[] | undefined | null): T[] => v == null ? [] : Array.isArray(v) ? v : [v];
/** An extension's own expression, stopped when it takes long: some never end. */
const matching = <T>(all: T[], pattern: unknown, of: (d: T) => string): T[] => { if (!pattern) return all; try { const fits = runInNewContext('const r = new RegExp(p); t.map(x => r.test(x))', { p: String(pattern), t: all.map(of) }, { timeout: 200 }); return all.filter((_d, i) => fits[i]); } catch { throw new Error('Invalid or too slow an expression'); } };
/** A group's number is its window's own; extensions want one that is the browser's. */
export const groupId = (win: Win, id: number | null) => id === null ? -1 : win.base.id * 1000 + id;

/** chrome.history, bookmarks, sessions, topSites, tabGroups, downloads, privacy and proxy, with Kudzu's own data behind them. Each needs its permission, and nothing of a private window is in any. */
export function dataApi(k: Kudzu, ext: Extensions) {
  const { store } = k, main = k.sites.main;

  // History
  type Visit = { id: number; url: string; title: string; at: number; n: number };
  const item = (v: Visit) => ({ id: String(v.id), url: v.url, title: v.title, lastVisitTime: v.at, visitCount: v.n, typedCount: 0 });
  const gone = (urls: string[], all = false) => {
    store.run('delete from sites where not kept and remember is null and shield and not exists(select 1 from visits v where v.site = sites.site)');
    ext.tell('history.onVisitRemoved', 'history', () => [{ allHistory: all, urls }]);
    k.pushAll();
  };
  store.visited = url => { if (ext.heard('history.onVisited')) { const v = store.one<Visit>('select id, url, title, max(at) at, sum(n) n from visits where url=?', url); if (v) ext.tell('history.onVisited', 'history', () => [item(v)]); } };
  ext.add('history', {
    'history.search': (_c, { text = '', startTime = Date.now() - 864e5, endTime = Date.now() + 1000, maxResults = 100 } = {}) => {
      const words = String(text).toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
      return store.all<Visit>(`select id, url, title, max(at) at, sum(n) n from visits where ${words.map(() => "instr(lower(url || ' ' || title), ?) and ").join('')} at between ? and ? group by url order by at desc limit ?`, ...words, +startTime, +endTime, Math.min(+maxResults || 1e5, 1e5)).map(item);
    },
    'history.getVisits': (_c, { url }) => store.all<{ id: number; at: number }>('select id, at from visits where url=? order by at', String(url)).map(v => ({ id: String(v.id), visitId: String(v.id), visitTime: v.at, referringVisitId: '0', transition: 'link', isLocal: true })),
    'history.addUrl': (_c, { url }) => { if (!isWeb(url)) throw new Error('Url is invalid.'); store.visit(new URL(url).href, siteOf(url)); },
    'history.deleteUrl': (_c, { url }) => { store.run('delete from visits where url=?', String(url)); gone([String(url)]); },
    'history.deleteRange': (_c, { startTime, endTime }) => { const urls = store.all<{ url: string }>('select distinct url from visits where at between ? and ?', +startTime, +endTime).map(v => v.url); store.run('delete from visits where at between ? and ?', +startTime, +endTime); gone(urls); },
    'history.deleteAll': () => { store.run('delete from visits'); gone([], true); },
  });
  ext.add('topSites', { 'topSites.get': () => store.all<{ url: string; title: string }>('select url, title from (select url, title, site, count(*) n from visits group by url order by n desc) group by site order by max(n) desc limit 20') });

  const blank = 'data:image/svg+xml;base64,' + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="#80868b" stroke-width="1.6"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c5 5 5 13 0 18M12 3c-5 5-5 13 0 18"/></svg>').toString('base64');
  ext.add('favicon', { 'favicon.get': (_c, url) => (isWeb(url) && store.one<{ data: string }>('select data from icons where origin=?', new URL(url).origin)?.data) || blank });

  // Bookmarks. Chrome's two folders have the same numbers here.
  type Mark = BookmarkInfo & { at: number; index: number };
  const marks = () => {
    const nth = new Map<number, number>(), all = new Map<number, Mark>();
    for (const b of store.all<Omit<Mark, 'index'>>('select id, coalesce(parent, 0) parent, title, url, at from bookmarks order by parent, pos, id')) { const index = nth.get(b.parent) ?? 0; nth.set(b.parent, index + 1); all.set(b.id, { ...b, index }); }
    return all;
  };
  const node = (b: Mark) => ({ id: String(b.id), parentId: String(b.parent), index: b.index, title: b.title, ...(b.url ? { url: b.url } : {}), dateAdded: b.at, syncing: false, ...(b.id === BAR ? { folderType: 'bookmarks-bar' } : b.id === OTHER ? { folderType: 'other' } : {}) });
  const inside = (all: Map<number, Mark>, id: number) => [...all.values()].filter(b => b.parent === id).sort((a, b) => a.index - b.index);
  const tree = (all: Map<number, Mark>, b: Mark): Any => ({ ...node(b), ...(b.url ? {} : { children: inside(all, b.id).map(c => tree(all, c)) }) });
  const mark = (all: Map<number, Mark>, id: unknown) => { const b = all.get(Number(id)); if (!b) throw new Error("Can't find bookmark for id."); return b; };
  const mine = (all: Map<number, Mark>, id: unknown) => { if (Number(id) <= OTHER) throw new Error("Can't modify the root bookmark folders."); return mark(all, id); };
  const address = (url: unknown) => { if (typeof url !== 'string' || !isWeb(url)) throw new Error('Invalid URL.'); return new URL(url).href; };
  const folder = (all: Map<number, Mark>, id: unknown) => { const f = Number(id) === 0 ? null : mark(all, id); if (!f || f.url) throw new Error('Parameter \'parentId\' does not specify a folder.'); return f.id; };
  ext.add('bookmarks', {
    'bookmarks.getTree': () => { const all = marks(); return [{ id: '0', title: '', dateAdded: 0, syncing: false, children: inside(all, 0).map(b => tree(all, b)) }]; },
    'bookmarks.getSubTree': (_c, id) => { const all = marks(); return [tree(all, mark(all, id))]; },
    'bookmarks.get': (_c, ids) => { const all = marks(); return list(ids).map(id => id === '0' ? { id: '0', title: '', syncing: false } : node(mark(all, id))); },
    'bookmarks.getChildren': (_c, id) => { const all = marks(); if (id !== '0') mark(all, id); return inside(all, Number(id)).map(node); },
    'bookmarks.getRecent': (_c, n) => [...marks().values()].filter(b => b.url).sort((a, b) => b.at - a.at).slice(0, Math.max(1, n)).map(node),
    'bookmarks.search': (_c, q) => {
      const { query, title, url } = typeof q === 'string' ? { query: q, title: undefined, url: undefined } : q ?? {}, words = String(query ?? '').toLowerCase().split(/\s+/).filter(Boolean), at = url !== undefined && URL.canParse(url) ? new URL(url).href : url;
      return [...marks().values()].filter(b => b.id > OTHER && words.every(w => `${b.title} ${b.url ?? ''}`.toLowerCase().includes(w)) && (title === undefined || b.title === title) && (at === undefined || b.url === at)).map(node);
    },
    'bookmarks.create': (_c, { parentId = String(OTHER), index, title = '', url } = {}) => {
      const all = marks(), parent = folder(all, parentId), to = url === undefined || url === null || url === '' ? null : address(url), id = store.addBookmark(parent, String(title), to), before = index === undefined ? undefined : inside(all, parent)[index]?.id;
      if (before) k.setBookmark(id, { parent, before }); else k.pushAll();
      return node(marks().get(id)!);
    },
    'bookmarks.update': (_c, id, { title, url } = {}) => { const b = mine(marks(), id); k.setBookmark(b.id, { ...(title === undefined ? {} : { title: String(title) }), ...(url === undefined || !b.url ? {} : { url: address(url) }) }); return node(marks().get(b.id)!); },
    'bookmarks.move': (_c, id, { parentId, index } = {}) => {
      const all = marks(), b = mine(all, id), parent = parentId === undefined ? b.parent : folder(all, parentId), others = inside(all, parent).filter(o => o.id !== b.id);
      k.setBookmark(b.id, { parent, before: index === undefined ? null : others[index > b.index && parent === b.parent ? index - 1 : index]?.id ?? null });
      return node(marks().get(b.id)!);
    },
    'bookmarks.remove': (_c, id) => { const all = marks(), b = mine(all, id); if (inside(all, b.id).length) throw new Error("Can't remove non-empty folder (use recursive to force)."); k.removeBookmark(b.id); },
    'bookmarks.removeTree': (_c, id) => k.removeBookmark(mine(marks(), id).id),
  });
  let had: Map<number, Mark> | null = null, writes = -1;
  const marksChanged = () => {
    if (!['onCreated', 'onRemoved', 'onChanged', 'onMoved', 'onChildrenReordered'].some(e => ext.heard(`bookmarks.${e}`))) { had = null; return; }
    const { n } = store.one<{ n: number }>('select total_changes() n')!;
    if (had && n === writes) return;
    writes = n;
    const now = marks(), was = had;
    had = now;
    if (!was) return;
    const say = (event: string, ...args: unknown[]) => ext.tell(`bookmarks.${event}`, 'bookmarks', () => args);
    for (const [id, b] of was) if (!now.has(id) && (now.has(b.parent) || !was.has(b.parent))) say('onRemoved', String(id), { parentId: String(b.parent), index: b.index, node: node(b) });
    for (const b of now.values()) if (!b.url) { const order = (all: typeof now) => inside(all, b.id).map(c => c.id).filter(id => was.get(id)?.parent === b.id && now.get(id)?.parent === b.id).join(); if (order(was) !== order(now)) say('onChildrenReordered', String(b.id), { childIds: inside(now, b.id).map(c => String(c.id)) }); }
    for (const [id, b] of now) {
      const old = was.get(id);
      if (!old) say('onCreated', String(id), node(b));
      else if (old.title !== b.title || old.url !== b.url) say('onChanged', String(id), { title: b.title, ...(b.url ? { url: b.url } : {}) });
      else if (old.parent !== b.parent) say('onMoved', String(id), { parentId: String(b.parent), index: b.index, oldParentId: String(old.parent), oldIndex: old.index });
    }
  };

  // Tabs that were closed
  const session = (c: Closed, x: Live) => {
    const windowId = ('win' in c && [...k.windows].find(w => w.id === c.win)?.base.id) ?? -1, at = { lastModified: Math.floor(c.at / 1000) };
    const tab = (s: Saved, index: number) => {
      const now = s.entries?.[s.index ?? 0];
      return { index, windowId, active: false, highlighted: false, pinned: !!s.pinned, incognito: false, ...(now && ext.sees(x, now.url) ? { url: now.url, title: now.title } : {}) };
    };
    return 'tabs' in c ? { ...at, window: { sessionId: String(c.id), incognito: false, alwaysOnTop: false, focused: false, type: 'normal', state: 'normal', tabs: c.tabs.map((t, i) => tab(t.saved, i)) } }
      : { ...at, tab: { sessionId: String(c.id), ...tab(c.saved, c.index) } };
  };
  ext.add('sessions', {
    'sessions.getRecentlyClosed': (c, f) => [...k.closed].reverse().filter(o => 'tabs' in o || o.saved.entries?.length).slice(0, Math.min(25, f?.maxResults ?? 25)).map(o => session(o, c.ext)),
    'sessions.restore': (c, id) => {
      const o = id === undefined || id === null ? k.closed.at(-1) : k.closed.find(o => String(o.id) === String(id));
      if (!o) throw new Error(id ? `Invalid session id: "${id}".` : 'There are no recently closed sessions.');
      const was = session(o, c.ext);
      k.closedTabs.reopen(o.id);
      return was;
    },
  });

  // Groups
  const wins = () => [...k.windows].filter(w => !w.private && !w.popup);
  const groups = () => wins().flatMap(win => win.groups.map(g => ({ win, g })));
  const shown = (win: Win, g: GroupInfo) => ({ id: groupId(win, g.id), windowId: win.base.id, title: g.name, color: COLOURS.find(([ours]) => ours === g.colour)?.[1] ?? 'grey', collapsed: g.folded, shared: false });
  const group = (id: number) => { const at = groups().find(({ win, g }) => groupId(win, g.id) === id); if (!at) throw new Error(`No group with id: ${id}.`); return at; };
  ext.add('tabGroups', {
    'tabGroups.query': (c, q = {}) => groups().map(({ win, g }) => shown(win, g)).filter(g => (q.windowId === undefined || g.windowId === (q.windowId === -2 ? c.window?.id : q.windowId)) && (q.title === undefined || g.title === q.title) && (q.color === undefined || g.color === q.color) && (q.collapsed === undefined || g.collapsed === q.collapsed)),
    'tabGroups.get': (_c, id) => { const { win, g } = group(id); return shown(win, g); },
    'tabGroups.update': (_c, id, { title, color, collapsed } = {}) => {
      const { win, g } = group(id);
      if (title !== undefined) g.name = String(title).slice(0, 80);
      if (color !== undefined) g.colour = COLOURS.find(([, theirs]) => theirs === color)?.[0] ?? g.colour;
      if (collapsed !== undefined) g.folded = !!collapsed;
      win.saveSoon(); win.push();
      return shown(win, g);
    },
    'tabGroups.move': (_c, id, { index = -1 } = {}) => {
      const { win, g } = group(id), inIt = win.tabs.filter(t => t.group === g.id), rest = win.tabs.filter(t => t.group !== g.id), before = index < 0 ? null : rest[index] ?? null;
      for (const t of inIt) win.move(t, before, g.id);
      return shown(win, g);
    },
  });
  const tabOf = (c: Call, id: number) => { const t = k.byContents.get(ext.contents(c, id).id); if (!t) throw new Error(`No tab with id: ${id}.`); return t; };
  ext.add(null, {
    'tabs.group': (c, { tabIds, groupId: into, createProperties } = {}) => {
      const tabs = list<number>(tabIds).map(id => tabOf(c, id)), to = into === undefined ? null : group(into), win = to?.win ?? wins().find(w => w.base.id === createProperties?.windowId) ?? tabs[0]?.win;
      if (!tabs.length || !win) throw new Error('There are no tabs to group.');
      let id = to?.g.id ?? -1;
      for (const t of tabs) { if (t.win !== win) win.take(t); id = win.group(t, id)!; }
      return groupId(win, id);
    },
    'tabs.ungroup': (c, ids) => { for (const id of list<number>(ids)) { const t = tabOf(c, id); if (t.group !== null) t.win.group(t, null); } },
    'tabs.detectLanguage': async (c, id) => { const lang = await ext.contents(c, id).executeJavaScriptInIsolatedWorld(997, [{ code: 'document.documentElement.lang' }]).catch(() => ''); return /^[a-z]{2,3}(-[A-Za-z]+)?/.exec(String(lang))?.[0] ?? 'und'; },
  });
  let grouped: Map<number, string> | null = null;
  const groupsChanged = () => {
    if (!['onCreated', 'onRemoved', 'onUpdated'].some(e => ext.heard(`tabGroups.${e}`))) { grouped = null; return; }
    const now = new Map(groups().map(({ win, g }) => { const s = shown(win, g); return [s.id, JSON.stringify(s)]; })), was = grouped;
    grouped = now;
    if (!was) return;
    for (const [id, s] of was) if (!now.has(id)) ext.tell('tabGroups.onRemoved', 'tabGroups', () => [JSON.parse(s)]);
    for (const [id, s] of now) if (was.get(id) !== s) ext.tell(`tabGroups.${was.has(id) ? 'onUpdated' : 'onCreated'}`, 'tabGroups', () => [JSON.parse(s)]);
  };

  // Downloads: Kudzu's own list
  const STATES: Record<DownloadInfo['state'], string> = { going: 'in_progress', paused: 'in_progress', done: 'complete', failed: 'interrupted', cancelled: 'interrupted' };
  const down = (d: DownloadInfo) => ({ id: d.id, url: d.url, finalUrl: d.url, referrer: '', filename: d.path, startTime: new Date(d.at).toISOString(), state: STATES[d.state], paused: d.state === 'paused', canResume: d.state === 'paused', danger: 'safe', mime: '', incognito: false, exists: d.exists, bytesReceived: d.got, totalBytes: d.size || -1, fileSize: d.size || -1,
    ...(d.state === 'cancelled' ? { error: 'USER_CANCELED' } : d.state === 'failed' ? { error: 'NETWORK_FAILED' } : {}) });
  const load = (id: number) => { const d = k.downloads.list(false).find(d => d.id === id); if (!d) throw new Error('Invalid download id'); return d; };
  const asked: { url: string; done(id: number): void; fail(e: Error): void }[] = [];
  main.on('will-download', (_e, item) => { // after Kudzu's own listener, which has just written it down
    const at = asked.findIndex(a => item.getURLChain().includes(a.url));
    if (at < 0) return;
    const [a] = asked.splice(at, 1);
    if (item.getState() === 'cancelled') a!.fail(new Error('Download canceled by the user')); else a!.done(k.downloads.list(false, 5).find(d => d.path === item.getSavePath())!.id);
  });
  ext.add('downloads', {
    'downloads.download': (c, o) => {
      const url = new URL(o.url).href, own = `blob:chrome-extension://${c.ext.id}/`;
      if (!/^(https?|data):/.test(url) && !url.startsWith(own)) throw new Error('Only http, https and data addresses, and its own, can be downloaded');
      if (o.method === 'POST') throw new Error('A download cannot be a POST here');
      const name = o.filename === undefined ? '' : normalize(String(o.filename));
      if (name && (isAbsolute(name) || name.split(/[\\/]/).includes('..') || /[\0<>:"|?*]/.test(name) || !basename(name))) throw new Error('Invalid filename');
      if (o.saveAs) k.downloads.askFor(url);
      if (name) k.downloads.nameNext.set(url, name);
      return new Promise<number>((done, fail) => {
        const a = { url, done, fail }; asked.push(a);
        setTimeout(() => { const at = asked.indexOf(a); if (at >= 0) { asked.splice(at, 1); k.downloads.nameNext.delete(url); fail(new Error('The download did not begin')); } }, 30_000);
        main.downloadURL(url, { headers: Object.fromEntries(list<Any>(o.headers).map(h => [String(h.name), String(h.value)])) });
      });
    },
    'downloads.search': (_c, q = {}) => matching(matching(k.downloads.list(false).map(down).filter(d => ['id', 'url', 'filename', 'state', 'paused', 'exists'].every(key => q[key] === undefined || q[key] === d[key as 'id'])
      && list<string>(q.query).every(w => `${d.url} ${d.filename}`.toLowerCase().includes(String(w).toLowerCase()))), q.filenameRegex, d => d.filename), q.urlRegex, d => d.url).slice(0, q.limit || 1000),
    'downloads.pause': (_c, id) => k.downloads.act(load(id).id, 'pause'), 'downloads.resume': (_c, id) => k.downloads.act(load(id).id, 'resume'), 'downloads.cancel': (_c, id) => k.downloads.act(load(id).id, 'cancel'),
    'downloads.show': (_c, id) => k.downloads.act(load(id).id, 'show'), 'downloads.showDefaultFolder': () => { const [d] = k.downloads.list(false, 1); if (d) return k.downloads.act(d.id, 'show'); },
    'downloads.open': async (c, id) => { ext.need(c.ext, 'downloads.open'); const d = load(id); if (!await ext.confirm({ message: `Open ${basename(d.path)}?`, detail: `${c.ext.name} asks for it.`, ok: 'Open' })) throw new Error('User cancelled'); return k.downloads.act(d.id, 'open'); },
    'downloads.erase': async (_c, q = {}) => { const all = k.downloads.list(false).filter(d => (q.id === undefined || q.id === d.id) && (q.url === undefined || q.url === d.url) && (q.state === undefined || q.state === STATES[d.state])); for (const d of all) await k.downloads.act(d.id, 'remove'); return all.map(d => d.id); },
    'downloads.removeFile': async (_c, id) => { const d = load(id); if (d.state !== 'done' || !d.exists) throw new Error('Download file already deleted'); await rm(d.path); k.downloads.changed(); },
  });
  let loads: Map<number, Any> | null = null;
  const loadsChanged = () => {
    if (!['onCreated', 'onChanged', 'onErased'].some(e => ext.heard(`downloads.${e}`))) { loads = null; return; }
    const now = new Map(k.downloads.list(false, 50).map(d => [d.id, down(d)])), was = loads;
    loads = now;
    if (!was) return;
    for (const [id, d] of now) {
      const old = was.get(id);
      if (!old) { ext.tell('downloads.onCreated', 'downloads', () => [d]); if (d.state === 'in_progress') continue; }
      const change = Object.fromEntries((['state', 'paused', 'filename', 'exists', 'error', 'totalBytes'] as const).filter(key => (old ?? { ...d, state: 'in_progress', error: undefined })[key] !== (d as Any)[key]).map(key => [key, { previous: old?.[key], current: (d as Any)[key] }]));
      if (Object.keys(change).length) ext.tell('downloads.onChanged', 'downloads', () => [{ id, ...change }]);
    }
    if (was.size < 50) for (const id of was.keys()) if (!now.has(id)) ext.tell('downloads.onErased', 'downloads', () => [id]);
  };

  // Settings an extension may hold: the last one that wants to does, and what was before comes back when it lets go or goes.
  const HOLDS: Record<string, { get(): unknown; set(v: Any): unknown; fits(v: Any): boolean }> = {
    'privacy.services.passwordSavingEnabled': { get: () => store.settings.savePasswords, set: v => k.set('savePasswords', v), fits: v => typeof v === 'boolean' },
    'privacy.services.searchSuggestEnabled': { get: () => store.settings.suggest, set: v => k.set('suggest', v), fits: v => v === false || store.settings.suggest }, // no more is sent than you said
    'privacy.network.webRTCIPHandlingPolicy': { get: () => store.settings.webrtc ? 'default_public_interface_only' : 'default', set: v => k.set('webrtc', v !== 'default'), fits: v => v === 'default' || v === 'default_public_interface_only' },
    'proxy.settings': { get: () => ({ mode: 'system' }), set: v => proxy(v), fits: v => ['direct', 'auto_detect', 'pac_script', 'fixed_servers', 'system'].includes(v?.mode) },
  };
  /** Private windows too: whoever connects by way of somewhere else expects no way around it. */
  const proxy = async (v: Any) => {
    const one = (s: Any) => { if (!/^(https?|socks[45]|quic)$/.test(s.scheme ?? 'http') || !/^[\w.:[\]-]+$/.test(s.host)) throw new Error('Invalid proxy server'); return `${s.scheme ?? 'http'}://${s.host}${s.port ? `:${Number(s.port)}` : ''}`; };
    const r = v.rules ?? {}, by = Object.entries({ http: r.proxyForHttp, https: r.proxyForHttps, ftp: r.proxyForFtp, socks: r.fallbackProxy }).filter(([, s]) => s).map(([kind, s]) => `${kind}=${one(s)}`);
    const pac = String(v.pacScript?.url ?? `data:application/x-ns-proxy-autoconfig;base64,${Buffer.from(String(v.pacScript?.data ?? '')).toString('base64')}`);
    if (!/^(https?|data):/.test(pac)) throw new Error('Invalid pac script');
    const config = { mode: v.mode, ...(v.mode === 'fixed_servers' ? { proxyRules: r.singleProxy ? one(r.singleProxy) : by.join(';'), proxyBypassRules: list<string>(r.bypassList).join(';') } : v.mode === 'pac_script' ? { pacScript: pac } : {}) };
    for (const s of [main, k.sites.secret]) { await s.setProxy(config); await s.closeAllConnections(); }
  };
  // What there is no switch for here, as it is.
  const ON = ['networkPredictionEnabled', 'hyperlinkAuditingEnabled', 'referrersEnabled'];
  const as = (name: string) => name.endsWith('.thirdPartyCookiesAllowed') ? !store.settings.thirdParty : ON.includes(name.split('.').at(-1)!);
  const before: Record<string, unknown> = JSON.parse(store.one<{ value: string }>("select value from settings where key='beforeExtensions'")?.value ?? '{}');
  const holder = (name: string) => ext.running().filter(x => x.holds && name in x.holds).at(-1);
  const now = (x: Live, name: string) => { const h = holder(name); return { value: HOLDS[name] ? h ? h.holds![name] : HOLDS[name].get() : as(name), levelOfControl: !HOLDS[name] ? 'not_controllable' : !h ? 'controllable_by_this_extension' : h === x ? 'controlled_by_this_extension' : 'controlled_by_other_extensions' }; };
  const applied: Record<string, string> = {}; // so that what you set by hand meanwhile stays
  const settle = async (name: string) => {
    const h = holder(name), it = HOLDS[name]!;
    if (!h && !(name in before)) return;
    const want = h ? `${h.id} ${JSON.stringify(h.holds![name])}` : '';
    if (applied[name] === want) return;
    applied[name] = want;
    if (h && !(name in before)) before[name] = it.get();
    await it.set(h ? h.holds![name] : before[name]);
    if (!h) delete before[name];
    store.run("insert or replace into settings values('beforeExtensions', ?)", JSON.stringify(before));
    ext.tell(`${name}.onChange`, name.split('.')[0]!, x => [now(x, name)]);
  };
  const known = (c: Call, name: string) => { ext.need(c.ext, String(name).split('.')[0]!); return Object.hasOwn(HOLDS, name) ? HOLDS[name] : undefined; };
  ext.add(null, {
    'setting.get': (c, name) => { known(c, name); return now(c.ext, name); },
    'setting.set': async (c, name, { value } = {}) => {
      const h = known(c, name), had = c.ext.holds;
      if (!h) throw new Error('This setting cannot be changed by extensions here');
      if (!h.fits(value)) throw new Error('It cannot have this value here');
      c.ext.holds = { ...had, [name]: value };
      try { await settle(name); } catch (e) { c.ext.holds = had; await settle(name); throw e; } finally { ext.save(); }
    },
    'setting.clear': async (c, name) => { if (!known(c, name) || !c.ext.holds || !(name in c.ext.holds)) return; delete c.ext.holds[name]; ext.save(); await settle(name); },
  });

  /** Something in the browser is not as it was. Cheap while no extension listens; the first look, when one begins to, is what later ones are compared with. */
  const pushed = () => { marksChanged(); groupsChanged(); loadsChanged(); };
  ext.listened = pushed;
  return {
    pushed,
    /** Extensions came or went, and with them what they hold. */
    async changed() {
      for (const name of Object.keys(HOLDS)) await settle(name).catch(e => console.error('extensions:', e.message));
    },
  };
}
