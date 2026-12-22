import type { Current, Found, LoginInfo, SiteInfo, State, TrailInfo } from '../shared/types.ts';
import { asUrl, searchUrl } from '../shared/site.ts';
import { Garden } from './garden.ts';
import { LANE, LEFT, ROW, layVine, stem } from './vine.ts';

declare const kudzu: { act(name: string, ...args: unknown[]): Promise<any>; onState(fn: (s: State) => void): void; onTell(fn: (what: string, arg: any) => void): void };
const { act } = kudzu;
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
type Props = Record<string, any>;
/** Elements only ever get text, never markup: titles and page text come from strangers. */
function h(tag: string, props: Props = {}, ...kids: (Node | string | null | false | undefined)[]): HTMLElement {
  const [name, ...cls] = tag.split('.'), e = document.createElement(name || 'div');
  if (cls.length) e.className = cls.join(' ');
  for (const [k, v] of Object.entries(props)) if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (v === true) e.setAttribute(k, ''); else if (v !== false && v != null) e.setAttribute(k, v);
  e.append(...kids.filter((k): k is Node | string => k != null && k !== false));
  return e;
}
const SVG = 'http://www.w3.org/2000/svg';
function s(tag: string, props: Props = {}, ...kids: Node[]) { const e = document.createElementNS(SVG, tag); for (const [k, v] of Object.entries(props)) e.setAttribute(k, String(v)); e.append(...kids); return e; }
const LEAF = 'M0 6C-2.4 6-7.4 5-7.2.2-6-1.4-4.3-1.4-3.1-.7-4.1-4.3-1.4-7.2 0-8.2 1.4-7.2 4.1-4.3 3.1-.7 4.3-1.4 6-1.4 7.2.2 7.4 5 2.4 6 0 6Z';
const BLOOM = 'M0-8C3-7 4-4.6 2.6-3 5.4-3.4 7-1 5.6 1 4.4 2.6 2.6 2.4 2 1.8 2.6 4 1.6 6 0 6.4-1.6 6-2.6 4-2 1.8-2.6 2.4-4.4 2.6-5.6 1-7-1-5.4-3.4-2.6-3-4-4.6-3-7 0-8Z';
function icon(d: string, cls = '') { return s('svg', { viewBox: '-10 -10 20 20', class: 'icon ' + cls, 'aria-hidden': 'true' }, s('path', { d })); }
const ago = (t: number) => {
  const m = (Date.now() - t) / 6e4;
  if (m < 2) return 'just now';
  if (m < 60) return `${Math.round(m)} min ago`;
  if (m < 60 * 24) { const n = Math.round(m / 60); return `${n} hour${n === 1 ? '' : 's'} ago`; }
  const d = Math.round(m / 1440);
  return d < 45 ? `${d} day${d === 1 ? '' : 's'} ago` : `${Math.round(d / 30.4)} months ago`;
};
const bytes = (n: number) => n < 1000 ? `${n} B` : n < 1e6 ? `${Math.round(n / 1e3)} kB` : `${(n / 1e6).toFixed(1)} MB`;
const plural = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`;

let state: State = { trails: [], current: null, kept: [], vaultLocked: null, overlay: null };
let seed = '';
const unfolded = new Set<number>();

// Tabs ------------------------------------------------------------------------------------------------------------------
function tabs(list: TrailInfo[]): HTMLElement {
  const cur = state.current, kept = new Set(state.kept);
  return h('ul.tabs', {}, ...list.flatMap(t => t.leaves.map(l => {
    const n = t.nodes.find(n => n.id === l.node), title = n ? n.title || n.url.replace(/^https?:\/\//, '') : 'New tab', here = l.id === cur?.leaf;
    const mark = icon(n && kept.has(n.site) ? BLOOM : LEAF, `mark live ${n && kept.has(n.site) ? 'bloom' : ''} ${l.loading ? 'loading' : ''}`);
    return h('li.' + ['row', 'live', here && 'here', n && !l.awake && 'asleep'].filter(Boolean).join('.'), {},
      h('button.go', { title: n ? `${title}\n${n.url}` : title, 'aria-current': here ? 'page' : null, onclick: () => act('show', l.id),
        onauxclick: (e: MouseEvent) => { if (e.button === 1) act('close', l.id); } }, mark, title),
      h('button.x', { title: 'Close (Ctrl+W)', 'aria-label': `Close ${title}`, onclick: () => act('close', l.id) }, '×'));
  })));
}

// Trails, for when you ask for one ------------------------------------------------------------------------------------------------------------
function vine(trail: TrailInfo): HTMLElement {
  const cur = state.current, rows = layVine(trail, unfolded.has(trail.id)), kept = new Set(state.kept);
  const svg = s('svg', { class: 'stems', width: LEFT + 6 * LANE, height: rows.length * ROW, 'aria-hidden': 'true' });
  // The way from the root to where you are is drawn over the rest.
  const here = rows.findIndex(r => r.leaf === cur?.leaf), path = new Set<number>();
  for (let i: number | null = here; i !== null && i >= 0; i = rows[i].parentRow) path.add(i);
  for (const on of [false, true]) rows.forEach((r, i) => { const d = stem(rows, i); if (d && path.has(i) === on) svg.append(s('path', { d, class: on ? 'stem on' : 'stem' })); });
  const list = h('ul');
  rows.forEach((r, i) => {
    const pad = `${LEFT + r.lane * LANE + 13}`;
    if (r.hidden) { list.append(h('li.fold', {}, h('button', { 'data-pad': pad, onclick: () => { unfolded.add(trail.id); render(); } }, `${r.hidden.length} pages between`))); return; }
    const n = r.node, live = r.leaf !== undefined, leaf = trail.leaves.find(l => l.id === r.leaf), title = n ? n.title || n.url.replace(/^https?:\/\//, '') : 'New tab';
    const cls = ['row', live ? 'live' : 'past', r.leaf === cur?.leaf && 'here', leaf && !leaf.awake && n && 'asleep', leaf?.loading && 'loading'].filter(Boolean).join('.');
    const bloom = n && kept.has(n.site);
    const g = s('g', { class: `mark ${live ? 'live' : 'past'} ${bloom ? 'bloom' : ''} ${leaf?.loading ? 'loading' : ''}`, transform: `translate(${LEFT + r.lane * LANE} ${i * ROW + ROW / 2}) ${live ? `rotate(${i % 2 ? 14 : -14})` : 'scale(.52)'}` }, s('path', { d: bloom ? BLOOM : LEAF }));
    svg.append(g);
    list.append(h('li.' + cls, {},
      h('button.go', { 'data-pad': pad, title: n ? `${title}\n${n.url}` : title, 'aria-current': r.leaf === cur?.leaf ? 'page' : null,
        onclick: () => live ? act('show', r.leaf) : act('revive', n!.id), onauxclick: (e: MouseEvent) => { if (e.button === 1 && live) act('close', r.leaf); } }, title),
      live && h('button.x', { title: 'Close (Ctrl+W)', 'aria-label': `Close ${title}`, onclick: () => act('close', r.leaf) }, '×')));
  });
  for (const b of list.querySelectorAll<HTMLElement>('[data-pad]')) b.style.paddingLeft = b.dataset.pad + 'px';
  const box = h('section.trail' + (cur?.trail === trail.id ? '.open' : ''), {}, h('div.name', {}, h('h2', {}, trail.title || 'Trail'),
    unfolded.has(trail.id) && h('button.x', { title: 'Fold the pages between', onclick: () => { unfolded.delete(trail.id); render(); } }, '–'),
    h('button.x', { title: 'Stop the trail: its open pages become ordinary tabs', 'aria-label': `Stop trail ${trail.title}`, onclick: () => act('untrack', trail.id) }, '■'),
    h('button.x', { title: 'Close the trail and its tabs. You can find it again by searching', 'aria-label': `Close trail ${trail.title}`, onclick: () => act('closeTrail', trail.id) }, '×')), h('div.vine', {}, list));
  box.querySelector('.vine')!.prepend(svg);
  return box;
}

// The bar --------------------------------------------------------------------------------------------------------------
const toggle = (name: string) => act('overlay', state.overlay === name ? null : name);
function bar(c: Current | null) {
  const btn = (label: string, title: string, on: boolean, fn: () => void) => h('button.nav', { title, 'aria-label': title, disabled: !on, onclick: fn }, label);
  const out: (Node | false | null | undefined)[] = [
    btn('←', 'Back (Alt+Left)', !!c?.canBack, () => act('back')), btn('→', 'Forward (Alt+Right)', !!c?.canForward, () => act('forward')),
    btn(c?.loading ? '×' : '↻', c?.loading ? 'Stop' : 'Reload (Ctrl+R)', !!c?.url, () => act(c?.loading ? 'stop' : 'reload')),
  ];
  const url = c?.copyOf?.url ?? c?.url ?? '';
  if (url) {
    const u = new URL(url), at = u.host.lastIndexOf(c!.site), rest = u.pathname + u.search;
    out.push(h('button.address', { title: 'Go somewhere or search (Ctrl+L)', onclick: () => toggle('palette') },
      u.protocol === 'http:' && !/localhost(:\d+)?$/.test(u.host) && h('em', {}, 'Not encrypted'),
      at > 0 && h('span', {}, u.host.slice(0, at)), h('b', {}, at >= 0 ? c!.site : u.host), h('span', {}, (at >= 0 ? u.host.slice(at + c!.site.length) : '') + (rest === '/' ? '' : rest))));
  } else out.push(h('button.address.empty', { onclick: () => toggle('palette') }, 'Go somewhere, or search what you have read'));
  if (c?.copyOf) out.push(h('span.chip.still', {}, `Your copy, ${new Date(c.copyOf.at).toLocaleDateString(undefined, { dateStyle: 'medium' })}`), h('button.chip', { onclick: () => act('open', c.copyOf!.url) }, 'See it live'));
  else if (c?.url) {
    if (c.zoom !== 100) out.push(h('span.chip.still', { title: 'Ctrl+0 resets it' }, `${c.zoom}%`));
    for (const l of c.logins.slice(0, 2)) out.push(h('button.chip.key', { title: 'Fill in this login', onclick: () => act('fill', l.id) }, `Sign in as ${l.username || 'saved login'}`));
    if (c.changes) out.push(h('button.chip.news', { 'aria-expanded': state.overlay === 'changes', onclick: () => toggle('changes') }, `Changed since ${ago(c.changes.since)}`));
    const others = c.ledger.filter(r => r.site !== c.site), stopped = c.ledger.reduce((n, r) => n + r.blocked, 0);
    out.push(h('button.chip' + (stopped ? '.stopped' : ''), { title: 'Who this page talks to', 'aria-expanded': state.overlay === 'ledger', onclick: () => toggle('ledger') },
      others.length ? plural(others.length, 'other site') : 'No other sites', stopped > 0 && h('b', {}, `${stopped} stopped`)));
    out.push(h('button.chip.jar.' + c.jar, { title: c.jar === 'kept' ? 'This site may remember you' : 'This site forgets you when you close its last tab', 'aria-expanded': state.overlay === 'jar', onclick: () => toggle('jar') },
      icon(c.jar === 'kept' ? BLOOM : LEAF) as unknown as Node, c.jar === 'kept' ? 'Kept' : 'Throwaway'));
  }
  $('bar').replaceChildren(...out.filter((n): n is Node => !!n));
}

// Notices: things that push the page down instead of covering it ------------------------------------------------------
let finding = false;
function notice(c: Current | null) {
  const box = $('notice');
  if (c?.offer) {
    const { username, update } = c.offer;
    box.replaceChildren(icon(BLOOM, 'big'), h('p', {}, h('b', {}, update ? `Update the password for ${username || c.host}?` : c.jar === 'kept' ? `Save the login${username ? ` ${username}` : ''}?` : `Keep ${c.site}?`), ' ',
      state.vaultLocked ?? (update || c.jar === 'kept' ? `For ${c.host}.` : `Saves ${username ? username + '’s' : 'your'} password and lets the site remember you.`)),
      h('button.main', { disabled: !!state.vaultLocked, onclick: () => act('offer', true) }, update ? 'Update' : c.jar === 'kept' ? 'Save' : 'Keep it'), h('button', { onclick: () => act('offer', false) }, 'Not this time'));
    box.hidden = false;
  } else if (finding) {
    if (!box.querySelector('#find')) {
      const field = h('input', { id: 'find', placeholder: 'Find on this page', 'aria-label': 'Find on this page', oninput: () => act('find', field.value, true),
        onkeydown: (e: KeyboardEvent) => { if (e.key === 'Enter') act('find', field.value, !e.shiftKey); } }) as HTMLInputElement;
      box.replaceChildren(field, h('span', { id: 'hits', role: 'status' }), h('button', { onclick: () => { act('find', null); } }, 'Done'));
      box.hidden = false; field.focus();
    }
  } else { box.hidden = true; box.replaceChildren(); }
}

// Panels --------------------------------------------------------------------------------------------------------------
const check = (label: string, on: boolean, hint: string, fn: (on: boolean) => void) => {
  const input = h('input', { type: 'checkbox', checked: on, onchange: () => fn(input.checked) }) as HTMLInputElement;
  return h('label.check', {}, input, h('span', {}, h('b', {}, label), h('small', {}, hint)));
};
const panels: Record<string, (c: Current) => HTMLElement> = {
  jar: c => h('div.panel', {}, h('h1', {}, c.site),
    c.jar === 'kept' ? h('p', {}, 'Kept. It may remember you: its cookies and storage stay after you close its tabs and after you quit.')
      : h('p', {}, 'Throwaway. Everything it stores is wiped when you close the last tab that has been here.'),
    c.guest && h('p', {}, `This page is a guest from ${c.guest}, sent here with a file, so it is using ${c.site}’s jar.`),
    h('button.main', { onclick: () => act(c.jar === 'kept' ? 'unkeep' : 'keep') }, c.jar === 'kept' ? 'Stop keeping it…' : 'Keep this site'),
    check('Remember the pages I read here', c.remember, c.jar === 'kept' ? 'Off by default on kept sites: they show private things.' : 'Text and a copy, on this computer only.', on => act('remember', on)),
    c.remembered !== null && h('button', { onclick: () => act('copy', c.remembered, true) }, 'Open my last copy of this page'),
    c.mods > 0 && h('button', { onclick: () => act('editMods') }, `Edit what I removed here (${c.mods})`),
    h('button.danger', { onclick: () => act('forget') }, 'Forget this site completely…')),
  ledger: c => h('div.panel.wide', {}, h('h1', {}, 'Who this page talks to'),
    c.ledger.length ? h('table', {}, h('thead', {}, h('tr', {}, ...['Site', 'Asked', 'Stopped', 'Got', 'Sent'].map(t => h('th', {}, t)))),
      h('tbody', {}, ...c.ledger.slice(0, 60).map(r => h('tr' + (r.blocked === r.requests ? '.gone' : ''), {}, h('td', {}, r.site === c.site ? `${r.site} (itself)` : r.site), ...[String(r.requests), r.blocked ? String(r.blocked) : '', r.received ? bytes(r.received) : '', r.sent ? bytes(r.sent) : ''].map(t => h('td', {}, t)))))) : h('p', {}, 'Nobody yet.'),
    h('p.fine', {}, 'Got counts only what servers declared; Sent counts what was posted.'),
    check('Stop ads and trackers here', c.shield, 'Turn off if the page is broken.', on => { act('overlay', null); act('shield', on); })),
  changes: c => h('div.panel.wide', {}, h('h1', {}, `Since you read this ${ago(c.changes?.since ?? 0)}`),
    ...([['New', c.changes?.added], ['Gone', c.changes?.removed]] as const).flatMap(([name, list]) => list?.length ? [h('h2', {}, `${name} (${list.length})`), h('div.passages.' + name.toLowerCase(), {}, ...list.map(t => h('p', {}, t)))] : [])),
};
let logins: LoginInfo[] = [], told = '';
function vault(): HTMLElement {
  const by = Map.groupBy(logins, l => l.origin);
  const bring = async () => {
    try { const r = await act('importLogins'); if (r) { told = `${plural(r.count, 'login')} brought in. The file still holds them in plain text: delete ${r.file}`; } } catch (e) { told = (e as Error).message.replace(/^Error invoking.*?Error: /, ''); }
    logins = await act('logins'); over(true);
  };
  return h('div.panel.vault', {}, h('h1', {}, 'Passwords'), h('p', {}, state.vaultLocked ?? 'Encrypted on this computer with a key from your system keyring. A site with a saved password is a kept site.'),
    told && h('p.told', { role: 'status' }, told),
    h('button', { disabled: !!state.vaultLocked, onclick: bring }, 'Bring in passwords from Chrome or Brave (CSV)…'),
    h('div.logins', {}, ...[...by].flatMap(([origin, list]) => [h('h2', {}, origin.replace(/^https:\/\//, '')), ...list.map(l => {
      const word = h('code', {}, '••••••••');
      const show = h('button', { onclick: async () => { const hidden = show.textContent === 'Show'; word.textContent = hidden ? await act('reveal', l.id) : '••••••••'; show.textContent = hidden ? 'Hide' : 'Show'; } }, 'Show');
      const drop = h('button.danger', { onclick: async () => { if (drop.textContent !== 'Really delete') { drop.textContent = 'Really delete'; return; } await act('removeLogin', l.id); logins = await act('logins'); over(true); } }, 'Delete');
      return h('div.login', {}, h('span', {}, l.username || '(no username)'), word, show, h('button', { onclick: () => act('copyPassword', l.id) }, 'Copy'), drop);
    })]), !logins.length && h('p', {}, 'None yet. Sign in somewhere and Kudzu will offer to keep the site.')));
}

const KIND = { go: 'Address', search: 'Web', leaf: 'Open now', site: 'Your sites', page: 'Pages you have read', trail: 'Old trails', past: 'Been there' };
function palette(): HTMLElement {
  let found: Found[] = [], at = 0, asked = 0;
  const list = h('div.found', { role: 'listbox' });
  const pick = (f: Found | undefined, elsewhere = false) => {
    if (!f) return;
    if (f.kind === 'leaf') { act('overlay', null); act('show', f.id); } else if (f.kind === 'page') act('copy', f.id, elsewhere); else if (f.kind === 'trail') act('trail', f.id); else act('open', f.url, elsewhere);
  };
  const paint = () => {
    let kind = '';
    list.replaceChildren(...found.flatMap((f, i) => {
      const bits = f.detail.split(/[\x02\x03]/), row = h('button.hit' + (i === at ? '.at' : ''), { role: 'option', 'aria-selected': String(i === at), tabindex: -1, onclick: (e: MouseEvent) => pick(f, e.ctrlKey) },
        h('b', {}, f.title), h('span', {}, ...bits.map((b, k) => k % 2 ? h('mark', {}, b) : b)), f.at ? h('time', {}, ago(f.at)) : null);
      const head = f.kind !== kind && h('h2', {}, KIND[f.kind]);
      kind = f.kind;
      return [head, row].filter((n): n is HTMLElement => !!n);
    }));
    list.querySelector('.at')?.scrollIntoView({ block: 'nearest' });
  };
  const ask = async () => { const n = ++asked, r: Found[] = await act('ask', field.value === start ? '' : field.value); if (n === asked) { found = r; at = 0; paint(); } };
  const start = seed ? '' : state.current?.copyOf?.url ?? state.current?.url ?? '';
  const field = h('input', { type: 'text', 'aria-label': 'Go somewhere, or search', placeholder: 'An address, a search, or words from a page you once read', spellcheck: 'false', autocomplete: 'off', oninput: ask, onkeydown: (e: KeyboardEvent) => {
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
    if (step && found.length) { e.preventDefault(); at = (at + step + found.length) % found.length; paint(); }
    if (e.key === 'Enter') {
      // The list may still be a keystroke behind; what was typed decides unless a row was chosen by hand.
      const text = field.value.trim(), url = asUrl(text);
      if (at > 0 || (found[0]?.kind === 'site' && text && found[0].title.startsWith(text.toLowerCase()))) pick(found[at], e.ctrlKey); else if (text) act('open', url ?? searchUrl(text), e.ctrlKey); else pick(found[0]);
    }
  } }) as HTMLInputElement;
  field.value = seed || start; seed = '';
  void ask();
  queueMicrotask(() => { field.focus(); if (start) field.select(); });
  return h('div.palette', { role: 'dialog', 'aria-label': 'Go somewhere' }, field, list, h('p.fine', {}, 'Enter opens it here, Ctrl+Enter in a new tab'));
}
let shown: string | null = null;
function over(again = false) {
  const box = $('over'), name = state.overlay, c = state.current;
  box.hidden = !name;
  if (!name) { shown = null; box.replaceChildren(); return; }
  if (shown === name && !again && (name === 'palette' || name === 'vault')) return; // these have fields and focus of their own
  const first = shown !== name;
  shown = name;
  const inner = name === 'palette' ? palette() : name === 'vault' ? vault() : c?.url && panels[name] ? panels[name](c) : null;
  if (!inner) { act('overlay', null); return; }
  const focused = document.activeElement?.closest('#over') ? [...box.querySelectorAll('button,input')].indexOf(document.activeElement!) : -1;
  box.className = 'over-' + name;
  const scroll = box.firstElementChild?.scrollTop ?? 0;
  box.replaceChildren(inner);
  if (!first) { inner.scrollTop = scroll; (box.querySelectorAll<HTMLElement>('button,input')[focused])?.focus(); }
  if (first && name === 'vault') void act('logins').then(l => { logins = l; over(true); });
}

// The ground: what is there when no page is ---------------------------------------------------------------------------
const garden = new Garden(), plots = h('div.plots');
let groundIs = '';
async function ground(c: Current | null) {
  const box = $('ground'), want = c?.error ? 'error' + c.error + c.url : c?.url || c?.loading ? 'page' : 'garden';
  if (want === groundIs) return;
  groundIs = want;
  garden.stop();
  if (want === 'page') return box.replaceChildren();
  if (want !== 'garden') return box.replaceChildren(h('div.lost', {}, h('h1', {}, `${c!.host || 'The page'} did not load`), h('p', {}, why(c!.error!)), h('p.fine', {}, c!.error!), h('button.main', { onclick: () => act('reload') }, 'Try again')));
  const sites: SiteInfo[] = await act('sites');
  if (groundIs !== 'garden') return;
  const none = !sites.length;
  box.replaceChildren(garden.canvas, plots, h('div.welcome', {}, h('button.where', { onclick: () => act('overlay', 'palette') }, 'Where to?'),
    none && h('p', {}, 'Nothing built here yet. Every site you visit puts something up by this road, and the kudzu takes back the ones you leave.')));
  garden.show(sites, true);
  signs();
}
function signs() {
  plots.replaceChildren(...garden.plots.map(p => {
    const b = h('button.plot', { 'aria-label': `${p.site.site}, last visited ${ago(p.site.last)}`, onclick: () => act('open', `https://${p.site.site}/`) },
      h('span.sign', {}, h('b', {}, p.site.site), h('span', {}, `${plural(p.site.visits, 'visit')}, last ${ago(p.site.last)}${p.site.kept ? '. Kept' : ''}`)));
    Object.assign(b.style, { left: p.x + 'px', top: p.y + 'px', width: p.w + 'px', height: p.h + 'px' });
    if (p.x < 90) b.classList.add('left'); else if (p.x + p.w > $('ground').clientWidth - 90) b.classList.add('right');
    return b;
  }));
}
const redraw = async (fresh: boolean) => { if (groundIs === 'garden' && garden.canvas.isConnected) { garden.show(fresh ? await act('sites') : (garden.plots.map(p => p.site)), false); signs(); } };
addEventListener('resize', () => void redraw(true));
setInterval(() => void redraw(true), 5 * 60_000);
function why(error: string) {
  if (/NAME_NOT_RESOLVED/.test(error)) return 'There is no site at that address. Check the spelling.';
  if (/INTERNET_DISCONNECTED|NETWORK_CHANGED/.test(error)) return 'This computer is offline.';
  if (/CONNECTION_REFUSED|TIMED_OUT|CONNECTION_RESET|CONNECTION_CLOSED/.test(error)) return 'The site is there but did not answer.';
  if (/CERT|SSL/.test(error)) return 'The site could not prove who it is, so Kudzu did not connect. Someone may be in between, or its certificate is broken.';
  return 'Something went wrong on the way.';
}

