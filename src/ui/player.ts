import type { MediaInfo } from '../shared/types.ts';
import { $, act, button, h, icon, line, stale } from './dom.ts';

/** What plays in another tab: one row at the foot of the list, there only while something does. */
export function player(m: MediaInfo | null) {
  if (!stale('player', m)) return;
  let box = document.getElementById('player');
  if (!m) return box?.remove();
  if (!box) $('foot').before(box = h('div', { id: 'player', role: 'group', 'aria-label': 'Playing in another tab' }));
  box.replaceChildren(h('button.go', { title: `Go to ${m.title}`, onclick: () => act('show', m.id) }, h('span.icon', {}, icon(m.icon, line('loud'))), h('span.title', {}, m.title)),
    ...(m.video && m.playing ? [button('pip', 'Picture in picture', () => act('tabs:media', m.id, 'pip'))] : []),
    button(m.playing ? 'pause' : 'play', m.playing ? 'Pause' : 'Play', () => act('tabs:media', m.id, m.playing ? 'pause' : 'play')),
    ...(m.playing ? [] : [button('close', 'Put this away', () => act('tabs:media', m.id, 'away'))]));
}
