import type { Current } from '../shared/types.ts';
import { $, act, ago, bytes, h, icon, line, store } from './dom.ts';
import { finder } from './finder.ts';
import { pageForms, pagePanels } from './page.ts';
import { downloadRow, toggle } from './pages.ts';
import { ASKED } from './places.ts';
import { peek } from './peek.ts';

const check = (label: string, on: boolean, hint: string, fn: (on: boolean) => void) => h('label.check', {}, h('span', {}, h('b', {}, label), hint && h('small', {}, hint)), toggle(on, label, fn));

const panels: Record<string, (c: Current) => HTMLElement | null> = {
  peek,
  site: c => !c.site ? null : h('div.panel', {}, h('h1', {}, c.site), h('p', {}, c.secure ? 'The connection is encrypted.' : 'The connection is not encrypted: others on the way can read and change it.'),
    store.state.win.private ? h('p', {}, 'Private window. Everything goes when the last private window closes.') : [
      check('Keep this site', c.kept, c.kept ? 'It may remember you: its cookies and storage stay.' : store.state.settings.forget ? 'Off: it forgets you when its last tab closes.' : 'Nothing is being forgotten just now: that is off in the settings.', on => act('keep', on)),
      check('Remember the pages I read here', c.remember, c.kept ? 'Off by default on kept sites: they show private things.' : 'Text and a copy, on this computer only.', on => act('remember', on))],
    ...c.allowed.map(p => check(ASKED[p.what] ?? p.what, p.allow, '', on => act('allow', p.what, on))),
    c.remembered !== null && h('button', { onclick: () => act('copy', c.remembered) }, 'Open my last copy of this page'), c.mods > 0 && h('button', { onclick: () => act('editMods') }, `Edit what I removed here (${c.mods})`),
    !store.state.win.private && h('button.danger', { onclick: () => act('forget') }, 'Forget this site completely…')),
  shield: c => h('div.panel.wide', {}, h('h1', {}, 'Who this page talks to'),
    c.ledger.length ? h('table', {}, h('thead', {}, h('tr', {}, ...['Site', 'Asked', 'Stopped', 'Got', 'Sent'].map(t => h('th', {}, t)))),
      h('tbody', {}, ...c.ledger.slice(0, 60).map(r => h('tr' + (r.blocked === r.requests ? '.gone' : ''), {}, h('td', {}, r.site === c.site ? `${r.site} (itself)` : r.site), ...[String(r.requests), r.blocked ? String(r.blocked) : '', r.received ? bytes(r.received) : '', r.sent ? bytes(r.sent) : ''].map(t => h('td', {}, t)))))) : h('p', {}, 'Nobody yet.'),
    h('p.fine', {}, 'Got counts only what servers declared; Sent counts what was posted.'), ...(store.state.settings.filter === 'extensions' && store.state.filters.length && !store.state.win.private ? [h('p.fine', {}, `Only ${store.state.filters.join(' and ')} stops ads and trackers, as the settings say.`)] : [check('Stop ads and trackers here', c.shield, store.state.filters.length ? `Turn off if the page is broken. ${store.state.filters.join(' and ')} has a switch of its own.` : 'Turn off if the page is broken.', on => act('shield', on))])),
  changes: c => h('div.panel.wide', {}, h('h1', {}, `Since you read this ${ago(c.changes?.since ?? 0)}`),
    ...([['New', c.changes?.added], ['Gone', c.changes?.removed]] as const).flatMap(([name, list]) => list?.length ? [h('h2', {}, `${name} (${list.length})`), h('div.passages.' + name.toLowerCase(), {}, ...list.map(t => h('p', {}, t)))] : [])),
  downloads: () => h('div.panel.wide', {}, h('h1', {}, 'Downloads'), ...(store.state.downloads.length ? store.state.downloads.map(d => downloadRow(d, true)) : [h('p.fine', {}, 'Nothing just now.')]), h('button', { onclick: () => act('inner', 'downloads') }, 'All downloads')),
  exts: () => h('div.panel', {}, h('h1', {}, 'Extensions'), ...store.state.extensions.filter(x => x.enabled).map(x => h('div.item', {}, h('button.go', { onclick: () => act('ext:click', x.id) }, h('span.icon', {}, icon(x.icon, line('puzzle'))), h('b', {}, x.name)), h('button', { onclick: () => act('ext:pin', x.id, !x.pinned) }, x.pinned ? 'Unpin' : 'Pin'))),
    !store.state.extensions.some(x => x.enabled) && h('p.fine', {}, 'None installed.'), h('button', { onclick: () => act('inner', 'extensions') }, 'Manage extensions')),
  ...pagePanels,
};
/** Panels with fields: drawn once, and left alone while they are used. */
const forms: Record<string, (c: Current | null) => HTMLElement | null> = {
  star: c => {
    if (!c?.bookmark) return null;
    const id = c.bookmark, name = h('input', { type: 'text', 'aria-label': 'Name' }) as HTMLInputElement, where = h('select', { 'aria-label': 'Folder' }) as HTMLSelectElement;
    void act('bookmarks').then((all: { id: number; parent: number; title: string; url: string | null }[]) => {
      const me = all.find(b => b.id === id);
      name.value = me?.title ?? ''; name.select();
      const add = (at: number, title: string, depth: number) => { where.append(h('option', { value: at, selected: me?.parent === at }, '\u2003'.repeat(depth) + title)); for (const b of all) if (b.parent === at && !b.url) add(b.id, b.title, depth + 1); };
      add(1, 'Bookmarks bar', 0); add(2, 'Other bookmarks', 0);
    });
    const save = async () => { await act('setBookmark', id, { title: name.value, ...(where.value ? { parent: +where.value } : {}) }); void act('overlay', null); };
    queueMicrotask(() => name.focus());
    return h('form.panel', { onsubmit: (e: Event) => { e.preventDefault(); void save(); } }, h('h1', {}, 'Bookmarked'), h('label', {}, 'Name', name), h('label', {}, 'Folder', where), h('div.pair', {}, h('button.main', { type: 'submit' }, 'Done'), h('button.danger', { type: 'button', onclick: async () => { await act('removeBookmark', id); void act('overlay', null); } }, 'Remove')));
  },
  clear: () => {
    const hours = h('select', { 'aria-label': 'How far back' }, ...([[1, 'The last hour'], [24, 'The last day'], [168, 'The last week'], [0, 'All of it']] as const).map(([v, t]) => h('option', { value: v }, t))) as HTMLSelectElement;
    const box = (id: string, label: string, hint: string, on: boolean) => h('label.check', {}, h('span', {}, h('b', {}, label), hint && h('small', {}, hint)), h('input.switch', { type: 'checkbox', role: 'switch', name: id, checked: on }));
    return h('form.sheet', { onsubmit: (e: Event) => { e.preventDefault(); const f = new FormData(e.target as HTMLFormElement); void act('clear', { hours: +hours.value, ...Object.fromEntries([...f.keys()].map(k => [k, true])) }); } },
      h('h1', {}, 'Clear browsing data'), h('label', {}, 'From', hours), box('history', 'History', '', true), box('pages', 'Pages you have read', 'The text and copies used for search.', false), box('downloads', 'List of downloads', 'All of it. The files stay.', false),
      box('cookies', 'Cookies and site data', 'All of it, whatever the time. Kept sites are spared.', true), box('kept', 'Kept sites’ data too', 'Signs you out everywhere. Saved passwords stay.', false), box('cache', 'Cached files', '', true),
      h('div.pair', {}, h('button.main', { type: 'submit' }, 'Clear'), h('button', { type: 'button', onclick: () => act('overlay', null) }, 'Cancel')));
  },
  dialog: () => {
    const d = store.state.dialog;
    if (!d) return null;
    const fields = d.fields.map(f => h('input', { type: f.secret ? 'password' : 'text', name: f.name, value: f.value, 'aria-label': f.label || d.title }) as HTMLInputElement);
    queueMicrotask(() => { fields[0]?.focus(); fields[0]?.select(); });
    const choices = d.choices?.map((c, i) => h('button.choice', { type: 'button', onclick: () => act('dialog', { choice: String(i) }) }, line('finger'), c)) ?? [];
    const f = h('form.sheet', { role: 'dialog', 'aria-label': d.title, onsubmit: (e: Event) => { e.preventDefault(); void act('dialog', Object.fromEntries(fields.map(f => [f.name, f.value]))); } }, h('h1', {}, d.title), d.text && h('p', {}, d.text),
      ...d.fields.map((f, i) => f.label ? h('label', {}, f.label, fields[i]) : fields[i]), h('div.choices', { hidden: !choices.length }, ...choices), h('div.pair', {}, d.ok && h('button.main', { type: 'submit' }, d.ok), d.other && h('button', { type: 'button', onclick: () => act('dialog', { other: '1' }) }, d.other), h('button', { type: 'button', onclick: () => act('dialog', null) }, 'Cancel')));
    if (d.slow) { const all = [...f.querySelectorAll('button')]; for (const b of all) b.disabled = true; setTimeout(() => { for (const b of all) b.disabled = false; if (f.isConnected) all[0]?.focus(); }, 500); }
    return f;
  },
  ...pageForms,
};
let shown: string | null = null, seed = '';
export const seedFinder = (text: string) => { seed += text; void act('overlay', 'omni'); };
export function over() {
  const box = $('over'), name = store.state.overlay, c = store.state.current;
  box.hidden = !name;
  if (!name) { shown = null; box.replaceChildren(); return; }
  const key = name + (name === 'dialog' ? store.state.dialog?.id : '');
  const first = shown !== key;
  if (!first && !(name in panels)) return; // these have fields and focus of their own
  shown = key;
  const inner = name === 'omni' || name === 'search' || name === 'tabs' ? finder(name, seed) : forms[name] ? forms[name](c) : c && panels[name] ? panels[name](c) : null;
  seed = '';
  if (!inner) { void act('overlay', null); return; }
  const inputs = () => [...box.querySelectorAll<HTMLElement>('button,input,select')], focused = inputs().indexOf(document.activeElement as HTMLElement), scroll = box.firstElementChild?.scrollTop ?? 0;
  box.className = 'over-' + name;
  box.replaceChildren(inner);
  if (!first) { inner.scrollTop = scroll; inputs()[focused]?.focus(); }
}