function render() {
  const c = state.current;
  const vines = $('vines'), scroll = vines.scrollTop, was = vines.dataset.here;
  vines.replaceChildren(tabs(state.trails.filter(t => !t.tracked)), ...state.trails.filter(t => t.tracked).map(vine));
  vines.scrollTop = scroll;
  if (was !== String(c?.leaf)) { vines.dataset.here = String(c?.leaf); vines.querySelector('.here')?.scrollIntoView({ block: 'nearest' }); }
  $('foot').replaceChildren(h('button', { onclick: () => toggle('vault') }, 'Passwords'),
    c?.url && !c.tracked ? h('button', { title: 'Researching? Keeps every page you go through from this tab, and where you branched off', onclick: () => act('track') }, 'Start a trail') : '');
  if (c?.offer) finding = false;
  bar(c); notice(c); over(); void ground(c);
}
kudzu.onState(next => { state = next; render(); });
kudzu.onTell((what, arg) => {
  if (what === 'find') { finding = true; notice(state.current); $<HTMLInputElement>('find')?.select(); }
  if (what === 'found') { const hits = $('hits'); if (hits) hits.textContent = arg.of ? `${arg.at} of ${arg.of}` : 'Not on this page'; }
  if (what === 'findOver') { finding = false; notice(state.current); }
});
$('new').onclick = () => act('plant');
$('over').addEventListener('mousedown', e => { if (e.target === e.currentTarget) act('overlay', null); });
addEventListener('keydown', e => { // typing on the start page is typing where to go
  if (groundIs !== 'garden' || state.overlay || finding || e.ctrlKey || e.altKey || e.metaKey || e.key.length !== 1 || e.key === ' ' && document.activeElement instanceof HTMLButtonElement) return;
  e.preventDefault(); seed = e.key; act('overlay', 'palette');
});
