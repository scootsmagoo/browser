import type { NodeInfo, TrailInfo } from '../shared/types.ts';

export interface Row { node: NodeInfo | null; lane: number; parentRow: number | null; hidden?: number[]; leaf?: number }

/**
 * Lay a trail out as rows. The youngest child carries on down its parent's lane; older ones branch off to the right just
 * above it. A long run of pages with nothing to say (closed, one way in, one way out) is folded into one row.
 */
export function layVine(trail: TrailInfo, unfolded: boolean): Row[] {
  const kids = new Map<number | null, NodeInfo[]>();
  const known = new Set(trail.nodes.map(n => n.id));
  for (const n of trail.nodes) {
    const p = n.parent !== null && known.has(n.parent) ? n.parent : null;
    kids.set(p, [...kids.get(p) ?? [], n]);
  }
  const leafAt = new Map(trail.leaves.filter(l => l.node !== null).map(l => [l.node!, l.id]));
  const rows: Row[] = [];
  const plain = (n: NodeInfo) => !leafAt.has(n.id) && kids.get(n.id)?.length === 1;
  // A stack, not recursion: a trail can be thousands of pages deep.
  const todo: { n: NodeInfo; lane: number; from: number | null }[] = (kids.get(null) ?? []).map(n => ({ n, lane: 0, from: null })).reverse();
  while (todo.length) {
    const { lane, from, ...rest } = todo.pop()!;
    let n = rest.n, parentRow = from;
    const run: NodeInfo[] = [];
    if (!unfolded && parentRow !== null) while (plain(n)) { run.push(n); n = kids.get(n.id)![0]; }
    if (run.length > 1) {
      rows.push({ node: null, lane, parentRow, hidden: run.map(r => r.id) });
      parentRow = rows.length - 1;
    } else if (run.length) n = run[0];
    rows.push({ node: n, lane, parentRow, leaf: leafAt.get(n.id) });
    const at = rows.length - 1, next = kids.get(n.id) ?? [];
    const stem = next.at(-1);
    if (stem) todo.push({ n: stem, lane, from: at });
    for (const side of next.slice(0, -1).reverse()) todo.push({ n: side, lane: Math.min(lane + 1, 5), from: at });
  }
  for (const l of trail.leaves) if (l.node === null) rows.push({ node: null, lane: 0, parentRow: null, leaf: l.id });
  return rows;
}

export const ROW = 30, LANE = 15, LEFT = 18;
const x = (r: Row) => LEFT + r.lane * LANE, y = (i: number) => i * ROW + ROW / 2;

/** The stem from a row's parent to it, leaning a little the way a vine does. */
export function stem(rows: Row[], i: number): string {
  const row = rows[i];
  if (row.parentRow === null) return '';
  const p = rows[row.parentRow], x0 = x(p), y0 = y(row.parentRow), x1 = x(row), y1 = y(i);
  if (x0 !== x1) return `M${x0} ${y0}C${x0} ${y0 + 22} ${x1 - 2} ${y1 - 24} ${x1} ${y1}`;
  let d = `M${x0} ${y0}`;
  for (let k = row.parentRow; k < i; k++) { const lean = k % 2 ? 3 : -3; d += `C${x0 + lean} ${y(k) + 10} ${x0 + lean} ${y(k) + 20} ${x0} ${y(k + 1)}`; }
  return d;
}
