import type { Rectangle } from 'electron';
import type { Tab } from './tab.ts';

/** Two tabs shown side by side. A tab is in one pair at most, and `share` is how much of the width the left one has. */
export interface Pair { left: Tab; right: Tab; share: number }
/** The same numbers are in tabs.css: around each page there is a rim, where the interface marks the side in use, and between them a seam to drag. */
const RIM = 4, SEAM = 10;

export const share = (x: number) => Math.min(0.8, Math.max(0.2, x));
export function panes(part: number, { x, y, width, height }: Rectangle): [Rectangle, Rectangle] {
  const room = Math.max(0, width - 2 * RIM - SEAM), left = Math.round(room * part), top = { y: y + RIM, height: Math.max(0, height - 2 * RIM) };
  return [{ x: x + RIM, width: left, ...top }, { x: x + RIM + left + SEAM, width: room - left, ...top }];
}
/** Whether the list shows them as one: not when one of them is on a trail. */
export const joined = (p: Pair) => p.left.trail === null && p.right.trail === null && p.left.pinned === p.right.pinned && p.left.group === p.right.group;
