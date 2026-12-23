import { told } from '../shared/commands.ts';
import { follow, same, type Delta } from '../shared/delta.ts';
import type { Inner, State } from '../shared/types.ts';
declare const kudzu: { act(name: string, ...args: unknown[]): Promise<any>; onState(fn: (d: Delta) => void): void; onTell(fn: (what: string, arg: any) => void): void };
export const { act, onTell } = kudzu;
export const onState = (fn: (s: State) => void) => { let now: State | null = null; kudzu.onState(d => { now = follow(now, d); if (now) fn(now); }); };
export const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
type Kid = Node | string | null | false | undefined;
export type Props = Record<string, any>;

/** Elements only ever get text, never markup: titles and page text come from strangers. */
export function h(tag: string, props: Props = {}, ...kids: (Kid | Kid[])[]): HTMLElement {
  const [name, ...cls] = tag.split('.'), e = document.createElement(name || 'div');
  if (cls.length) e.className = cls.join(' ');
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'style') { for (const [n, x] of Object.entries(v as Props)) if (n.startsWith('--')) e.style.setProperty(n, x); else (e.style as Props)[n] = x; }
    else if (v === true) e.setAttribute(k, ''); else if (v !== false && v != null) e.setAttribute(k, v);
  }
  e.append(...kids.flat().filter((k): k is Node | string => k != null && k !== false));
  return e;
}
const SVG = 'http://www.w3.org/2000/svg';
export function s(tag: string, props: Props = {}, ...kids: Node[]) { const e = document.createElementNS(SVG, tag); for (const [k, v] of Object.entries(props)) e.setAttribute(k, String(v)); e.append(...kids); return e; }
export const LEAF = 'M0 6C-2.4 6-7.4 5-7.2.2-6-1.4-4.3-1.4-3.1-.7-4.1-4.3-1.4-7.2 0-8.2 1.4-7.2 4.1-4.3 3.1-.7 4.3-1.4 6-1.4 7.2.2 7.4 5 2.4 6 0 6Z';
export const BLOOM = 'M0-8C3-7 4-4.6 2.6-3 5.4-3.4 7-1 5.6 1 4.4 2.6 2.6 2.4 2 1.8 2.6 4 1.6 6 0 6.4-1.6 6-2.6 4-2 1.8-2.6 2.4-4.4 2.6-5.6 1-7-1-5.4-3.4-2.6-3-4-4.6-3-7 0-8Z';
export function mark(d: string, cls = '') { return s('svg', { viewBox: '-10 -10 20 20', class: 'mark ' + cls, 'aria-hidden': 'true' }, s('path', { d })); }

