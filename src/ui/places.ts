import { COMMANDS, comboOf, holder, keyOf, mayBind, type Command } from '../shared/commands.ts';
import { ENGINES } from '../shared/settings.ts';
import type { LaterInfo, SiteRecord, TaskInfo } from '../shared/types.ts';
import { act, ago, bare, button, bytes, h, icon, line, link, plural, siteIcon, store } from './dom.ts';
import { again, page, search, toggle } from './pages.ts';

// Sites ------------------------------------------------------------------------------------------------------------------
export const ASKED: Record<string, string> = { geolocation: 'Location', notifications: 'Notifications', media: 'Camera and microphone', 'clipboard-read': 'Clipboard', popups: 'Pop-ups', 'display-capture': 'Screen', 'local-network': 'Your own network', 'storage-access': 'Its own cookies inside other sites', 'top-level-storage-access': 'Its own cookies inside other sites',
  midi: 'MIDI devices', midiSysex: 'MIDI devices', 'idle-detection': 'When you are away', 'window-management': 'Windows on your screens' };
const KINDS: [name: string, is: (s: SiteRecord) => boolean][] = [
  ['All', () => true], ['Kept', s => s.kept], ['With permissions', s => s.allowed.length > 0], ['Zoomed', s => s.zoom.length > 0], ['Shield off', s => !s.shield], ['Edited', s => s.mods > 0],
];
const unfolded = new Set<string>();
let kind = 0, siteQuery = '';
function sites(): HTMLElement {
  const list = h('div.rows', { 'aria-live': 'polite' }), kinds = h('div.kinds', { role: 'group', 'aria-label': 'Which sites' });
  let all: SiteRecord[] = [];
  const set = async (s: SiteRecord, ...a: unknown[]) => { await act('face:site', s.site, ...a); void load(); };
  const choice = <T>(label: string, now: T, options: [T, string][], fn: (v: T) => void) => { const e = h('select', { 'aria-label': label, onchange: () => fn(options[e.selectedIndex][0]) }, ...options.map(([v, name]) => h('option', { selected: v === now }, name))) as HTMLSelectElement; return e; };
  const row = (name: string, hint: string, control: Node) => h('div.set', {}, h('span', {}, h('b', {}, name), hint && h('small', {}, hint)), control);
  const says = (s: SiteRecord) => [s.kept && 'Kept', ...s.allowed.map(a => `${ASKED[a.what] ?? a.what} ${a.allow ? 'allowed' : 'blocked'}`), !s.shield && 'shield off', ...s.zoom.map(z => `${Math.round(1.2 ** z.level * 100)}%`), s.logins && plural(s.logins, 'login'), s.mods && plural(s.mods, 'edit'), s.stored > 0 && bytes(s.stored), s.cookies && plural(s.cookies, 'cookie')].filter(Boolean).join(', ');
  const draw = () => {
    kinds.replaceChildren(...KINDS.map(([name, is], i) => { const n = all.filter(is).length; return h('button' + (i === kind ? '.on' : ''), { 'aria-pressed': String(i === kind), disabled: !n && i > 0, onclick: () => { kind = i; draw(); } }, name, h('span', {}, String(n))); }));
    const rows = all.filter(s => KINDS[kind][1](s) && s.site.includes(siteQuery.trim().toLowerCase()));
    const focused = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('[data-site]')?.dataset.site, nth = focused ? [...list.querySelectorAll<HTMLElement>(`[data-site="${CSS.escape(focused)}"] :is(summary,button,select,input)`)].indexOf(document.activeElement as HTMLElement) : -1;
    list.replaceChildren(...rows.map(s => {
      const body = h('div.inside');
      const fill = () => body.replaceChildren(
        row('Keep this site', s.kept ? 'It may remember you: what it stores stays.' : 'It forgets you when its last tab closes.', toggle(s.kept, `Keep ${s.site}`, on => void set(s, 'kept', on))),
        row('Stop ads and trackers', '', toggle(s.shield, `Stop ads and trackers on ${s.site}`, on => void set(s, 'shield', on))),
        row('Remember the pages I read', '', choice(`Remember pages of ${s.site}`, s.remember, [[null, 'As usual'], [true, 'Always'], [false, 'Never']], v => void set(s, 'remember', v))),
        ...s.allowed.map(a => row(ASKED[a.what] ?? a.what, s.allowed.some(b => b.origin !== a.origin) ? bare(a.origin) : '', choice<boolean | null>(`${ASKED[a.what] ?? a.what} for ${bare(a.origin)}`, a.allow, [[true, 'Allow'], [false, 'Block'], [null, 'Ask again']], v => void (v === null ? set(s, 'ask', a.what, a.origin) : set(s, 'allow', { what: a.what, allow: v }, a.origin))))),
        ...s.zoom.map(z => row('Zoom', `${z.host}, ${Math.round(1.2 ** z.level * 100)}%`, h('button', { onclick: () => set(s, 'zoom', z.host) }, 'Reset'))),
        s.cookies || s.stored ? row('What it stored here', [s.cookies && plural(s.cookies, 'cookie'), s.stored && bytes(s.stored)].filter(Boolean).join(', ') + '. Deleting it signs you out.', h('button', { onclick: () => set(s, 'wipe') }, 'Delete')) : '',
        s.logins ? row('Saved logins', plural(s.logins, 'login'), h('button', { onclick: () => act('inner', 'passwords') }, 'Passwords')) : '',
        h('div.actions', {}, h('button', link(e => act('visit', `https://${s.site}/`, e)), 'Open'), h('button.danger', { onclick: async () => { await act('face:forgetSite', s.site); void load(); } }, 'Forget this site completely…')));
      if (unfolded.has(s.site)) fill();
      return h('details.site', { 'data-site': s.site, open: unfolded.has(s.site), ontoggle: (e: Event) => { if ((e.target as HTMLDetailsElement).open) { unfolded.add(s.site); if (!body.childElementCount) fill(); } else unfolded.delete(s.site); } }, h('summary', {}, h('span.icon', {}, siteIcon(s.icon, s.site)), h('b', {}, s.site), h('span.where', {}, says(s))), body);
    }), ...(rows.length ? [] : [h('p.fine', {}, all.length ? 'Nothing found.' : 'No site has anything here just now.')]));
    if (nth >= 0) list.querySelectorAll<HTMLElement>(`[data-site="${CSS.escape(focused!)}"] :is(summary,button,select,input)`)[nth]?.focus();
  };
  const load = async () => {
    const had = new Map(all.map(s => [s.site, s.stored]));
    all = (await act('face:sites') as SiteRecord[]).map(s => ({ ...s, stored: had.get(s.site) ?? 0 })); draw();
    const sizes: Record<string, number> = await act('face:stored', all.map(s => s.site));
    let news = false; for (const s of all) if (s.stored !== (sizes[s.site] ?? 0)) { s.stored = sizes[s.site] ?? 0; news = true; }
    if (news) draw();
  };
  void load();
  const field = search('Search sites', q => { siteQuery = q; draw(); }); field.value = siteQuery;
  return page('Sites', [field], h('p.lead', {}, store.state.settings.forget ? 'Sites you have not kept are forgotten when their last tab closes, and leave this list then, unless you changed something for them.' : 'Forgetting is off in the settings: what sites store stays until you delete it.'), kinds, list);
}

