import { DNS, ENGINES, type Settings } from '../shared/settings.ts';
import type { BookmarkInfo, DownloadInfo, ExtensionInfo, Inner, LoginInfo, VisitInfo } from '../shared/types.ts';
import { $, act, ago, bare, button, bytes, h, icon, line, link, plural, store } from './dom.ts';

const page = (title: string, actions: (Node | null | false)[], ...body: (Node | null | false)[]) => h('div.page', {}, h('header', {}, h('h1', {}, title), h('div.actions', {}, actions)), ...body);
const search = (label: string, fn: (q: string) => void) => { const f = h('input', { type: 'search', placeholder: label, 'aria-label': label, oninput: () => fn(f.value) }) as HTMLInputElement; return f; };
const said = (e: unknown) => (e as Error).message.replace(/^Error invoking.*?Error: /, '');
let told = '';
const note = () => told ? h('p.told', { role: 'status' }, told) : null;
/** Draw the page again after something on it changed. */
let again = () => {};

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
      const row = h('div.item', {}, h('time', {}, d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })), h('button.go', { title: v.url, ...link(e => act('visit', v.url, e)) }, h('span.icon', {}, icon(v.icon)), h('b', {}, v.title || bare(v.url)), h('span.where', {}, v.site)),
        button('close', 'Remove from history', async () => { await act('removeVisits', [v.id]); row.remove(); }, { cls: 'x' }));
      list.append(row);
      oldest = v.at;
    }
    end.hidden = rows.length < 200;
  };
  const end = h('button', { hidden: true, onclick: () => more(false) }, 'Older');
  void more(true);
  return page('History', [search('Search history', q => { query = q; oldest = Infinity; void more(true); }), h('button', { onclick: () => act('overlay', 'clear') }, 'Clear browsing data…')], list, end);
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
      h('button.go', { title: b.url ?? b.title, ...(b.url ? link(e => act('visit', b.url, e)) : { onclick: () => { folder = b.id; draw(); } }) }, h('span.icon', {}, b.url ? icon(b.icon) : line('folder')), h('b', {}, b.title), b.url && h('span.where', {}, bare(b.url))),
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

// Passwords --------------------------------------------------------------------------------------------------------------
function passwords(): HTMLElement {
  const list = h('div.rows'), locked = store.state.vaultLocked;
  let logins: LoginInfo[] = [], query = '';
  const draw = () => {
    const rows = logins.filter(l => (l.origin + ' ' + l.username).toLowerCase().includes(query.toLowerCase()));
    list.replaceChildren(...rows.map(l => {
      const word = h('code', {}, '••••••••');
      const show = h('button', { onclick: async () => { const hidden = show.textContent === 'Show'; word.textContent = hidden ? await act('reveal', l.id) : '••••••••'; show.textContent = hidden ? 'Hide' : 'Show'; } }, 'Show');
      const drop = h('button.danger', { onclick: async () => { if (drop.textContent !== 'Really delete') { drop.textContent = 'Really delete'; return; } await act('removeLogin', l.id); void load(); } }, 'Delete');
      return h('div.item.login', {}, h('button.go', link(e => act('visit', l.origin, e)), h('b', {}, bare(l.origin)), h('span.where', {}, l.username || '(no name)')), word, show, h('button', { title: 'It leaves the clipboard after 30 seconds', onclick: () => act('copyPassword', l.id) }, 'Copy'), drop);
    }), ...(rows.length ? [] : [h('p.fine', {}, query ? 'Nothing found.' : 'None yet. Sign in somewhere and Kudzu will offer to keep the site.')]));
  };
  const load = async () => { logins = await act('logins'); draw(); };
  void load();
  const bring = async () => {
    try { const r = await act('importLogins'); if (r) told = `${plural(r.count, 'login')} brought in. The file still holds them in plain text: delete ${r.file}`; } catch (e) { told = said(e); }
    again();
  };
  return page('Passwords', [search('Search passwords', q => { query = q; draw(); })], note(), h('p.lead', {}, locked ?? 'Encrypted on this computer with a key from your system keyring. A site with a saved password is a kept site.'), list,
    h('div.sources', {}, h('button', { disabled: !!locked, onclick: bring }, 'Bring in passwords from Chrome or Brave (CSV)…')));
}

