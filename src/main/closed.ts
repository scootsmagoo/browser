import type { Kudzu } from './kudzu.ts';
import type { Saved, Tab } from './tab.ts';
import type { Win, WinSaved } from './window.ts';
import { siteOf } from '../shared/site.ts';
import { INNER, type ClosedInfo, type GroupInfo } from '../shared/types.ts';

const MOST = 25;
export type Closed = { id: number; at: number } & ({ win: number; index: number; saved: Saved; group?: GroupInfo } | { window: WinSaved; tabs: { id: number; saved: Saved }[] });
const each = (c: Closed) => 'tabs' in c ? c.tabs.map(t => t.saved) : [c.saved];
const page = (s: Saved) => s.entries?.[s.index ?? s.entries.length - 1];
const worth = (s: Saved) => !!s.entries?.length || !!s.trail || !!s.inner && s.inner !== 'start';

/** Tabs and windows that were closed, the last one last. They are still here after a restart. Nothing private ever comes here. */
export class ClosedTabs {
  k: Kudzu;
  constructor(k: Kudzu) {
    this.k = k;
    k.store.db.exec('create table if not exists closed(id integer primary key, at int not null, data text not null)');
    k.closed = k.store.all<{ id: number; at: number; data: string }>('select * from closed order by id').map(r => ({ ...JSON.parse(r.data), id: r.id, at: r.at }));
  }
  #keep(c: Omit<Extract<Closed, { win: number }>, 'id' | 'at'> | Omit<Extract<Closed, { window: WinSaved }>, 'id' | 'at'>) {
    const { k } = this, at = Date.now();
    let id = -at; // when it cannot be written down it is still here until Kudzu is quit
    try { id = k.store.run('insert into closed(at, data) values(?,?)', at, JSON.stringify(c)); } catch (e) { console.error('a closed tab could not be written down:', (e as Error).message); }
    k.closed.push({ ...c, id, at });
    while (k.closed.length > MOST) this.#drop(k.closed[0]);
  }
  #drop(c: Closed) { this.k.closed = this.k.closed.filter(o => o !== c); this.k.store.run('delete from closed where id=?', c.id); }
  tab(win: Win, tab: Tab, index: number) {
    if (win.private || win.popup || tab.copy !== null) return;
    const saved = tab.save();
    if (worth(saved)) this.#keep({ win: win.id, index, saved, group: win.groups.find(g => g.id === tab.group) });
  }
  window(win: Win) { if (!win.private && !win.popup) this.session(win.save(), win.tabs.filter(t => t.copy === null).map(t => ({ id: t.id, saved: t.save() }))); }
  session(window: WinSaved, tabs: { id: number; saved: Saved }[]) { tabs = tabs.filter(t => worth(t.saved)); if (tabs.length) this.#keep({ window, tabs }); }

  reopen(id = this.k.closed.at(-1)?.id) {
    const { k } = this, c = k.closed.find(c => c.id === id);
    if (!c) return;
    this.#drop(c);
    for (const { trail } of each(c)) if (trail) k.store.run('update trails set closed_at=null where id=?', trail);
    if ('tabs' in c) { const win = k.openWindow({ empty: true, saved: c.window }); win.fill(c.tabs.map(t => ({ was: t.id, saved: t.saved })), c.window); return; }
    const win = [...k.windows].find(w => w.id === c.win && !w.private) ?? k.normal, { group, saved } = c;
    if (saved.group != null) {
      let there = win.groups.find(g => g.id === saved.group && (!group || g.name === group.name && g.colour === group.colour))?.id ?? null;
      if (there === null && group) { there = Math.max(0, ...win.groups.map(g => g.id)) + 1; win.groups.push({ ...group, id: there, folded: false }); }
      saved.group = there;
    }
    win.add({ saved, index: Math.min(c.index, win.tabs.length) });
    win.base.focus();
  }
  /** What is taken out of the history cannot be reopened either. */
  forget(gone: (url: string) => boolean) { for (const c of [...this.k.closed]) if (each(c).some(s => s.entries?.some(e => gone(e.url)))) this.#drop(c); }
  forgetSite(site: string) { this.forget(url => siteOf(url) === site); }
  clear(since = 0) { for (const c of [...this.k.closed]) if (c.at >= since) this.#drop(c); if (!since) this.k.store.run('delete from closed'); }

  list(): ClosedInfo[] {
    const icon = (url?: string) => url && URL.canParse(url) ? this.k.store.one<{ data: string }>('select data from icons where origin=?', new URL(url).origin)?.data ?? null : null;
    const name = (s: Saved) => s.inner ? INNER[s.inner] : page(s)?.title || page(s)?.url.replace(/^https?:\/\/(www\.)?/, '') || 'Untitled';
    return this.k.closed.map((c): ClosedInfo => {
      const all = each(c), first = all[0];
      return 'tabs' in c ? { id: c.id, at: c.at, tabs: all.length, title: all.slice(0, 3).map(name).join(', '), url: '', icon: null } : { id: c.id, at: c.at, tabs: 0, title: name(first), url: page(first)?.url ?? '', icon: icon(page(first)?.url) };
    }).reverse();
  }
}