// The reading list -------------------------------------------------------------------------------------------------------
function reading(): HTMLElement {
  const list = h('div.rows');
  let all: LaterInfo[] = [], query = '';
  const change = (what: string, ...a: unknown[]) => async () => { await act('face:' + what, ...a); void load(); };
  const draw = () => {
    const rows = all.filter(l => (l.title + ' ' + l.url).toLowerCase().includes(query.toLowerCase()));
    list.replaceChildren(...[false, true].flatMap(read => {
      const some = rows.filter(l => (l.read !== null) === read);
      return some.length ? [h('h2', {}, read ? 'Read' : `To read (${some.length})`), ...some.map(l => h('div.item' + (read ? '' : '.new'), {}, h('button.go', { title: l.url, ...link(e => act('visit', l.url, e)) }, h('span.icon', {}, siteIcon(l.icon, l.site)), h('b', {}, l.title), h('span.where', {}, `${l.site}, ${ago(l.at)}`)),
        h('button', { onclick: change('setRead', l.id, !read) }, read ? 'Not read yet' : 'Mark as read'), button('close', 'Take off the list', change('unlist', l.id), { cls: 'x' })))] : [];
    }), ...(rows.length ? [] : [h('p.fine', {}, query ? 'Nothing found.' : 'Nothing to read. Right-click a page or a link and choose “Read later”.')]));
  };
  const load = async () => { all = await act('face:reading'); draw(); };
  void load();
  return page('Reading list', [search('Search the list', q => { query = q; draw(); })], list);
}