// Extensions --------------------------------------------------------------------------------------------------------------
function extensions(): HTMLElement {
  const all: ExtensionInfo[] = store.state.extensions;
  const add = async (fn: () => Promise<unknown>) => { told = 'Working on it…'; again(); try { const r = await fn(); told = r === null ? '' : typeof r === 'string' ? r : 'Installed.'; } catch (e) { told = said(e); } again(); };
  const field = h('input', { type: 'text', placeholder: 'Address or id from the Chrome Web Store', 'aria-label': 'Address or id from the Chrome Web Store' }) as HTMLInputElement;
  return page('Extensions', [h('button.main', link(e => act('visit', 'https://chromewebstore.google.com/', e)), 'Chrome Web Store')], note(),
    h('div.cards', {}, ...all.map(x => h('article' + (x.enabled ? '' : '.off'), {}, h('div.top', {}, h('span.icon', {}, icon(x.icon, line('puzzle'))), h('div', {}, h('b', {}, x.name), h('span.where', {}, x.version)), toggle(x.enabled, `${x.name} on`, on => act('ext:enable', x.id, on).catch(e => { told = said(e); again(); }))), h('p', {}, x.description), x.error && h('p.error', {}, x.error),
      x.permissions.length ? h('details', {}, h('summary', {}, 'What it may do'), h('ul', {}, ...x.permissions.map(p => h('li', {}, p)))) : null,
      ...(x.allowed ?? []).map(({ what, text }) => h('p.fine', {}, `You let it ${text}. `, h('button', { onclick: () => act('ext:disallow', x.id, what).then(again) }, 'Take back'))),
      h('div.actions', {}, x.enabled && x.optionsUrl && h('button', { onclick: () => act('ext:options', x.id) }, 'Options'), x.enabled && h('button', { onclick: () => act('ext:pin', x.id, !x.pinned) }, x.pinned ? 'Unpin' : 'Pin to the bar'), h('button.danger', { onclick: () => act('ext:remove', x.id).then(again) }, 'Remove'))))),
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
  return page('Settings', [],
    h('section', {}, h('h2', {}, 'Search'), pick('engine', 'Search engine', Object.entries(ENGINES).map(([k, e]) => [k, e.name])), v.engine === 'custom' && line1('Its search address', '%s stands for what you type.', custom),
      flip('suggest', 'Suggestions while you type', 'Sends what you type to the search engine as you type it.')),
    h('section', {}, h('h2', {}, 'Looks'), pick('theme', 'Colours', [['system', 'Like the system'], ['light', 'Light'], ['dark', 'Dark']]), pick('newTab', 'New tab', [['garden', 'The road'], ['plain', 'Just the search field']]), flip('bookmarksBar', 'Bookmarks bar')),
    h('section', {}, h('h2', {}, 'Tabs'), pick('startup', 'At start', [['restore', 'Open what was open'], ['new', 'Open a new tab']], 'Pinned tabs always come back.'), pick('sleep', 'Put tabs to sleep', [[0, 'Never'], [10, 'After 10 minutes'], [30, 'After 30 minutes'], [120, 'After 2 hours']], 'Frees their memory. They come back as you left them.')),
    h('section', {}, h('h2', {}, 'Privacy'), flip('forget', 'Forget sites when their last tab closes', 'Signs you out and wipes what they stored, except on sites you keep.'), flip('shield', 'Stop ads and trackers', 'You can turn it off for one site from the shield in the bar.'), store.state.filters.length > 0 && pick('filter', 'Who filters requests', [['shield', 'Kudzu’s shield'], ['extensions', store.state.filters.join(', ').slice(0, 40)]], 'Only one can. With extensions, Kudzu no longer counts what was stopped, sends no privacy signal, and tries https first only for addresses you type.'),
      flip('thirdParty', 'Block other sites’ cookies inside a page', 'Takes effect when Kudzu starts next.'), flip('https', 'Use encrypted connections where a site has one'), flip('gpc', 'Tell sites not to sell or share your data', 'Sends the Global Privacy Control signal.'),
      flip('webrtc', 'Hide your local addresses from calls and games'), pick('dns', 'Look up site names through', [['', 'The system'], ...Object.entries(DNS).map(([k, d]) => [k, `${d.name}, encrypted`] as [Settings['dns'], string])]),
      flip('remember', 'Remember the pages you read', 'Their text and a copy, on this computer only. Never on kept sites unless you ask.'), h('div.sources', {}, h('button', { onclick: () => act('overlay', 'clear') }, 'Clear browsing data…'))),
    h('section', {}, h('h2', {}, 'Typing'), flip('savePasswords', 'Offer to save passwords'), flip('spellcheck', 'Check spelling')),
    h('section', {}, h('h2', {}, 'Downloads'), line1('Save files in', '', h('span.pair', {}, where, h('button', { onclick: (e: Event) => { e.preventDefault(); void act('downloadFolder'); } }, 'Change…'))), flip('askDownloads', 'Ask where to save each file')),
    about);
}

const PAGES: Record<Exclude<Inner, 'start'>, () => HTMLElement> = { history, bookmarks, downloads, passwords, extensions, settings };
export function innerPage(name: Exclude<Inner, 'start'>, fresh: boolean) {
  if (fresh) told = '';
  again = () => { const old = $('ground').firstElementChild, top = old?.scrollTop ?? 0, now = PAGES[name](); $('ground').replaceChildren(now); now.scrollTop = top; };
  again();
}
