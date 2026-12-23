/** What a window tells its interface: everything once, and from then on what is different. */
interface Item { id: number | string }
export interface Delta { whole?: true; set: Record<string, unknown>; lists: Record<string, { order: Item['id'][] | null; changed: Item[] }> }
type Plain = Record<string, unknown>;

const isObject = (v: unknown): v is Plain => typeof v === 'object' && v !== null;
/** Alike all the way down. Only for plain data. */
export function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (!isObject(a) || !isObject(b) || Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => same(x, b[i]));
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(k => k in b && same(a[k], b[k]));
}
/** A copy that later changes do not reach. Text is not copied, so icons cost nothing. */
const copy = <T>(v: T): T => (Array.isArray(v) ? v.map(copy) : isObject(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, copy(x)])) : v) as T;
const isList = (v: unknown): v is Item[] => Array.isArray(v) && v.length > 0 && v.every(x => isObject(x) && 'id' in x);

/** Keeps what was sent last, and gives what has to be sent now. Null: nothing. */
export class Teller {
  #sent: Plain | null = null;
  /** The other side starts anew. */
  reset() { this.#sent = null; }
  next(state: object): Delta | null {
    const now = state as Plain, was = this.#sent, out: Delta = { set: {}, lists: {} };
    if (!was) { this.#sent = copy(now); return { whole: true, set: this.#sent, lists: {} }; }
    for (const [key, value] of Object.entries(now)) {
      const old = was[key];
      if (isList(value) && isList(old)) {
        const had = new Map(old.map(x => [x.id, x])), changed: Item[] = [], next = value.map(x => { const o = had.get(x.id); if (o && same(o, x)) return o; const c = copy(x); changed.push(c); return c; });
        const order = next.length === old.length && next.every((x, i) => x.id === old[i].id) ? null : next.map(x => x.id);
        if (changed.length || order) { out.lists[key] = { order, changed }; was[key] = next; }
      } else if (!same(old, value)) out.set[key] = was[key] = copy(value);
    }
    return Object.keys(out.set).length || Object.keys(out.lists).length ? out : null;
  }
}
/** The state after it. What did not change stays the very same object. Null: this is a change to something never heard. */
export function follow<T extends object>(was: T | null, d: Delta): T | null {
  if (d.whole) return d.set as T;
  if (!was) return null;
  const now = { ...was, ...d.set } as Plain;
  for (const [key, { order, changed }] of Object.entries(d.lists)) {
    const all = new Map((now[key] as Item[]).map(x => [x.id, x]));
    for (const x of changed) all.set(x.id, x);
    now[key] = (order ?? (now[key] as Item[]).map(x => x.id)).map(id => all.get(id));
  }
  return now as T;
}
