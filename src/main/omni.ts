import { clipboard, type ContextMenuParams, type MenuItemConstructorOptions } from 'electron';
import { bodyOf } from './body.ts';
import type { Kudzu } from './kudzu.ts';
import type { Tab } from './tab.ts';
import type { Win } from './window.ts';
import { ENGINES, searchUrl, type Keyword } from '../shared/settings.ts';
import { asUrl, isWeb, siteOf } from '../shared/site.ts';
import { answer } from '../shared/sums.ts';
import type { Found } from '../shared/types.ts';

const DAY = 864e5;
const bare = (u: string) => u.replace(/^https?:\/\/(www\.)?/, '').replace(/^([^/?#]+)\/$/, '$1');
interface Seen { url: string; title: string; site: string; n: number; at: number; bare: string; low: string; host: string }
type Mode = 'omni' | 'search' | 'tabs';

/** What the address bar and the search answer. */
export class Omni {
  k: Kudzu;
  #seen = new Map<string, Seen>(); #last = 0; #count = 0;
  constructor(k: Kudzu) {
    this.k = k;
    // What was gone to for what was typed. An empty url: it was searched for.
    k.store.db.exec("create table if not exists typed(text text not null, url text not null, n int not null default 1, at int not null, primary key(text, url))");
    setTimeout(() => this.warm(), 3000);
  }

  /** Every address in the history, once. Held in memory, and followed by the ids of the visits. */
  seen() {
    const { store } = this.k, now = store.one<{ n: number; last: number | null }>('select count(*) n, max(id) last from visits')!, last = now.last ?? 0;
    // Fewer than there should be: something was taken out. Then from the start.
    const fresh = now.n - this.#count === (last > this.#last ? store.one<{ n: number }>('select count(*) n from visits where id > ?', this.#last)!.n : 0) && last >= this.#last;
    if (!fresh) this.#seen.clear();
    // The newest ones again: their titles came after them.
    const from = fresh ? this.#last - 40 : 0;
    this.#read(from, -1, fresh);
    this.#last = last; this.#count = now.n;
    return this.#seen.values();
  }
  #read(from: number, limit: number, fresh = true) {
    const rows = this.k.store.all<{ url: string; title: string; site: string; at: number; n: number; id: number }>('select id, url, title, site, at, n from visits where id > ? order by id limit ?', from, limit);
    for (const r of rows) {
      const had = this.#seen.get(r.url), title = r.title || had?.title || '', short = bare(r.url), again = fresh && r.id <= this.#last;
      this.#seen.set(r.url, { url: r.url, title, site: r.site, n: (had?.n ?? 0) + (again && had ? 0 : r.n), at: Math.max(had?.at ?? 0, r.at), bare: short, low: (short + ' ' + title).toLowerCase(), host: short.split(/[/?#]/)[0].toLowerCase() });
    }
    return rows;
  }
  /** Read it in small steps while nothing is asked for, so that the first letter does not wait for all of it. */
  warm() {
    const rows = this.#read(this.#last, 4000);
    this.#last = rows.at(-1)?.id ?? this.#last; this.#count += rows.length;
    if (rows.length === 4000) setTimeout(() => this.warm(), 50);
  }
  /** Often counts, and lately counts more: half of it is gone after three weeks. */
  #worth(n: number, at: number) { return Math.log2(1 + n) * (.2 + .8 * 2 ** ((at - Date.now()) / (21 * DAY))); }
  /** How well the words fit: at the start of a word is what is meant; in the middle of one only once enough is typed. 0: not at all. */
  #fit(low: string, host: string, words: string[]) {
    let least = 9;
    for (const w of words) {
      const at = low.indexOf(w);
      if (at < 0) return 0;
      let how = host.startsWith(w) ? 4 : 0;
      for (let i = at; !how && i >= 0; i = low.indexOf(w, i + 1)) if (i === 0 || /[^\p{L}\p{N}]/u.test(low[i - 1])) how = i < host.length ? 3 : 2;
      if (!how) how = w.length > 2 ? .5 : 0;
      least = Math.min(least, how);
      if (!least) return 0;
    }
    return least;
  }

  /** Every address the words fit, and how well. There may be a hundred thousand to look at for each letter: nothing is made for those that do not. */
  #past(words: string[]) {
    const out: { s: Seen; w: number }[] = [];
    for (const s of this.seen()) { const fit = words.length ? this.#fit(s.low, s.host, words) : 1; if (fit) out.push({ s, w: words.length ? fit * this.#worth(s.n, s.at) : s.at }); }
    return out;
  }

  learn(win: Win, text: string, url: string) {
    const t = text.trim().toLowerCase(), { store } = this.k;
    if (win.private || !t || t.length > 80 || url && !isWeb(url)) return;
    if (!url && !store.one('select 1 from typed where text=?', t)) return; // a search is only of note where it overrules an address
    store.run('insert into typed(text, url, at) values(?,?,?) on conflict(text, url) do update set n = n + 1, at = excluded.at', t, url, Date.now());
    if (Math.random() < .02) store.run('delete from typed where at < ?', Date.now() - 180 * DAY);
  }
  /** Off the list, and out of the history it came from. */
  drop(f: Pick<Found, 'kind' | 'url'>) {
    const { store } = this.k, url = String(f.url ?? '');
    if (!isWeb(url)) return;
    const site = siteOf(url);
    store.run('delete from typed where url=?', url);
    if (f.kind === 'site') { this.k.set('offTiles', [...new Set([...store.settings.offTiles, site])]); return; }
    store.run('delete from visits where url=?', url);
    store.run('delete from sites where site=? and not kept and remember is null and shield and not exists(select 1 from visits where site=?)', site, site);
  }
  /** What clearing or forgetting takes along. */
  forget(site: string | null, since = 0) {
    const { store } = this.k;
    if (site === null) store.run('delete from typed where at >= ?', since);
    else for (const { url } of store.all<{ url: string }>("select distinct url from typed where url <> ''")) if (siteOf(url) === site) store.run('delete from typed where url=?', url);
  }

  #icon(url: string) { return isWeb(url) ? this.k.store.one<{ data: string }>('select data from icons where origin=?', new URL(url).origin)?.data ?? null : null; }
  /** The sites you go to most. */
  top(limit: number): Found[] {
    const { store } = this.k, off = new Set(store.settings.offTiles);
    return store.sites().filter(s => !off.has(s.site)).map(s => ({ s, w: this.#worth(s.visits, s.last) })).sort((a, b) => b.w - a.w).slice(0, limit).map(({ s }): Found => {
      const at = store.one<{ url: string }>('select url from visits where site=? order by at desc limit 1', s.site)?.url, home = at && siteOf(at) === s.site ? new URL(at) : null;
      const icon = store.one<{ data: string }>('select data from icons where origin in (?, ?, ?)', home?.origin ?? '', `https://${s.site}`, `https://www.${s.site}`)?.data ?? null;
      return { kind: 'site', title: s.site, detail: '', url: `${home?.protocol ?? 'https:'}//${home && bare(home.origin).split(':')[0] === s.site ? home.host : s.site}/`, icon, drop: true };
    });
  }
  engine() { const { engine, engineUrl } = this.k.store.settings; return engine === 'custom' ? (URL.canParse(engineUrl) ? new URL(engineUrl).host : 'your engine') : ENGINES[engine]?.name ?? 'DuckDuckGo'; }

  /** `scope`: the key of a search, or @tabs, @bookmarks, @history, @commands. */
  ask(win: Win, text: string, mode: Mode, scope = ''): Found[] {
    const q = text.trim(), low = q.toLowerCase(), { store, commands } = { store: this.k.store, commands: this.k.face.commands }, words = low.split(/\s+/).filter(Boolean).slice(0, 8);
    const tabs = (limit: number) => [...this.k.tabs()].filter(t => t.win.private === win.private && (mode === 'tabs' || scope || t !== win.active) && t.inner !== 'start').map(t => ({ t, fit: words.length ? this.#fit(`${bare(t.url)} ${t.label()}`.toLowerCase(), bare(t.url).split('/')[0], words) : 1 })).filter(x => x.fit)
      .sort((a, b) => (b.fit > 1 ? 1 : 0) - (a.fit > 1 ? 1 : 0) || b.t.usedAt - a.t.usedAt).slice(0, limit).map(({ t }): Found => ({ kind: 'tab', id: t.id, title: t.label(), detail: t.inner ? 'Kudzu' : bare(t.url), url: t.url || undefined, icon: t.icon, hint: 'Open tab' }));
    if (mode === 'tabs' || scope === '@tabs') return tabs(50).map(t => ({ ...t, hint: undefined }));
    const marks = (limit: number) => store.bookmarks().filter(b => b.url).map(b => ({ b, fit: words.length ? this.#fit(`${bare(b.url!)} ${b.title}`.toLowerCase(), bare(b.url!).split('/')[0], words) : 1 })).filter(x => x.fit).sort((a, b) => b.fit - a.fit).slice(0, limit)
      .map(({ b, fit }) => ({ fit, f: { kind: 'bookmark', title: b.title, detail: bare(b.url!), url: b.url!, icon: b.icon } as Found }));
    const past = (limit: number) => this.#past(words).sort((a, b) => b.w - a.w || a.s.url.length - b.s.url.length).slice(0, limit)
      .map(({ s, w }) => ({ w, f: { kind: 'past', title: s.title || s.bare, detail: s.bare, url: s.url, at: s.at, icon: this.#icon(s.url), drop: true } as Found }));
    if (scope === '@bookmarks') return marks(50).map(x => x.f);
    if (scope === '@history') return past(50).map(x => x.f);
    if (scope === '@commands') return commands.find(win, q, 60);
    const by = scope ? store.settings.keywords.find(w => w.key === scope) : undefined;
    if (by) return !q ? [] : [{ kind: 'search', title: q, detail: `Search ${by.name}`, url: searchUrl(q, { engine: 'custom', engineUrl: by.url }) }, ...past(60).map(x => x.f).filter(f => siteOf(f.url!) === siteOf(by.url)).slice(0, 6)];
    if (!q) { setTimeout(() => this.seen(), 60); return mode === 'search' ? tabs(6) : this.top(6); } // the history is read before the first letter comes

    const url = asUrl(q), out: Found[] = [], history = past(12), sum = answer(q);
    const top = url ? null : mode === 'omni' && !/\s/.test(q) ? this.#best(low) : this.#chosen(low);
    if (url) out.push({ kind: 'go', title: q, detail: 'Go there', url, typed: q }); else if (top) out.push(top);
    const search: Found = { kind: 'search', title: q, detail: `Search with ${this.engine()}`, url: searchUrl(q, store.settings) }, open = tabs(mode === 'omni' ? 3 : 6), seen = new Set(out.map(f => f.url));
    if (mode === 'omni') out.push(search);
    if (sum !== null) out.push({ kind: 'sum', title: sum, detail: 'Copy' });
    const add = (f: Found) => { if (f.url && seen.has(f.url)) return; if (f.url) seen.add(f.url); out.push(f); };
    open.forEach(add);
    // Bookmarks and history together, by how well they fit. A bookmark was put there on purpose, and counts as a page often gone to.
    const worth = new Map(history.map(x => [x.f.url, x.w]));
    [...marks(6).map(({ f, fit }) => ({ f, w: Math.max(fit * 2.5, worth.get(f.url) ?? 0) })), ...history].sort((a, b) => b.w - a.w).slice(0, mode === 'omni' ? 8 : 10).forEach(x => add(x.f));
    if (q.length > 2) {
      store.search(q, mode === 'omni' ? 3 : 10).forEach(p => out.push({ kind: 'page', id: p.id, title: p.title, detail: p.bit, url: p.url, at: p.at }));
      if (!win.private) store.all<{ id: number; title: string; closed_at: number }>(`select distinct t.id, t.title, t.closed_at from trails t join nodes n on n.trail=t.id where t.closed_at is not null
        and instr(lower(t.title || ' ' || n.title || ' ' || n.url), ?) order by t.closed_at desc limit 3`, low).forEach(t => out.push({ kind: 'trail', id: t.id, title: t.title || 'Untitled trail', detail: `${store.nodes(t.id).length} pages`, at: t.closed_at }));
    }
    if (mode === 'search') out.push(...commands.find(win, q, 6), search); else if (q.length > 3) out.push(...commands.find(win, q, 1));
    return out;
  }
  /** What was chosen for these letters before, when that was plain: more than once for just them. */
  #chosen(low: string): Found | null {
    const [a] = this.k.store.all<{ url: string; n: number }>('select url, n from typed where text=? order by n * 1.0 / (1 + (? - at) / 2.6e9) desc limit 1', low, Date.now());
    return a?.url && a.n > 1 ? this.#to(a.url, low) : null;
  }
  /** One address for a few letters: what they led to before, or else the host you go to most that begins with them. */
  #best(low: string): Found | null {
    const before = this.k.store.all<{ text: string; url: string; n: number; at: number }>("select text, url, n, at from typed where substr(text, 1, ?) = ? order by at desc limit 200", low.length, low);
    const sums = new Map<string, number>();
    for (const b of before) sums.set(b.url, (sums.get(b.url) ?? 0) + b.n * (b.text === low ? 1 : .4) * 2 ** ((b.at - Date.now()) / (30 * DAY)));
    const [first] = [...sums].sort((a, b) => b[1] - a[1]);
    if (first && first[0] === '' && before.some(b => b.text === low && !b.url)) return null; // searched for, the last times
    if (first?.[0] && bare(first[0]).toLowerCase().startsWith(low)) return this.#to(first[0], low);
    const chosen = this.#chosen(low), hosts = new Map<string, { w: number; best: Seen }>();
    if (chosen) return chosen;
    for (const s of this.#seen.values()) {
      if (!s.low.startsWith(low)) continue;
      const key = low.length > s.host.length ? s.url : s.host, w = this.#worth(s.n, s.at), had = hosts.get(key);
      if (!had) hosts.set(key, { w, best: s }); else { had.w += w; if (s.at > had.best.at) had.best = s; }
    }
    const best = [...hosts.values()].sort((a, b) => b.w - a.w)[0]?.best;
    return best ? this.#to(low.length > best.host.length ? best.url : new URL(best.url).origin + '/', low) : null;
  }
  #to(url: string, low: string): Found {
    const short = bare(url), tab = this.k.store.settings.keywords.find(w => siteOf(w.url) === siteOf(url));
    return { kind: 'past', title: this.#seen.get(url)?.title || short, detail: short, url, icon: this.#icon(url), drop: this.#seen.has(url), ...(short.toLowerCase().startsWith(low) && { fill: short }), ...(tab && { tab }) };
  }

  /** The search engine's own ideas: only when asked for in the settings, as it means sending what is being typed. */
  async suggest(win: Win, text: string): Promise<string[]> {
    const { settings } = this.k.store, from = ENGINES[settings.engine]?.suggest;
    if (!settings.suggest || !from || win.private || !text.trim() || asUrl(text)) return [];
    try {
      const got = await (await fetch(from.replace('%s', encodeURIComponent(text.trim())), { signal: AbortSignal.timeout(1500) })).json() as unknown;
      const list = Array.isArray(got) && Array.isArray(got[1]) ? got[1] : [];
      return list.filter((s): s is string => typeof s === 'string').slice(0, 5);
    } catch { return []; }
  }

  // Searches of other sites, by a word in front ----------------------------------------------------------------------------
  /** Ask what to call it, and keep it. The address is there to be seen, as it came from a page. */
  async addKeyword(win: Win, w: Keyword) {
    const v = await win.askFor({ title: 'Search this site from the address bar', text: 'Type the short word, a space, and what you look for. In the address, %s stands for that.', ok: 'Add',
      fields: [{ name: 'key', label: 'Word', value: w.key }, { name: 'name', label: 'Name', value: w.name }, { name: 'url', label: 'Address', value: w.url }] });
    const key = v?.key.trim().toLowerCase().replace(/\s+/g, ''), url = v?.url.trim();
    if (!v || !key || !url) return;
    if (!isWeb(url) || !url.includes('%s') || !URL.canParse(url)) return void this.addKeyword(win, { key, name: v.name, url });
    this.k.set('keywords', [...this.k.store.settings.keywords.filter(x => x.key !== key), { key, name: v.name.trim().slice(0, 60) || new URL(url).host, url: url.slice(0, 2000) }]);
  }
  /** The menu of a field on a page: is it a search? The form says so itself, and only one that puts the words in the address will do. */
  fieldItems(tab: Tab, p: ContextMenuParams): MenuItemConstructorOptions[] {
    if (!['input-text', 'input-search'].includes(p.formControlType) || !p.frame || tab.copy !== null) return [];
    return [{ label: 'Search this site from the address bar…', click: () => void this.#fromField(tab, p) }];
  }
  async #fromField(tab: Tab, p: ContextMenuParams) {
    const got = await p.frame?.executeJavaScript(`(() => { const e = document.activeElement, f = e?.form; if (!f || !e.name || f.method !== 'get') return null;
      const u = new URL(f.action); u.search = ''; u.hash = ''; const parts = [...f.elements].filter(x => x.name && x !== e && x.type === 'hidden').slice(0, 20).map(x => encodeURIComponent(x.name) + '=' + encodeURIComponent(x.value).replace(/%s/g, '%25s'));
      return u.href + '?' + [encodeURIComponent(e.name) + '=%s', ...parts].join('&'); })()`).catch(() => null) as unknown;
    const url = typeof got === 'string' && got.length < 2000 && isWeb(got) && URL.canParse(got) ? got : await this.#openSearch(tab);
    if (!url) return void tab.win.askFor({ title: 'This field cannot be searched from the address bar', text: 'The page does not put what you type into an address.', ok: 'OK', fields: [] });
    return this.addKeyword(tab.win, { key: tab.site.split('.')[0], name: tab.site, url });
  }
  /** The site's own description of its search, if it has one. */
  async #openSearch(tab: Tab): Promise<string | null> {
    try {
      const href = await tab.wc!.mainFrame.executeJavaScript(`document.querySelector('link[rel~=search][type="application/opensearchdescription+xml"]')?.href`) as unknown;
      if (typeof href !== 'string' || href.length > 2000 || !isWeb(href) || siteOf(href) !== tab.site) return null;
      const res = await tab.wc!.session.fetch(href, { signal: AbortSignal.timeout(5000), credentials: 'omit' }), text = (await bodyOf(res, 256_000))?.toString('utf8') ?? '';
      const tag = text.split('<').map(t => t.slice(0, 3000)).find(t => /^Url\s/i.test(t) && /type\s*=\s*["']text\/html["']/i.test(t)), url = tag && /template\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1].replace(/&amp;/g, '&').replace(/%s/g, '%25s').replace('{searchTerms}', '%s').replace(/\{[^}]*\}/g, '');
      return url && url.includes('%s') && isWeb(url) && URL.canParse(url) ? url : null;
    } catch { return null; }
  }
  async addFromSite(win: Win) {
    const tab = win.active;
    if (!tab?.wc || !tab.site || tab.inner) return;
    return this.addKeyword(win, { key: tab.site.split('.')[0], name: tab.site, url: await this.#openSearch(tab) ?? `${new URL(tab.url).origin}/search?q=%s` });
  }

  // Paste and go -------------------------------------------------------------------------------------------------------------
  async pasteItem(win: Win): Promise<MenuItemConstructorOptions[]> {
    const text = String(await clipboard.readText()).replace(/\s*\n\s*/g, ' ').trim().slice(0, 4000);
    return text ? [{ label: asUrl(text) ? 'Paste and go' : 'Paste and search', click: () => this.goTo(win, text) }] : [];
  }
  goTo(win: Win, text: string, elsewhere = false) { win.visit(asUrl(text) ? text : searchUrl(text, this.k.store.settings), elsewhere); }
}
