import type { GroupInfo, TabInfo, TrailInfo } from '../shared/types.ts';
import { $, BLOOM, LEAF, act, button, h, icon, line, mark, s, stale, store } from './dom.ts';
import { LANE, LEFT, ROW, layVine, stem } from './vine.ts';

const unfolded = new Set<number>();
let dragged: number | null = null;

/** Where a dragged tab would land: before a tab, or at the end of a stretch. */
function landing(spot: { before: number | null; group: number | null; pinned: boolean }) {
  return {
    ondragover: (e: DragEvent) => { if (dragged === null) return; e.preventDefault(); e.stopPropagation(); for (const x of document.querySelectorAll('.land')) x.classList.remove('land'); (e.currentTarget as Element).classList.add('land'); },
    ondrop: (e: DragEvent) => { if (dragged === null) return; e.preventDefault(); e.stopPropagation(); void act('move', dragged, spot.before, spot.group, spot.pinned); },
  };
}
function row(t: TabInfo): HTMLElement {
  const here = t.id === store.state.current?.id;
  const cls = ['row', here && 'here', !t.awake && 'asleep', t.loading && 'loading', t.pinned && 'pin'].filter(Boolean).join('.');
  return h('li.' + cls, { draggable: 'true', 'data-tab': t.id, ...landing({ before: t.id, group: t.group, pinned: t.pinned }),
    ondragstart: (e: DragEvent) => { dragged = t.id; e.dataTransfer!.effectAllowed = 'move'; e.dataTransfer!.setData('text/plain', t.url); }, ondragend: () => { dragged = null; stale('side', null); sidebar(); },
    oncontextmenu: (e: Event) => { e.preventDefault(); void act('tabMenu', t.id); } },
    h('button.go', { title: t.url ? `${t.title}\n${t.url}` : t.title, 'aria-label': t.title, 'aria-current': here ? 'page' : null, onclick: () => act('show', t.id), onauxclick: (e: MouseEvent) => { if (e.button === 1) void act('close', t.id); } },
      h('span.icon', {}, icon(t.icon)), !t.pinned && h('span.title', {}, t.title)),
    (t.audible || t.muted) && !t.pinned && button(t.muted ? 'mute' : 'loud', t.muted ? 'Unmute' : 'Mute', () => act('mute', t.id), { cls: 'sound' }),
    !t.pinned && button('close', 'Close (Ctrl+W)', () => act('close', t.id), { cls: 'x', 'aria-label': `Close ${t.title}` }));
}
function group(g: GroupInfo, tabs: TabInfo[]): HTMLElement {
  const holds = tabs.some(t => t.id === store.state.current?.id);
  return h(`li.group.c-${g.colour}`, {},
    h('button.head', { 'aria-expanded': String(!g.folded), onclick: () => act('fold', g.id), oncontextmenu: (e: Event) => { e.preventDefault(); void act('groupMenu', g.id); }, ...landing({ before: tabs[0]?.id ?? null, group: g.id, pinned: false }) },
      line('fold'), h('b', {}, g.name || 'Group'), h('span', {}, String(tabs.length))),
    h('ul', {}, ...tabs.filter(t => !g.folded || (holds && t.id === store.state.current?.id)).map(row)));
}