// Keyboard shortcuts -----------------------------------------------------------------------------------------------------
let clash: { id: string; combo: string; says: string; mayTake: boolean } | null = null, recording = '', keyQuery = '';
function shortcuts(): HTMLElement {
  const { keys } = store.state.settings, bind = async (c: Command, combo: string | null) => { recording = ''; clash = null; await act('face:record', false); await act('face:bind', c.id, combo); setTimeout(again, 40); };
  const stop = () => { if (!recording) return; recording = ''; void act('face:record', false); again(); };
  const rows = COMMANDS.map(c => {
    const now = keyOf(c, keys), changed = keys[c.id] !== undefined, listening = recording === c.id;
    const box = h('button.keybox' + (listening ? '.listening' : ''), { 'aria-label': listening ? `Press the keys for ${c.label}` : `${c.label}: ${now || 'no key'}. Press to change`, 'data-key': c.id,
      onclick: async () => { clash = null; recording = c.id; await act('face:record', true); again(); document.querySelector<HTMLElement>('.listening')?.focus(); },
      onblur: () => { if (listening) setTimeout(() => { if (recording === c.id && !document.querySelector('.listening:focus')) stop(); }, 60); },
      onkeydown: (e: KeyboardEvent) => {
        if (!listening) return;
        e.preventDefault(); e.stopPropagation();
        if (e.key === 'Escape' && !e.shiftKey) return stop();
        if (e.key === 'Backspace' && !e.ctrlKey && !e.altKey) return void bind(c, '');
        if (/^(Control|Shift|Alt|Meta|AltGraph)$/.test(e.key)) return;
        const combo = comboOf({ key: e.key, ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey, meta: e.metaKey }), other = holder(combo, keys, c.id);
        if (!mayBind(combo)) clash = { id: c.id, combo, says: /^Shift\+|^.$/.test(combo) ? 'Hold Ctrl or Alt with it.' : `${combo} is needed for other things.`, mayTake: false };
        else if (other) clash = { id: c.id, combo, says: `${combo} is “${other.label}”.`, mayTake: !other.also?.includes(combo) };
        else return void bind(c, combo);
        stop(); again();
      } }, listening ? 'Press the keys…' : now ? h('kbd', {}, now) : 'None');
    return { c, row: h('div.set', {}, h('span', {}, h('b', {}, c.label), c.also && h('small', {}, `Also ${c.also.join(', ')}`)),
      h('span.pair', {}, clash?.id === c.id && h('span.clash', { role: 'alert' }, clash.says, clash.mayTake && h('button.main', { onclick: () => bind(c, clash!.combo) }, 'Use it here instead'), h('button', { onclick: () => { clash = null; again(); } }, clash.mayTake ? 'Leave it' : 'OK')),
        changed && h('button', { title: c.key ? `Back to ${c.key}` : 'It came without a key', onclick: () => bind(c, null) }, 'Restore'), box)) };
  });
  const body = h('div.sections'), draw = () => {
    const words = keyQuery.toLowerCase().split(/\s+/).filter(Boolean), fits = rows.filter(({ c }) => words.every(w => `${c.part} ${c.label} ${c.words ?? ''} ${keyOf(c, keys)} ${c.also?.join(' ') ?? ''}`.toLowerCase().includes(w)));
    body.replaceChildren(...[...new Set(fits.map(r => r.c.part))].map(part => h('section', {}, h('h2', {}, part), ...fits.filter(r => r.c.part === part).map(r => r.row))), fits.length ? '' : h('p.fine', {}, 'Nothing found.'));
  };
  draw();
  const field = search('Search by name or key', q => { keyQuery = q; draw(); }); field.value = keyQuery;
  return page('Keyboard shortcuts', [field, h('button', { disabled: !Object.keys(keys).length, onclick: async () => { await act('set', 'keys', {}); setTimeout(again, 40); } }, 'Restore all')],
    h('p.lead', {}, 'Press a key to change it, Backspace to leave a command without one. Ctrl+1 to 9 go to tabs by number.'), body);
}

