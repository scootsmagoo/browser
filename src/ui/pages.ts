import { DNS, ENGINES, type Settings } from '../shared/settings.ts';
import type { BookmarkInfo, DownloadInfo, ExtensionInfo, Inner, VisitInfo } from '../shared/types.ts';
import { extensionPage } from './ext.ts';
import { closedList } from './closed.ts';
import { $, act, ago, bare, button, bytes, h, icon, line, link, plural, siteIcon, store } from './dom.ts';
import { PLACES } from './places.ts';
import { SECTIONS, freshSettings, laidOut, looks, searchWords } from './settings.ts';
import { passwords } from './passwords.ts';

export const page = (title: string, actions: (Node | null | false)[], ...body: (Node | null | false)[]) => h('div.page', {}, h('header', {}, h('h1', {}, title), h('div.actions', {}, actions)), ...body);
export const search = (label: string, fn: (q: string) => void) => { const f = h('input', { type: 'search', placeholder: label, 'aria-label': label, oninput: () => fn(f.value) }) as HTMLInputElement; return f; };
export const said = (e: unknown) => (e as Error).message.replace(/^Error invoking.*?Error: /, '');
let told = '';
export const note = () => told ? h('p.told', { role: 'status' }, told) : null;
/** Draw the page again after something on it changed. */
export let again = () => {};
export const redraw = () => again();
export const tell = (words: string) => { told = words; again(); };

// History ---------------------------------------------------------------------------------------------------------------
function history(): HTMLElement {
  const list = h('div.rows');
  let query = '', oldest = Infinity, day = '', asked = 0;
  const more = async (fresh: boolean) => {
    const n = ++asked, rows: VisitInfo[] = await act('history', query, fresh ? null : oldest);
    if (n !== asked) return;
    if (fresh) { list.replaceChildren(); day = ''; }
    if (!rows.length && fresh) list.append(h('p.fine', {}, query ? 'Nothing found.' : 'Nothing yet.'));
    for (const v of rows) {
      const d = new Date(v.at), name = d.toDateString() === new Date().toDateString() ? 'Today' : d.toDateString() === new Date(Date.now() - 864e5).toDateString() ? 'Yesterday' : d.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
      if (name !== day) { day = name; list.append(h('h2', {}, name)); }
      const row = h('div.item', {}, h('time', {}, d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })), h('button.go', { title: v.url, ...link(e => act('visit', v.url, e)) }, h('span.icon', {}, siteIcon(v.icon, v.site)), h('b', {}, v.title || bare(v.url)), h('span.where', {}, v.site)),
        button('close', 'Remove from history', async () => { await act('removeVisits', [v.id]); row.remove(); }, { cls: 'x' }));
      list.append(row);
      oldest = v.at;
    }
    end.hidden = rows.length < 200;
  };
  const end = h('button', { hidden: true, onclick: () => more(false) }, 'Older');
  void more(true);
  const closed = closedList();
  return page('History', [search('Search history', q => { query = q; closed.style.display = q ? 'none' : ''; oldest = Infinity; void more(true); }), h('button', { onclick: () => act('overlay', 'clear') }, 'Clear browsing data…')], closed, list, end);
}

