import type { ListState } from '../shared/types.ts';
import { $, h, line, type Line } from './dom.ts';
declare const list: { onShow(fn: (s: ListState & { above: boolean }) => void): void; pick(i: number): void; hover(i: number): void };

const ICONS: Record<ListState['rows'][number]['icon'], Line> = { key: 'key', card: 'card', home: 'home', passkey: 'finger', more: 'more', warn: 'open' };
let was = '';
list.onShow(s => {
  const box = $('list'), same = JSON.stringify([s.heads, s.rows, s.above, s.private]);
  if (same !== was) {
    was = same;
    document.documentElement.dataset.private = String(s.private);
    document.body.classList.toggle('above', s.above);
    box.replaceChildren(...s.rows.flatMap((r, i) => [...s.heads.filter(t => t.at === i).map(t => h('p.head', {}, t.text)),
      h('button' + (r.icon === 'more' ? '.foot' : ''), { role: 'option', tabindex: '-1', onpointermove: () => { if (!rows()[i].classList.contains('at')) list.hover(i); }, onclick: (e: MouseEvent) => { if (e.isTrusted) list.pick(i); } },
        h('span.icon', {}, line(ICONS[r.icon])), h('span.what', {}, h('b', {}, r.title), r.detail && h('span' + (r.code ? '.code' : ''), {}, r.detail)))]));
    box.scrollTop = 0;
  }
  rows().forEach((b, i) => { b.classList.toggle('at', i === s.selected); b.setAttribute('aria-selected', String(i === s.selected)); if (i === s.selected) b.scrollIntoView({ block: 'nearest' }); });
});
const rows = () => $('list').querySelectorAll('button');
