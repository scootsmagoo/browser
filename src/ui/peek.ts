import type { Current } from '../shared/types.ts';
import { act, button, h, store } from './dom.ts';

/** The frame around a page that is only looked at. The page itself lies over it (Win.layout). */
export function peek(_c: Current): HTMLElement | null {
  const p = store.state.peek;
  return p && h('div.peek' + (p.loading ? '.loading' : ''), { role: 'dialog', 'aria-label': `Peek at ${p.title}` }, h('header', {}, h('b', {}, p.host), h('span.where', {}, p.title === p.host ? '' : p.title),
    h('button.main', { onclick: () => act('tabs:keepPeek') }, 'Open as a tab'), button('close', 'Close (Esc)', () => act('overlay', null))), p.error && h('p', {}, `The page did not load. ${p.error}`));
}