// Bookmarks --------------------------------------------------------------------------------------------------------------
let folder = 1, carried: number | null = null;
function bookmarks(): HTMLElement {
  const all: BookmarkInfo[] = [], tree = h('nav.folders', { 'aria-label': 'Folders' }), list = h('div.rows'), from = h('div.sources');
  let query = '';
  const takes = (parent: number, before: number | null) => ({
    ondragover: (e: DragEvent) => { if (carried === null) return; e.preventDefault(); e.stopPropagation(); for (const x of document.querySelectorAll('.land')) x.classList.remove('land'); (e.currentTarget as Element).classList.add('land'); },
    ondrop: async (e: DragEvent) => { if (carried === null) return; e.preventDefault(); e.stopPropagation(); await act('setBookmark', carried, { parent, before }); void load(); },
  });
  const carry = (id: number) => ({ draggable: 'true', ondragstart: (e: DragEvent) => { carried = id; e.dataTransfer!.effectAllowed = 'move'; }, ondragend: () => { carried = null; for (const x of document.querySelectorAll('.land')) x.classList.remove('land'); } });
  const draw = () => {
    const branch = (id: number, name: string, depth: number): HTMLElement[] => [h('button' + (id === folder && !query ? '.on' : ''), { style: { paddingLeft: `${10 + depth * 16}px` }, onclick: () => { folder = id; query = ''; draw(); }, ...takes(id, null), ...(id > 2 ? carry(id) : {}) }, line('folder'), name),
      ...all.filter(b => b.parent === id && !b.url).flatMap(b => branch(b.id, b.title, depth + 1))];
    tree.replaceChildren(...branch(1, 'Bookmarks bar', 0), ...branch(2, 'Other bookmarks', 0));
    const rows = query ? all.filter(b => b.url && (b.title + ' ' + b.url).toLowerCase().includes(query.toLowerCase())) : all.filter(b => b.parent === folder);
    list.replaceChildren(...rows.map(b => h('div.item', { ...carry(b.id), ...takes(b.parent, b.id), oncontextmenu: (e: Event) => { e.preventDefault(); void act('bookmarkMenu', b.id); } },
      h('button.go', { title: b.url ?? b.title, ...(b.url ? link(e => act('visit', b.url, e)) : { onclick: () => { folder = b.id; draw(); } }) }, h('span.icon', {}, b.url ? siteIcon(b.icon, new URL(b.url).hostname || b.title) : line('folder')), h('b', {}, b.title), b.url && h('span.where', {}, bare(b.url))),
      h('button', { onclick: async () => { await act('editBookmark', b.id); void load(); } }, 'Edit'), button('close', b.url ? 'Delete bookmark' : 'Delete folder and all in it', async () => { await act('removeBookmark', b.id); void load(); }, { cls: 'x' }))),
      ...(rows.length ? [] : [h('p.fine', {}, query ? 'Nothing found.' : 'Empty. Press Ctrl+D on a page to bookmark it.')]));
  };
  const load = async () => { all.splice(0, all.length, ...await act('bookmarks')); draw(); };
  void load();
  void act('browsers').then((b: { name: string; path: string }[]) => from.replaceChildren(...b.map(({ name, path }) => h('button', { onclick: async () => { const got = await act('importFrom', path); told = got ? `${plural(got.bookmarks, 'bookmark')} and ${plural(got.visits, 'page')} of history brought in from ${name}.` : 'Nothing was found there.'; again(); } }, `Bring in from ${name}`)),
    h('button', { onclick: async () => { const n = await act('importBookmarks'); if (n !== null) { told = `${plural(n, 'bookmark')} brought in.`; again(); } } }, 'From a file…'), h('button', { onclick: () => act('exportBookmarks') }, 'Export…')));
  return page('Bookmarks', [search('Search bookmarks', q => { query = q; draw(); }), h('button', { onclick: async () => { await act('newFolder', folder); void load(); } }, 'New folder…')], note(), h('div.two', {}, tree, list), from);
}

// Downloads --------------------------------------------------------------------------------------------------------------
export function downloadRow(d: DownloadInfo, small = false): HTMLElement {
  const act1 = (label: string, what: string) => h('button', { onclick: async () => { await act('download', d.id, what); if (what === 'remove') again(); } }, label), going = d.state === 'going' || d.state === 'paused';
  const left = d.speed && d.size ? Math.round((d.size - d.got) / d.speed) : 0;
  const says = d.state === 'going' ? `${bytes(d.got)}${d.size ? ` of ${bytes(d.size)}` : ''}${d.speed ? `, ${bytes(d.speed)}/s` : ''}${left > 1 ? `, ${left < 90 ? `${left} s` : `${Math.round(left / 60)} min`} left` : ''}`
    : d.state === 'paused' ? `Paused at ${bytes(d.got)}` : d.state === 'done' ? d.exists ? `${bytes(d.got)}, ${ago(d.at)}` : 'Deleted or moved' : d.state === 'cancelled' ? 'Cancelled' : 'Did not finish';
  return h('div.item.dl', {}, h('div.about', {}, h('b', { title: d.path }, d.name), h('span.where', {}, says), !small && h('span.where', { title: d.url }, bare(d.url).slice(0, 90)), going && d.size ? h('progress', { max: d.size, value: d.got }) : null),
    d.state === 'going' && act1('Pause', 'pause'), d.state === 'paused' && act1('Resume', 'resume'), going && act1('Cancel', 'cancel'), d.state === 'done' && d.exists && act1('Open', 'open'), d.state === 'done' && d.exists && act1('Show in folder', 'show'),
    (d.state === 'failed' || d.state === 'cancelled') && act1('Try again', 'retry'), !small && !going && button('close', 'Remove from the list. The file stays', async () => { await act('download', d.id, 'remove'); again(); }, { cls: 'x' }));
}
function downloads(): HTMLElement {
  const list = h('div.rows');
  void act('downloads').then((all: DownloadInfo[]) => list.replaceChildren(...(all.length ? all.map(d => downloadRow(d)) : [h('p.fine', {}, 'Nothing downloaded yet.')])));
  return page('Downloads', [h('button', { onclick: async () => { await act('clearDownloads'); again(); } }, 'Clear the list')], list);
}

