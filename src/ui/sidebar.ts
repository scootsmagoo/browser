import type { GroupInfo, TabInfo, TrailInfo } from '../shared/types.ts';
import { cardOff, cardStill, wireCard } from './card.ts';
import { $, BLOOM, LEAF, OWN, act, button, h, icon, line, mark, s, stale, store } from './dom.ts';
import { player } from './player.ts';
import { feasible, zones } from './split.ts';
import { LANE, LEFT, ROW, layVine, stem } from './vine.ts';

const unfolded = new Set<number>();
/** What is being dragged from here, or that something is on its way from another window. */
let dragged: { id: number; group: number | null } | null = null, foreign = false;
/** Pressed and not yet let go: nothing is redrawn under the pointer, or the click would be lost. */
let held = 0;
/** The group whose name is being typed. */
let naming: number | null = null, toName: number | null = null;
let was: number | undefined; // the tab in front before the press

/** Put these in it, leaving alone what already stands where it should: what moves loses its focus and starts its animations again. */
function fill(box: Element, kids: Element[]) {
  const stays = new Set(kids);
  for (const e of [...box.children]) if (!stays.has(e)) e.remove(); // first, or all that follow would have to move
  kids.forEach((k, i) => { const at = box.children[i]; if (!at) box.append(k); else if (at !== k) box.insertBefore(k, at); });
  while (box.children.length > kids.length) box.lastElementChild!.remove();
}
type Spot = { at: number | null; after?: boolean; group: number | null; pinned: boolean };
/** Where the line is drawn, and so where a drop goes, though it be let go between two rows. */
let aim: Spot | null = null;
const unmark = () => { aim = null; for (const x of document.querySelectorAll('.land')) x.classList.remove('land', 'after'); };
/** Where dragged tabs would land: before or after what the pointer is over, by the half it is in. */
function landing(spot: (after: boolean) => Spot, o: { across?: boolean; whole?: boolean } = {}) {
  const over = (e: DragEvent) => {
    if (!dragged && !foreign || !!dragged?.group && !o.whole) return; // a group lands between things, not inside another
    e.preventDefault(); e.stopPropagation(); e.dataTransfer!.dropEffect = 'move';
    const on = e.currentTarget as Element, b = on.getBoundingClientRect(), after = o.across ? e.clientX > b.x + b.width / 2 : e.clientY > b.y + b.height / 2;
    unmark(); aim = spot(after); on.classList.add('land'); on.classList.toggle('after', after);
  };
  return { ondragenter: over, ondragover: over }; // both: on Wayland nothing comes after the first until the pointer moves again
}
const taken = (id: number, group: number | null) => ({
  draggable: 'true',
  ondragstart: (e: DragEvent) => {
    e.stopPropagation(); cardOff();
    const tabs = store.state.tabs, me = tabs.find(t => t.id === id), all = group !== null ? tabs.filter(t => t.group === group) : me?.chosen ? tabs.filter(t => t.chosen) : tabs.filter(t => t.id === id), urls = all.map(t => t.url).filter(u => /^https?:/.test(u));
    dragged = { id, group }; held = 0;
    e.dataTransfer!.effectAllowed = 'all'; e.dataTransfer!.setData('text/uri-list', urls.join('\r\n')); e.dataTransfer!.setData('text/plain', urls.join('\n'));
    if (all.length > 1) { const n = h('div.stack', {}, `${all.length} tabs`); document.body.append(n); e.dataTransfer!.setDragImage(n, 12, 14); setTimeout(() => n.remove()); }
    void act('tabs:drag', id, group);
    if (feasible(all, was)) setTimeout(() => zones(true)); // Chromium gives up a drag whose start changes what is under it
  },
  ondragend: (e: DragEvent) => {
    const out = e.dataTransfer!.dropEffect === 'none' && (e.clientX < 0 || e.clientY < 0 || e.clientX >= innerWidth || e.clientY >= innerHeight);
    dragged = null; zones(false); void act('tabs:dragEnd', out); sidebar(true);
  },
});
export function foreignDrag(on: boolean) { foreign = on; if (!on) { unmark(); if (!dragged) sidebar(true); } }