/** Line icons on a 20-unit square. */
const LINES = {
  card: 'M3 5.5h14v9.5H3ZM3 8.6h14M5.5 12.4h3', finger: 'M5 12.5V10a5 5 0 0 1 10 0v1.5M7.5 15.5V10a2.5 2.5 0 0 1 5 0v3M10 10v6.5M15 14.5v1',
  back: 'M16 10H4M9 5l-5 5 5 5', forward: 'M4 10h12M11 5l5 5-5 5', reload: 'M15.5 8A6 6 0 1 0 16 11.5M16 4v4.2h-4.2', stop: 'M5 5l10 10M15 5L5 15', close: 'M6 6l8 8M14 6l-8 8',
  star: 'M10 3l2.1 4.5 4.9.6-3.6 3.4.9 4.9-4.3-2.4-4.3 2.4.9-4.9L3 8.1l4.9-.6Z', more: 'M10 5v.01M10 10v.01M10 15v.01', search: 'M9 4a5 5 0 1 0 0 10A5 5 0 0 0 9 4M12.8 12.8L16.5 16.5', plus: 'M10 4v12M4 10h12',
  side: 'M3.5 4.5h13v11h-13ZM8 4.5v11', shield: 'M10 3l5.5 2v4.5c0 3.6-2.3 6-5.5 7.5-3.2-1.5-5.5-3.9-5.5-7.5V5Z', puzzle: 'M4 7h3.2a1.8 1.8 0 1 1 3.6 0H14v3.2a1.8 1.8 0 1 1 0 3.6V17H4Z',
  down: 'M10 3.5v9M6 9l4 4 4-4M4 16.5h12', lock: 'M5.5 9h9v7h-9ZM7.3 9V6.8a2.7 2.7 0 0 1 5.4 0V9', open: 'M5.5 9h9v7h-9ZM7.3 9V6.8a2.7 2.7 0 0 1 5.2-1', key: 'M7 9.5a3.2 3.2 0 1 0 0 .1M9.8 10H17v3M14 10v2.4',
  loud: 'M4 8v4h2.6L10 15V5L6.6 8ZM12.5 7.6a3.4 3.4 0 0 1 0 4.8M14.6 5.6a6.2 6.2 0 0 1 0 8.8', mute: 'M4 8v4h2.6L10 15V5L6.6 8ZM13 8l4 4M17 8l-4 4', fold: 'M5.5 8l4.5 4.5L14.5 8', folder: 'M3.5 5.5h4.4l1.6 2h7v8h-13Z',
  split: 'M3.5 4.5h13v11h-13ZM10 4.5v11', pip: 'M9 15.5H3.5v-11h13V8M11 11h6v4.5h-6Z',
  letters: 'M3 15l4-10 4 10M4.4 11.5h5.2M17 15v-5.6M17 12.2a2.3 2.6 0 1 0 0 .1', tongue: 'M3.5 4.5h13v9h-6l-3.5 3v-3H3.5ZM7 7.5h6M7 10.2h4',
  pause: 'M7.5 5v10M12.5 5v10', play: 'M7 5l8 5-8 5Z', page: 'M5.5 3.5h6l3 3v10h-9Z', pin: 'M7 3.5h6l-1 5 2.5 3h-9L8 8.5ZM10 11.5v5', clock: 'M10 3.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13M10 6.5V10l2.5 1.8', eye: 'M3 10s2.6-4.5 7-4.5S17 10 17 10s-2.6 4.5-7 4.5S3 10 3 10M10 8a2 2 0 1 0 0 4 2 2 0 0 0 0-4',
  do: 'M5 5l5 5-5 5M11 15h5', sum: 'M5 7.5h10M5 12.5h10', home: 'M3.5 10L10 4l6.5 6M5.5 8.5V16h9V8.5', book: 'M10 5.6C8.4 4.4 6 4 3.5 4.3v10.6c2.5-.3 4.9.1 6.5 1.3 1.6-1.2 4-1.6 6.5-1.3V4.3C14 4 11.6 4.4 10 5.6V16',
  dials: 'M4 6.5h5.5M14.5 6.5H16M4 13.5h1.5M10.5 13.5H16M12 4.5a2 2 0 1 0 0 4 2 2 0 0 0 0-4M8 11.5a2 2 0 1 0 0 4 2 2 0 0 0 0-4', tasks: 'M3 11h3l2.4-5.5 3.2 9L13.8 11H17', keys: 'M3 5.5h14v9H3ZM6 8.5v.01M10 8.5v.01M14 8.5v.01M7 11.7h6',
};
export type Line = keyof typeof LINES;
/** What stands for each of Kudzu's own pages. */
export const OWN: Partial<Record<Inner, Line>> = { history: 'clock', bookmarks: 'star', downloads: 'down', settings: 'dials', extensions: 'puzzle', passwords: 'key', reading: 'book', sites: 'lock', shortcuts: 'keys', tasks: 'tasks' };
export function line(name: Line, cls = '') { return s('svg', { viewBox: '0 0 20 20', class: 'line ' + cls, 'aria-hidden': 'true' }, s('path', { d: LINES[name] })); }
/** A site's own icon, or a leaf where it has none. */
export function icon(data: string | null | undefined, fallback: Node = mark(LEAF)): Node {
  if (!data) return fallback;
  const img = h('img.fav', { src: data, alt: '', draggable: 'false' });
  img.addEventListener('error', () => img.replaceWith(fallback));
  return img;
}
/** A title that names a key names the one it has now. */
export const keyed = (title: string) => told(title, store.state?.settings.keys ?? {});
export function button(name: Line, title: string, fn: (e: MouseEvent) => void, o: Props = {}) { title = keyed(title); return h('button.ib' + (o.cls ? '.' + o.cls : ''), { title, 'aria-label': title, onclick: fn, ...o, cls: null }, line(name)); }

export const ago = (t: number) => {
  const m = (Date.now() - t) / 6e4;
  if (m < 2) return 'just now';
  if (m < 60) return `${Math.round(m)} min ago`;
  if (m < 60 * 24) { const n = Math.round(m / 60); return `${n} hour${n === 1 ? '' : 's'} ago`; }
  const d = Math.round(m / 1440);
  return d < 45 ? `${d} day${d === 1 ? '' : 's'} ago` : `${Math.round(d / 30.4)} months ago`;
};
export const bytes = (n: number) => n < 1000 ? `${n} B` : n < 1e6 ? `${Math.round(n / 1e3)} kB` : n < 1e9 ? `${(n / 1e6).toFixed(1)} MB` : `${(n / 1e9).toFixed(2)} GB`;
export const plural = (n: number, one: string, many = one + 's') => `${n.toLocaleString()} ${n === 1 ? one : many}`;
export const bare = (url: string) => url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '');
/** Opens in a new tab with Ctrl or the middle button, as links do. */
export const link = (fn: (elsewhere: boolean) => void): Props => ({
  onclick: (e: MouseEvent) => fn(e.ctrlKey || e.metaKey), onauxclick: (e: MouseEvent) => { if (e.button === 1) { e.preventDefault(); fn(true); } },
});
const seen = new Map<string, unknown>();
/** Whether this part has to be drawn again. */
export function stale(part: string, value: unknown) { if (seen.has(part) && same(seen.get(part), value)) return false; seen.set(part, value); return true; }
export const store: { state: State } = { state: null! };
const TINTS = ['clay', 'gold', 'leaf', 'creek', 'bloom', 'slate'];
/** The icon of a site in a list, or the first letter of its name, in a colour it always has. */
export function siteIcon(data: string | null | undefined, site: string) {
  const name = site.replace(/^www\./, '');
  let n = 0; for (const c of name) n = (n * 31 + c.charCodeAt(0)) >>> 0;
  return icon(data, h(`span.letter.c-${TINTS[n % TINTS.length]}`, { 'aria-hidden': 'true' }, (/[\p{L}\p{N}]/u.exec(name)?.[0] ?? '?').toUpperCase()));
}
