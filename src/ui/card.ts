import type { TabCard } from '../shared/types.ts';
import { $, act, bare, bytes, h, plural, store } from './dom.ts';

const REST = 450, NEXT = 90; // before the first card, and from one to the next while one is up
let at: number | null = null, up = false, timer = 0, asked = 0;
const box = h('div', { id: 'card', role: 'tooltip', hidden: true });

export function cardOff() {
  clearTimeout(timer); at = null; asked++;
  if (!up) return;
  up = false; box.hidden = true;
  void act('tabs:lift', false);
}
/** The list was drawn anew: the tab it tells of may have gone from under the pointer. */
export function cardStill() { if (up && !document.querySelector(`[data-tab="${at}"]:hover`)) cardOff(); }
async function show(id: number, row: Element) {
  const t = store.state.tabs.find(t => t.id === id), { win } = store.state;
  if (!t || !row.isConnected || store.state.overlay || !document.hasFocus() && !up) return;
  const n = ++asked, on = store.state.current?.id === id || store.state.split?.left === id || store.state.split?.right === id;
  const facts = h('p.fine'), picture = h('div.shot', { hidden: on || !t.awake || !!t.inner });
  const say = (c?: TabCard) => { facts.textContent = [t.inner ? '' : !t.awake ? 'Asleep. It opens as you left it' : c?.memory ? bytes(c.memory) + (c.shared ? `, shared with ${plural(c.shared, 'other tab')}` : '') : '', t.muted ? 'Muted' : t.audible ? 'Playing' : ''].filter(Boolean).join('. '); facts.hidden = !facts.textContent; };
  say();
  box.replaceChildren(picture, h('b', {}, t.title), t.url && h('span.where', {}, bare(t.url.length > 300 ? t.url.slice(0, 300) : t.url).split(/[?#]/)[0]), facts);
  up = true; box.hidden = false;
  const r = row.getBoundingClientRect(), side = $('side').getBoundingClientRect();
  const place = () => { box.style.left = `${side.right + 6}px`; box.style.top = `${Math.max(8, Math.min(r.top, innerHeight - box.offsetHeight - 8))}px`; };
  place();
  if (!win.popup) void act('tabs:lift', true);
  const c: TabCard | null = await act('tabs:card', id);
  if (n !== asked || !c) return;
  say(c);
  if (c.picture) { picture.hidden = false; picture.replaceChildren(h('img', { src: c.picture, alt: '' })); } else picture.hidden = true;
  place();
}
/** Resting on a tab tells more of it. The card lies over the page, and is gone as soon as the pointer goes there. */
export function wireCard(list: HTMLElement) {
  document.body.append(box);
  list.addEventListener('pointermove', e => {
    if (e.pointerType === 'touch' || e.buttons) return;
    const row = (e.target as Element).closest<HTMLElement>('[data-tab]'), id = row ? Number(row.dataset.tab) : null;
    if (id === at) return;
    clearTimeout(timer); at = id;
    if (row && id !== null) timer = window.setTimeout(() => void show(id, row), up ? NEXT : REST); else if (up) timer = window.setTimeout(cardOff, NEXT);
  });
  list.addEventListener('pointerleave', cardOff);
  for (const e of ['pointerdown', 'wheel', 'keydown', 'blur']) addEventListener(e, () => { const id = at; cardOff(); at = id; }, { capture: true, passive: true });
}
