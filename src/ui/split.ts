import type { Current, State, TabInfo } from '../shared/types.ts';
import { INNER } from '../shared/types.ts';
import { $, act, button, h, icon, stale, store } from './dom.ts';

/** Two pages side by side: marks the one in use, and says which of the two is to be drawn on the ground, and which one asks something. */
export function halves(next: State): { drawn: Current | null; asker: Current | null } {
  const { split, current: c } = next, data = document.documentElement.dataset, own = (c: Current | null | undefined) => !!c && (!!c.inner || !!c.error);
  $('halves').hidden = !split;
  if (!split || !c) { delete data.split; return { drawn: c, asker: c }; }
  const other = split.other, drawn = !own(c) && own(other) ? other : c, asks = (c: Current) => !!(c.ask || c.offer), asker = !asks(c) && other && asks(other) ? other : c;
  data.split = drawn!.id === split.left ? 'left' : 'right';
  document.documentElement.style.setProperty('--share', String(split.share));
  const seam = $('seam'); seam.setAttribute('aria-valuenow', String(Math.round(split.share * 100)));
  if (stale('halves', [split.left, split.right, c.id, own(c) && own(other) && [other!.id, other!.inner, other!.title]])) for (const [name, id] of [['left', split.left], ['right', split.right]] as const) {
    const box = document.querySelector(`.half.${name}`)!, on = id === c.id;
    box.classList.toggle('on', on);
    // Both are drawn by the interface, which has one ground: the other waits until it is turned to.
    const waits = !on && own(c) && own(other) ? next.tabs.find(t => t.id === id) : null;
    box.replaceChildren(...(waits ? [h('button.waits', { onclick: () => act('tabs:turn', id) }, icon(waits.icon), waits.inner ? INNER[waits.inner] : waits.title)] : []));
  }
  return { drawn, asker };
}

/** Whether what is being dragged can go beside a page: it is one tab, and there is another page to stand by. */
export const feasible = (tabs: TabInfo[], was: number | undefined) => tabs.length === 1 && !store.state.win.popup && (tabs[0].id !== was || tabs[0].half !== null);
/** While a tab is dragged, the two halves of the page area take it. */
export function zones(on: boolean) { $('zones').hidden = !on; $('zones').className = ''; }

export function wireHalves() {
  const seam = $('seam'), zone = $('zones'), box = $('halves');
  $('ground').addEventListener('pointerdown', () => { const { split, current: c } = store.state; if (split && c && document.documentElement.dataset.split !== (c.id === split.left ? 'left' : 'right')) void act('tabs:turn', split.other?.id); }, true);
  const at = (x: number) => { const b = box.getBoundingClientRect(); return (x - b.x - 4) / (b.width - 18); };
  seam.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    const off = e.clientX - seam.getBoundingClientRect().x;
    seam.setPointerCapture(e.pointerId); seam.classList.add('held');
    const move = (m: PointerEvent) => void act('tabs:share', at(m.clientX - off));
    seam.addEventListener('pointermove', move);
    seam.addEventListener('lostpointercapture', () => { seam.removeEventListener('pointermove', move); seam.classList.remove('held'); }, { once: true });
  });
  seam.addEventListener('dblclick', () => act('tabs:share', 0.5));
  seam.addEventListener('contextmenu', e => { e.preventDefault(); void act('tabs:splitMenu'); });
  seam.addEventListener('keydown', e => { const by = e.key === 'ArrowLeft' ? -0.03 : e.key === 'ArrowRight' ? 0.03 : 0; if (by && store.state.split) { e.preventDefault(); void act('tabs:share', store.state.split.share + by); } });
  const side = (e: DragEvent) => { const b = zone.getBoundingClientRect(); return e.clientX < b.x + b.width / 2 ? 'left' : 'right'; };
  const over = (e: DragEvent) => { e.preventDefault(); e.dataTransfer!.dropEffect = 'move'; zone.className = side(e); };
  zone.addEventListener('dragenter', e => { void act('tabs:over'); over(e); });
  zone.addEventListener('dragover', over);
  zone.addEventListener('dragleave', () => { zone.className = ''; });
  zone.addEventListener('drop', e => { e.preventDefault(); void act('tabs:dropSide', side(e)); });
}