// Extensions --------------------------------------------------------------------------------------------------------------
let about = ''; // the extension whose own page is open
function extensions(): HTMLElement {
  const all: ExtensionInfo[] = store.state.extensions, one = all.find(x => x.id === about);
  const add = async (fn: () => Promise<unknown>) => { told = 'Working on it…'; again(); try { const r = await fn(); told = r === null ? '' : typeof r === 'string' ? r : 'Installed.'; } catch (e) { told = said(e); } again(); };
  if (one) return extensionPage(one, { back: () => { about = told = ''; again(); }, run: fn => void add(async () => { const r = await fn(); return typeof r === 'string' ? r : null; }), toggle, told: note() });
  const field = h('input', { type: 'text', placeholder: 'Address or id from the Chrome Web Store', 'aria-label': 'Address or id from the Chrome Web Store' }) as HTMLInputElement;
  return page('Extensions', [h('button.main', link(e => act('visit', 'https://chromewebstore.google.com/', e)), 'Chrome Web Store')], note(),
    h('div.cards', {}, ...all.map(x => h('article' + (x.enabled ? '' : '.off'), {}, h('div.top', {}, h('span.icon', {}, icon(x.icon, line('puzzle'))), h('div', {}, h('b', {}, x.name), h('span.where', {}, x.version)), toggle(x.enabled, `${x.name} on`, on => act('ext:enable', x.id, on).catch(e => { told = said(e); again(); }))), h('p', {}, x.description), x.error && h('p.error', {}, x.error), x.wants?.length ? h('p.error', {}, 'Its new version wants more, so it is off.') : null,
      x.permissions.length ? h('details', {}, h('summary', {}, 'What it may do'), h('ul', {}, ...x.permissions.map(p => h('li', {}, p)))) : null,
      ...(x.allowed ?? []).map(({ what, text }) => h('p.fine', {}, `You let it ${text}. `, h('button', { onclick: () => act('ext:disallow', x.id, what).then(again) }, 'Take back'))),
      h('div.actions', {}, h('button', { onclick: () => { about = x.id; told = ''; again(); $('ground').firstElementChild!.scrollTop = 0; } }, 'Details'), x.enabled && x.optionsUrl && h('button', { onclick: () => act('ext:options', x.id) }, 'Options'), x.enabled && h('button', { onclick: () => act('ext:pin', x.id, !x.pinned) }, x.pinned ? 'Unpin' : 'Pin to the bar'), h('button.danger', { onclick: () => act('ext:remove', x.id).then(again) }, 'Remove'))))),
    !all.length && h('p.fine', {}, 'None yet. Open the Chrome Web Store and press its install button, or paste an address here.'),
    h('div.sources', {}, field, h('button', { onclick: () => field.value.trim() && add(() => act('ext:install', field.value.trim())) }, 'Install'), h('button', { onclick: () => add(() => act('ext:unpacked')) }, 'Load an unpacked one…'), h('button', { onclick: () => add(() => act('ext:update')) }, 'Update all')));
}

