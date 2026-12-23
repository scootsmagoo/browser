import type { Current, Found } from '../shared/types.ts';
import { act, bare, button, h, line, link, siteIcon, store } from './dom.ts';

/** Small buttons in the address bar that only some pages have. To add one: `CHIPS.push(c => ...)`. */
export const CHIPS: ((c: Current) => Node | null | false)[] = [
  c => c.later !== null && h('button.chip', { title: 'It is on your reading list. Press when you have read it', onclick: () => act('face:setRead', c.later, true) }, line('book'), 'Mark as read'),
];
export const barChips = (c: Current | null) => c && !store.state.win.popup ? CHIPS.map(f => f(c)).filter((n): n is Node => !!n) : [];
export const homeButton = () => button('home', 'Home (Alt+Home)', () => act('face:home'));
/** The lock can be dragged: to the bookmarks, to the tabs, to another program. */
export const barLink = (c: Current) => ({ draggable: 'true', ondragstart: (e: DragEvent) => {
  const d = e.dataTransfer!, a = h('a', { href: c.url }, c.title || bare(c.url));
  d.effectAllowed = 'copyLink'; d.setData('text/uri-list', c.url); d.setData('text/plain', c.url); d.setData('text/html', a.outerHTML);
} });

/** The new tab page without the road: the field, the sites you go to most, and a picture if you gave one. */
export async function plainStart(box: HTMLElement, where: HTMLElement, still: () => boolean) {
  const { settings } = store.state, [ask, picture, top] = await Promise.all([askDefault(), settings.newTab === 'picture' ? act('face:picture') as Promise<string | null> : null, settings.tiles ? act('face:tiles', 8) as Promise<Found[]> : []]);
  if (!still()) return;
  const tiles = h('nav.tiles', { 'aria-label': 'Sites you go to most' }, ...top.map(f => { const tile = h('div.tile', {}, h('button', { title: f.title, ...link(e => act('visit', f.url, e)) }, siteIcon(f.icon, f.title), h('span', {}, f.title)),
    button('close', `Take ${f.title} off this page`, async () => { await act('face:drop', { kind: 'site', url: f.url }); tile.remove(); }, { cls: 'x' })); return tile; }));
  box.replaceChildren(picture ? h('img.picture', { src: picture, alt: '' }) : '', h('div.welcome' + (picture ? '.over-picture' : ''), {}, where, top.length > 0 && tiles, ask));
}

/** Asked once, and not on the first days: should links from other programs open here? */
export async function askDefault(): Promise<HTMLElement | null> {
  const { settings, win } = store.state;
  if (settings.askedDefault || !settings.welcomed || win.private) return null;
  const d: { can: boolean; is: boolean } = await act('face:default');
  if (!d.can || d.is) return null;
  const card = h('div.card', {}, h('p', {}, 'Open links from other programs with Kudzu?'), h('button.main', { onclick: async () => { await act('face:makeDefault'); card.remove(); } }, 'Yes, always'), h('button', { onclick: () => { void act('set', 'askedDefault', true); card.remove(); } }, 'No'));
  return card;
}