// A tab ------------------------------------------------------------------------------------------------------------------
const shown = (id: number) => { const { split } = store.state; return split?.left === id || split?.right === id; };
const click = (id: number) => (e: MouseEvent) => {
  if (e.ctrlKey || e.metaKey || e.shiftKey) void act('tabs:choose', id, e.shiftKey ? e.ctrlKey || e.metaKey ? 'more' : 'range' : 'toggle');
  else void act('show', id);
};
/** As in Chrome a tab comes to the front when it is pressed, not when it is let go. */
const press = (id: number) => (e: PointerEvent) => {
  was = store.state.current?.id;
  if (e.button !== 0 || e.pointerType === 'touch' || e.ctrlKey || e.metaKey || e.shiftKey || id === was || store.state.tabs.find(t => t.id === id)?.chosen) return void act('tabs:press', was);
  for (const x of $('tabs').querySelectorAll('.row.here')) x.classList.remove('here');
  (e.currentTarget as Element).closest('.row')!.classList.add('here');
  void act('tabs:press', id);
};
const drawn = new Map<string, { key: string; el: HTMLElement }>(); let used = new Set<string>();
/** What was drawn before, while nothing about it has changed. */
function again(name: string, value: unknown, draw: () => HTMLElement) {
  const key = JSON.stringify(value), had = drawn.get(name);
  used.add(name);
  if (had?.key === key) return had.el;
  const el = draw();
  drawn.set(name, { key, el });
  return el;
}
function row(t: TabInfo): HTMLElement {
  const here = t.id === store.state.current?.id, inPair = t.half !== null && together(t);
  return again(`tab ${t.id}`, [{ ...t, url: '' }, here, shown(t.id), inPair], () => {
    const cls = ['row', here && 'here', !here && shown(t.id) && 'shown', t.chosen && 'chosen', !t.awake && 'asleep', t.loading && 'loading', t.pinned && 'pin'].filter(Boolean).join('.');
    return h('li.' + cls, { 'data-tab': t.id, ...(inPair ? {} : landing(after => ({ at: t.id, after, group: t.group, pinned: t.pinned }), { across: t.pinned, whole: t.group === null && !t.pinned })), ...taken(t.id, null),
      oncontextmenu: (e: Event) => { e.preventDefault(); cardOff(); void act('tabMenu', t.id); } },
      h('button.go', { 'aria-label': t.title, 'aria-current': here ? 'page' : null, 'aria-pressed': t.chosen ? 'true' : null, onpointerdown: press(t.id), onclick: click(t.id), onmousedown: (e: MouseEvent) => { if (e.button === 1) e.preventDefault(); }, onauxclick: (e: MouseEvent) => { if (e.button === 1) void act('close', t.id); } },
        h('span.icon', {}, icon(t.icon, t.inner && OWN[t.inner] ? line(OWN[t.inner]!) : undefined)), !t.pinned && h('span.title', {}, t.title)),
      (t.audible || t.muted) && !t.pinned && button(t.muted ? 'mute' : 'loud', t.muted ? 'Unmute' : 'Mute', () => act('mute', t.id), { cls: 'sound' }),
      !t.pinned && button('close', 'Close (Ctrl+W)', () => act('close', t.id), { cls: 'x', 'aria-label': `Close ${t.title}` }));
  });
}
const together = (t: TabInfo) => { const o = store.state.tabs.find(o => o.id === t.half); return !!o && t.trail === null && o.trail === null && o.pinned === t.pinned && o.group === t.group; };
/** Tabs as they stand in the list, two side by side as one entry with two halves. */
function rows(tabs: TabInfo[]): HTMLElement[] {
  return tabs.flatMap((t, i) => {
    if (t.half === null || !together(t)) return [row(t)];
    if (tabs[i + 1]?.id !== t.half) return tabs[i - 1]?.id === t.half ? [] : [row(t)]; // the second is drawn with the first
    const both = [row(t), row(tabs[i + 1])];
    const li = again(`pair ${t.id}`, [t.half, t.group, t.pinned, shown(t.id)], () => h('li.duo' + (shown(t.id) ? '.both' : ''), landing(after => ({ at: t.id, after, group: t.group, pinned: t.pinned }), { across: t.pinned, whole: t.group === null && !t.pinned }), h('ul', { 'aria-label': 'Side by side' })));
    fill(li.firstElementChild!, both);
    return [li];
  });
}
function group(g: GroupInfo, tabs: TabInfo[]): HTMLElement {
  const first = tabs[0].id, last = tabs.at(-1)!.id;
  const li = again(`group ${g.id}`, [g.colour], () => h(`li.group.c-${g.colour}`, {}, h('div'), h('ul')));
  Object.assign(li, landing( /* as properties: it stays while its tabs change */ after => ({ at: after ? last : first, after, group: null, pinned: false }), { whole: true }));
  const head = again(`head ${g.id}`, [g, tabs.length, first], () => h('button.head', { 'aria-expanded': String(!g.folded), onclick: (e: MouseEvent) => { void act('fold', g.id); if (e.detail === 2) renameGroup(g.id); }, oncontextmenu: (e: Event) => { e.preventDefault(); void act('groupMenu', g.id); },
    ...taken(first, g.id), ...landing(after => ({ at: first, group: after ? g.id : null, pinned: false })) }, line('fold'), h('b', {}, g.name || 'Group'), h('span', {}, String(tabs.length))));
  if (li.firstElementChild !== head) li.firstElementChild!.replaceWith(head);
  fill(li.lastElementChild!, rows(tabs.filter(t => !g.folded || t.id === store.state.current?.id || shown(t.id))));
  return li;
}
/** Type its name where it stands. */
export function renameGroup(id: number) {
  const g = store.state.groups.find(g => g.id === id), name = drawn.get(`head ${id}`)?.el.querySelector('b');
  if (!g || !name?.isConnected) { toName = id; return; }
  toName = null; naming = id; cardOff();
  const field = h('input', { type: 'text', 'aria-label': 'Name of the group', placeholder: 'Name', value: g.name, maxlength: 60, onclick: (e: Event) => e.stopPropagation(), onpointerdown: (e: Event) => e.stopPropagation() }) as HTMLInputElement, box = h(`div.head.naming`, {}, line('fold'), field);
  const done = (keep: boolean) => { if (naming !== id) return; naming = null; if (keep && field.value.trim() !== g.name) void act('tabs:rename', id, field.value); drawn.delete(`head ${id}`); sidebar(true); };
  field.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(e.key === 'Enter'); } });
  field.addEventListener('blur', () => done(true));
  name.closest('.head')!.replaceWith(box);
  field.focus(); field.select();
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
    const n = r.node, live = r.leaf !== undefined, leaf = trail.leaves.find(l => l.id === r.leaf), title = n ? n.title || n.url.replace(/^https?:\/\//, '') : 'New tab', on = live && r.leaf === cur?.id, beside = live && !on && shown(r.leaf!);
    svg.append(s('g', { class: `mark ${live ? 'live' : 'past'} ${live && kept.has(r.leaf!) ? 'bloom' : ''} ${leaf?.loading ? 'loading' : ''}`, transform: `translate(${LEFT + r.lane * LANE} ${i * ROW + ROW / 2}) ${live ? `rotate(${i % 2 ? 14 : -14})` : 'scale(.52)'}` },
      s('path', { d: live && kept.has(r.leaf!) ? BLOOM : LEAF })));
    list.append(h('li.' + ['row', live ? 'live' : 'past', on && 'here', beside && 'shown', leaf && !leaf.awake && n && 'asleep'].filter(Boolean).join('.'), live ? { oncontextmenu: (e: Event) => { e.preventDefault(); void act('tabMenu', r.leaf); } } : {},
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

const pins = h('ul.pins', landing(() => ({ at: null, group: null, pinned: true }), { across: true })), end = h('li.end', landing(() => ({ at: null, group: null, pinned: false }), { whole: true })), list = h('ul.list');
let trails: HTMLElement[] = [];
export function sidebar(force = false) {
  const { state } = store, cur = state.current?.id;
  slid();
  player(state.media);
  if (dragged || held || naming !== null) return; // do not pull the list from under the hand
  if (!stale('side', [state.tabs, state.groups, state.trails, cur, state.split]) && !force) return;
  const box = $('tabs'), plain = state.tabs.filter(t => t.trail === null), loose = plain.filter(t => !t.pinned), pinned = plain.filter(t => t.pinned);
  used = new Set();
  const items: HTMLElement[] = [], done = new Set<number>(), run: TabInfo[] = [], flush = () => { items.push(...rows(run.splice(0))); };
  for (const t of loose) {
    const g = t.group === null ? undefined : state.groups.find(g => g.id === t.group);
    if (!g) run.push(t); else if (!done.has(g.id)) { flush(); done.add(g.id); items.push(group(g, loose.filter(o => o.group === g.id))); }
  }
  flush();
  fill(pins, rows(pinned)); fill(list, [...items, end]);
  if (force || stale('trails', [state.trails, state.tabs.filter(t => t.trail !== null), cur, state.split])) trails = state.trails.map(vine);
  fill(box, [...(pinned.length ? [pins] : []), list, ...trails]);
  for (const name of drawn.keys()) if (!used.has(name)) drawn.delete(name);
  if (box.dataset.here !== String(cur)) { box.dataset.here = String(cur); box.querySelector('.here')?.scrollIntoView({ block: 'nearest' }); }
  if (toName !== null) renameGroup(toName);
  cardStill();
}

// Hidden, and slid out by the left edge ------------------------------------------------------------------------------------
let inside = false, leaving = 0;
function slid() { document.documentElement.dataset.out = String(store.state.win.out); document.documentElement.dataset.side = store.state.win.side ? 'on' : 'off'; document.documentElement.style.setProperty('--wide', `${store.state.settings.side}px`); }
const leave = (ms: number) => { clearTimeout(leaving); leaving = window.setTimeout(() => { if (store.state.win.out && !inside && !dragged && naming === null) void act('tabs:out', false); }, ms); };
/** A menu was over everything, and the pointer may have gone anywhere. */
export function menuGone() { leave(500); }

export function wireSidebar() {
  const box = $('tabs'), side = $('side');
  $('new').onclick = () => act('new');
  $('new').onauxclick = e => { if (e.button === 1) void act('tabs:newFromSelection'); };
  $('find-tab').onclick = () => act('overlay', 'tabs');
  $('hide').onclick = () => act('side');
  const empty = (e: Event) => e.target === e.currentTarget || (e.target as Element).matches('.end');
  box.addEventListener('dblclick', e => { if (empty(e)) void act('new'); });
  box.addEventListener('mousedown', e => { if (e.button === 1) e.preventDefault(); }); // no scrolling by the middle button: it closes and opens
  box.addEventListener('auxclick', e => { if (e.button === 1 && empty(e)) void act('new'); });
  const free = () => { if (!held) return; clearTimeout(held); held = 0; setTimeout(() => sidebar()); };
  box.addEventListener('pointerdown', e => { if (e.button === 0) { clearTimeout(held); held = window.setTimeout(free, 1500); } }, true);
  addEventListener('pointerup', free); addEventListener('pointercancel', free);
  wireCard(box);
  // A link or some text dropped here from a page.
  for (const over of ['dragenter', 'dragover']) box.addEventListener(over, e => { if (!dragged && !foreign) e.preventDefault(); });
  for (const over of ['dragenter', 'dragover'] as const) side.addEventListener(over, e => { if (dragged || foreign) { e.preventDefault(); e.dataTransfer!.dropEffect = 'move'; } });
  side.addEventListener('dragleave', e => { if (!side.contains(e.relatedTarget as Node | null)) unmark(); });
  side.addEventListener('drop', e => { if (!dragged && !foreign) return; e.preventDefault(); if (aim) void act('tabs:drop', aim.at, !!aim.after, aim.group, aim.pinned); unmark(); });
  box.addEventListener('drop', e => { const t = e.dataTransfer?.getData('text/uri-list') || e.dataTransfer?.getData('text/plain'); if (!dragged && !foreign && t) { e.preventDefault(); if (/^https?:/.test(t)) void act('visit', t.split('\n')[0], true); else void act('search', t, true); } });
  side.addEventListener('pointerenter', () => { inside = true; clearTimeout(leaving); });
  side.addEventListener('pointerleave', () => { inside = false; if (store.state?.win.out) leave(280); });
  $('edge').addEventListener('pointerenter', () => void act('tabs:edge', true)); $('edge').addEventListener('pointerleave', () => void act('tabs:edge', false));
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