// Settings ----------------------------------------------------------------------------------------------------------------
export function toggle(on: boolean, label: string, fn: (on: boolean) => void) { const i = h('input.switch', { type: 'checkbox', role: 'switch', checked: on, 'aria-label': label, onchange: () => fn(i.checked) }) as HTMLInputElement; return i; }
function settings(): HTMLElement {
  const v = store.state.settings, set = <K extends keyof Settings>(k: K, x: Settings[K]) => act('set', k, x);
  const line1 = (name: string, hint: string, control: Node) => h('label.set', {}, h('span', {}, h('b', {}, name), hint && h('small', {}, hint)), control);
  const flip = (k: { [K in keyof Settings]: Settings[K] extends boolean ? K : never }[keyof Settings], name: string, hint = '') => line1(name, hint, toggle(v[k], name, on => set(k, on)));
  const pick = <K extends keyof Settings>(k: K, name: string, options: [Settings[K], string][], hint = '') => {
    const e = h('select', { 'aria-label': name, onchange: () => set(k, options[(e as HTMLSelectElement).selectedIndex][0]) }, ...options.map(([x, label]) => h('option', { selected: x === v[k] }, label)));
    return line1(name, hint, e);
  };
  const about = h('p.fine'), where = h('code');
  void act('about').then(a => { about.textContent = `Kudzu ${a.version}, on Chromium ${a.chromium} (Electron ${a.electron}). ${a.filters ? 'The ad and tracker lists are loaded.' : 'The ad and tracker lists are not loaded yet.'} Profile: ${a.profile}`; where.textContent = a.folder; });
  const custom = h('input', { type: 'text', value: v.engineUrl, placeholder: 'https://example.com/search?q=%s', 'aria-label': 'Search address', onchange: () => set('engineUrl', custom.value.trim()) }) as HTMLInputElement;
  const rows = { row: line1, flip, pick };
  return laidOut(page('Settings', [],
    h('section', {}, h('h2', {}, 'Search'), pick('engine', 'Search engine', Object.entries(ENGINES).map(([k, e]) => [k, e.name])), v.engine === 'custom' && line1('Its search address', '%s stands for what you type.', custom),
      flip('suggest', 'Suggestions while you type', 'Sends what you type to the search engine as you type it.'),
      searchWords()),
    h('section', {}, h('h2', {}, 'Looks'), pick('theme', 'Colours', [['system', 'Like the system'], ['light', 'Light'], ['dark', 'Dark']]), pick('newTab', 'New tab', [['garden', 'The road'], ['plain', 'Just the search field'], ['picture', 'A picture of yours']]), flip('bookmarksBar', 'Bookmarks bar'),
      ...looks(rows)),
    h('section', {}, h('h2', {}, 'Tabs'), pick('startup', 'At start', [['restore', 'Open what was open'], ['new', 'Open a new tab']], 'Pinned tabs always come back.'), pick('sleep', 'Put tabs to sleep', [[0, 'Never'], [10, 'After 10 minutes'], [30, 'After 30 minutes'], [120, 'After 2 hours']], 'Frees their memory. They come back as you left them.')),
    h('section', {}, h('h2', {}, 'Privacy'), flip('forget', 'Forget sites when their last tab closes', 'Signs you out and wipes what they stored, except on sites you keep.'), flip('shield', 'Stop ads and trackers', 'You can turn it off for one site from the shield in the bar.'), store.state.filters.length > 0 && pick('filter', 'With a blocker of your own', [['shield', 'The shield works too'], ['extensions', `Only ${store.state.filters.join(' and ')}`.slice(0, 40)]], 'They work side by side. Private windows have no extensions, so there it is always the shield.'),
      flip('thirdParty', 'Block other sites’ cookies inside a page', 'Takes effect when Kudzu starts next.'), flip('https', 'Use encrypted connections where a site has one'), flip('gpc', 'Tell sites not to sell or share your data', 'Sends the Global Privacy Control signal.'),
      flip('webrtc', 'Hide your local addresses from calls and games'), pick('dns', 'Look up site names through', [['', 'The system'], ...Object.entries(DNS).map(([k, d]) => [k, `${d.name}, encrypted`] as [Settings['dns'], string])]),
      flip('remember', 'Remember the pages you read', 'Their text and a copy, on this computer only. Never on kept sites unless you ask.'), h('div.sources', {}, h('button', { onclick: () => act('overlay', 'clear') }, 'Clear browsing data…'))),
    h('section', {}, h('h2', {}, 'Typing'), flip('savePasswords', 'Offer to save passwords'), flip('fillForms', 'Offer cards and addresses', 'To save them, and to fill them in from the list under a field.'), flip('spellcheck', 'Check spelling')),
    h('section', {}, h('h2', {}, 'Extensions'), flip('updateExtensions', 'Keep them up to date', 'Once a day the Chrome Web Store is told which extensions you have, and asked for newer versions. One that wants more is turned off until you say yes.')),
    h('section', {}, h('h2', {}, 'Updates'), flip('updates', 'Say when a newer Chromium is out', 'Looks once a day at the list of Electron’s releases. Nothing about you is sent.')),
    h('section', {}, h('h2', {}, 'Downloads'), line1('Save files in', '', h('span.pair', {}, where, h('button', { onclick: (e: Event) => { e.preventDefault(); void act('downloadFolder'); } }, 'Change…'))), flip('askDownloads', 'Ask where to save each file')),
    ...SECTIONS.map(s => s(rows)),
    about));
}

let fresh = false;
const PAGES: Record<Exclude<Inner, 'start'>, () => HTMLElement> = { history, bookmarks, downloads, passwords: () => passwords(fresh), extensions, settings, ...PLACES };
export function innerPage(name: Exclude<Inner, 'start'>, first: boolean) {
  fresh = first;
  if (first) { told = about = ''; freshSettings(); }
  again = () => {
    if (store.state.current?.inner !== name) return; // something that took a while, and you have gone on
    const box = $('ground'), old = box.firstElementChild, top = old?.scrollTop ?? 0, now = PAGES[name](), fields = () => [...box.querySelectorAll<HTMLElement>('button,input,select')], at = fields().indexOf(document.activeElement as HTMLElement);
    box.replaceChildren(now); now.scrollTop = top;
    fields()[at]?.focus({ preventScroll: true });
  };
  again();
  fresh = false;
}