// Tasks -------------------------------------------------------------------------------------------------------------------
function tasks(): HTMLElement {
  const body = h('tbody'), sum = h('p.fine'), rows = new Map<number, { row: HTMLElement; cells: HTMLElement[]; end: HTMLElement }>();
  let by: 'memory' | 'cpu' | 'name' = 'memory';
  const look = async () => {
    const all: TaskInfo[] = await act('face:tasks');
    all.sort((a, b) => by === 'name' ? a.name.localeCompare(b.name) : b[by] - a[by]);
    for (const [pid, r] of rows) if (!all.some(t => t.pid === pid)) { r.row.remove(); rows.delete(pid); }
    for (const [i, t] of all.entries()) {
      let r = rows.get(t.pid);
      if (!r) {
        const cells = Array.from({ length: 4 }, () => h('td')), end = h('td');
        end.append(h('button.danger', { onclick: () => act('face:endTask', t.pid).then(look) }, 'End'));
        rows.set(t.pid, r = { row: h('tr', {}, ...cells, end), cells, end });
      }
      if (r.cells[0].dataset.name !== t.name) { r.cells[0].dataset.name = t.name; r.cells[0].replaceChildren(h('span.task', {}, h('span.icon', {}, t.kind === 'Page' && t.tabs.length ? icon(t.icon, line('page')) : line(t.kind === 'Extension' ? 'puzzle' : 'dials')), t.tabs.length ? h('button.go', { title: 'Go to this tab', onclick: () => act('show', t.tabs[0]) }, h('b', {}, t.name)) : h('b', {}, t.name))); (r.end.firstChild as HTMLElement).setAttribute('aria-label', `End ${t.name}`); }
      for (const [n, text] of [t.kind, bytes(t.memory), `${t.cpu.toFixed(t.cpu < 10 ? 1 : 0)}%`].entries()) if (r.cells[n + 1].textContent !== text) r.cells[n + 1].textContent = text;
      (r.end.firstChild as HTMLElement).hidden = !t.mayEnd;
      if (body.children[i] !== r.row) body.insertBefore(r.row, body.children[i] ?? null);
    }
    sum.textContent = `${plural(all.length, 'process', 'processes')}, ${bytes(all.reduce((n, t) => n + t.memory, 0))} that nothing else shares. Ending a page’s process loses what you typed there; the tab stays.`;
  };
  const head = (name: string, key?: typeof by) => h('th', { 'aria-sort': key === by ? key === 'name' ? 'ascending' : 'descending' : null }, key ? h('button', { onclick: (e: Event) => { by = key; for (const th of (e.target as Element).closest('tr')!.children) th.removeAttribute('aria-sort'); (e.target as Element).closest('th')!.setAttribute('aria-sort', key === 'name' ? 'ascending' : 'descending'); void look(); } }, name) : name);
  const now = page('Task manager', [], h('table.tasks', {}, h('thead', {}, h('tr', {}, head('Task', 'name'), head('Kind'), head('Memory', 'memory'), head('Processor', 'cpu'), h('th', {}, ''))), body), sum);
  void look();
  const timer = setInterval(() => { if (now.isConnected) void look(); else clearInterval(timer); }, 2000);
  return now;
}

// The first start ----------------------------------------------------------------------------------------------------------
function welcome(): HTMLElement {
  const v = store.state.settings, done = () => act('face:welcomed'), more = h('div.more-first');
  void act('face:welcome').then((w: { browsers: { name: string; path: string }[]; can: boolean; is: boolean }) => more.replaceChildren(...(w.browsers.length ? [h('section', {}, h('h2', {}, 'Bring your bookmarks and history along'), h('p.fine', {}, 'They are copied. The other browser keeps its own. Passwords come over as a file, on the passwords page.'),
    h('div.kinds', {}, ...w.browsers.map(b => { const one = h('button', { onclick: async () => { (one as HTMLButtonElement).disabled = true; one.textContent = `Copying from ${b.name}…`; const got = await act('importFrom', b.path); one.textContent = got ? `${b.name}: ${plural(got.bookmarks, 'bookmark')}, ${plural(got.visits, 'page')} copied` : `Nothing found in ${b.name}`; } }, `From ${b.name}`); return one; })))] : []),
    ...(w.can && !w.is ? [h('section', {}, h('h2', {}, 'Links from other programs'), h('div.kinds', {}, h('button', { onclick: async (e: Event) => { const b = e.target as HTMLButtonElement; b.disabled = true; const d = await act('face:makeDefault'); b.textContent = d.is ? 'They open in Kudzu now' : 'The system did not take it'; } }, 'Open them in Kudzu')))] : [])));
  const engine = h('div.kinds', { role: 'radiogroup', 'aria-label': 'Search engine' }, ...Object.entries(ENGINES).filter(([k]) => k !== 'custom').map(([k, e]) => h('label.choice', {}, h('input', { type: 'radio', name: 'engine', checked: k === v.engine, onchange: () => act('set', 'engine', k) }), e.name)));
  return h('div.page.first', {}, h('h1', {}, 'Welcome to Kudzu'), h('p.lead', {}, 'Tabs are on the left. The rest is where you expect it.'),
    h('section', {}, h('h2', {}, 'Search with'), engine), more,
    h('section', {}, h('h2', {}, 'One thing is different'), h('p', {}, 'A site forgets you when you close its last tab. If you want it to know you next time, say “Keep it” when you sign in, or keep it from the lock in the address bar. You can turn this off in the settings.')),
    h('div.pair', {}, h('button.main', { onclick: done }, 'Start browsing')));
}

export const PLACES = { sites, reading, shortcuts, tasks, welcome };
