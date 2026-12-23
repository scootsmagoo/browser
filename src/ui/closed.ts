import type { ClosedInfo } from '../shared/types.ts';
import { act, ago, bare, h, icon, line, plural } from './dom.ts';

/** The tabs and windows closed last, above the history. Gone while something is searched for. */
export function closedList(): HTMLElement {
  const box = h('section.rows', { hidden: true });
  const draw = (all: ClosedInfo[], most: number) => {
    box.hidden = !all.length;
    box.replaceChildren(h('h2', {}, 'Recently closed'), ...all.slice(0, most).map(c => h('div.item', {}, h('time', {}, ago(c.at).replace(' ago', '')),
      h('button.go', { title: c.url || c.title, onclick: () => act('tabs:reopen', c.id) }, h('span.icon', {}, icon(c.icon, c.tabs ? line('side') : undefined)), h('b', {}, c.tabs ? `Window with ${plural(c.tabs, 'tab')}` : c.title), h('span.where', {}, c.tabs ? c.title : bare(c.url))))),
    ...(all.length > most ? [h('button', { onclick: () => draw(all, 99) }, `All ${all.length}`)] : []));
  };
  void act('tabs:closed').then((all: ClosedInfo[]) => draw(all, 5));
  return box;
}