function vine(trail: TrailInfo): HTMLElement {
  const cur = store.state.current, rows = layVine(trail, unfolded.has(trail.id)), kept = new Set(store.state.tabs.filter(t => t.kept).map(t => t.id));
  const svg = s('svg', { class: 'stems', width: LEFT + 6 * LANE, height: rows.length * ROW, 'aria-hidden': 'true' });
  // The way from the root to where you are is drawn over the rest.
  const here = rows.findIndex(r => r.leaf !== undefined && r.leaf === cur?.id), path = new Set<number>();
  for (let i: number | null = here; i !== null && i >= 0; i = rows[i].parentRow) path.add(i);
  for (const on of [false, true]) rows.forEach((r, i) => { const d = stem(rows, i); if (d && path.has(i) === on) svg.append(s('path', { d, class: on ? 'stem on' : 'stem' })); });
  const list = h('ul');
  rows.forEach((r, i) => {
    const pad = { paddingLeft: `${LEFT + r.lane * LANE + 13}px` };
    if (r.hidden) { list.append(h('li.fold', {}, h('button', { style: pad, onclick: () => { unfolded.add(trail.id); sidebar(true); } }, `${r.hidden.length} pages between`))); return; }
    const n = r.node, live = r.leaf !== undefined, leaf = trail.leaves.find(l => l.id === r.leaf), title = n ? n.title || n.url.replace(/^https?:\/\//, '') : 'New tab', on = live && r.leaf === cur?.id;
    svg.append(s('g', { class: `mark ${live ? 'live' : 'past'} ${live && kept.has(r.leaf!) ? 'bloom' : ''} ${leaf?.loading ? 'loading' : ''}`, transform: `translate(${LEFT + r.lane * LANE} ${i * ROW + ROW / 2}) ${live ? `rotate(${i % 2 ? 14 : -14})` : 'scale(.52)'}` },
      s('path', { d: live && kept.has(r.leaf!) ? BLOOM : LEAF })));
    list.append(h('li.' + ['row', live ? 'live' : 'past', on && 'here', leaf && !leaf.awake && n && 'asleep'].filter(Boolean).join('.'), live ? { oncontextmenu: (e: Event) => { e.preventDefault(); void act('tabMenu', r.leaf); } } : {},
      h('button.go', { style: pad, title: n ? `${title}\n${n.url}` : title, 'aria-current': on ? 'page' : null, onclick: () => live ? act('show', r.leaf) : act('revive', n!.id), onauxclick: (e: MouseEvent) => { if (e.button === 1 && live) void act('close', r.leaf); } }, h('span.title', {}, title)),
      live && button('close', 'Close (Ctrl+W)', () => act('close', r.leaf), { cls: 'x', 'aria-label': `Close ${title}` })));
  });
  const box = h('section.trail' + (cur?.trail === trail.id ? '.open' : ''), {}, h('div.name', {}, h('h2', {}, trail.title || 'Trail'),
    unfolded.has(trail.id) && h('button.text', { title: 'Fold the pages between', onclick: () => { unfolded.delete(trail.id); sidebar(true); } }, 'Fold'),
    h('button.text', { title: 'Its open pages become ordinary tabs', 'aria-label': `Stop trail ${trail.title}`, onclick: () => act('untrack', trail.id) }, 'Stop'),
    button('close', 'Close the trail and its tabs. You can find it again by searching', () => act('closeTrail', trail.id), { cls: 'x' })), h('div.vine', {}, list));
  box.querySelector('.vine')!.prepend(svg);
  return box;
}

export function sidebar(force = false) {
  const { state } = store, cur = state.current?.id;
  if (dragged !== null) return; // do not pull the list from under the hand
  if (!stale('side', [state.tabs, state.groups, state.trails, cur]) && !force) return;
  const box = $('tabs'), top = box.scrollTop, plain = state.tabs.filter(t => t.trail === null), loose = plain.filter(t => !t.pinned), pinned = plain.filter(t => t.pinned);
  const items: HTMLElement[] = [], done = new Set<number>();
  for (const t of loose) {
    const g = t.group === null ? undefined : state.groups.find(g => g.id === t.group);
    if (!g) items.push(row(t)); else if (!done.has(g.id)) { done.add(g.id); items.push(group(g, loose.filter(o => o.group === g.id))); }
  }
  box.replaceChildren(
    pinned.length ? h('ul.pins', landing({ before: null, group: null, pinned: true }), ...pinned.map(row)) : '',
    h('ul.list', {}, ...items, h('li.end', landing({ before: null, group: null, pinned: false }))),
    ...state.trails.map(vine));
  box.scrollTop = top;
  if (box.dataset.here !== String(cur)) { box.dataset.here = String(cur); box.querySelector('.here')?.scrollIntoView({ block: 'nearest' }); }
}
export function wireSidebar() {
  $('new').onclick = () => act('new');
  $('find-tab').onclick = () => act('overlay', 'tabs');
  $('hide').onclick = () => act('side');
  $('tabs').addEventListener('dblclick', e => { if (e.target === e.currentTarget || (e.target as Element).matches('.end')) void act('new'); });
  // A link or some text dropped here from a page.
  $('tabs').addEventListener('dragover', e => { if (dragged === null) e.preventDefault(); });
  $('tabs').addEventListener('drop', e => { const t = e.dataTransfer?.getData('text/uri-list') || e.dataTransfer?.getData('text/plain'); if (dragged === null && t) { e.preventDefault(); if (/^https?:/.test(t)) void act('visit', t.split('\n')[0], true); else void act('search', t, true); } });
  const grip = $('grip');
  grip.addEventListener('pointerdown', e => {
    grip.setPointerCapture(e.pointerId);
    const from = store.state.win.side - e.clientX;
    const move = (m: PointerEvent) => void act('side', from + m.clientX);
    grip.addEventListener('pointermove', move);
    grip.addEventListener('pointerup', () => grip.removeEventListener('pointermove', move), { once: true });
  });
  grip.addEventListener('dblclick', () => act('side', 260));
}
