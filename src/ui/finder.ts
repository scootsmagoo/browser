import type { Found } from '../shared/types.ts';
import { $, LEAF, act, ago, button, h, icon, line, mark, siteIcon, store } from './dom.ts';

/** Rows of the wide search stand under these. */
const HEADS: Partial<Record<Found['kind'], string>> = { tab: 'Open tabs', bookmark: 'Bookmarks and history', past: 'Bookmarks and history', page: 'Pages you have read', trail: 'Trails', command: 'Things to do', search: 'On the web' };
/** Where the search can be kept to. */
const PLACES: Record<string, string> = { '@tabs': 'Open tabs', '@bookmarks': 'Bookmarks', '@history': 'History', '@commands': 'Things to do' };
type Row = Found & { place?: string };
const LINES: Partial<Record<Found['kind'], () => Node>> = { search: () => line('search'), suggest: () => line('search'), go: () => line('page'), trail: () => mark(LEAF), page: () => line('eye'), command: () => line('do'), sum: () => line('sum') };
const glyph = (f: Row): Node => f.kind === 'extension' ? icon(f.icon, line('puzzle')) : LINES[f.kind]?.() ?? (f.kind === 'bookmark' ? icon(f.icon, line('star')) : siteIcon(f.icon, URL.canParse(f.url ?? '') ? new URL(f.url!).hostname : f.title));
/** The address without its https, which goes without saying: unless it then would read as a search. */
const plain = (url: string) => /^https:\/\/[^/?#]*\.[^/?#]/.test(url) ? url.slice(8) : url;
const whole = () => { const c = store.state.current; return c?.copyOf?.url ?? c?.url ?? ''; };

let typing: HTMLInputElement | null = null;
/** The address bar while it is typed in, and the two larger searches: everything (Ctrl+K), and open tabs. */
export function finder(mode: 'omni' | 'search' | 'tabs', seed: string): HTMLElement {
  let found: Row[] = [], at = 0, asked = 0, typed = '', erasing = false, scope = '', left = '', answer: Promise<void> = Promise.resolve();
  const url = mode === 'omni' && !seed ? whole() : '', start = plain(url);
  const list = h('div.found', { role: 'listbox', id: 'found', 'aria-label': 'Suggestions' }), chip = h('span.scope', { hidden: true }), lead = h('span.glyph');
  const keywords = () => store.state.settings.keywords;
  const untouched = () => !scope && !!start && field.value === start;

  const pick = (f: Row | undefined, how: 'here' | 'tab' | 'window' = 'here') => {
    if (!f) return;
    if (f.place) return enter(f.place);
    const elsewhere = how === 'tab';
    if (mode === 'omni' && !scope && typed && typed !== start && ['past', 'site', 'bookmark', 'search', 'suggest'].includes(f.kind)) void act('face:picked', typed, f.kind === 'search' || f.kind === 'suggest' ? '' : f.url);
    if (f.kind === 'tab') void act('show', f.id);
    else if (f.kind === 'extension') { const [id, ...words] = f.url!.split(' '); void act('overlay', null); void act('ext:omni', id, words.join(' '), elsewhere); }
    else if (f.kind === 'page') void act('copy', f.id);
    else if (f.kind === 'trail') void act('trail', f.id);
    else if (f.kind === 'command') void act('face:command', f.typed);
    else if (f.kind === 'sum') { void act('face:copyText', f.title); field.value = f.title; field.select(); f.detail = 'Copied'; paint(); }
    else if (how === 'window') void act('face:window', f.typed ?? f.url);
    else if (f.kind === 'suggest') void act('search', f.title, elsewhere);
    else void act('visit', f.typed ?? f.url, elsewhere);
  };
  const how = (e: MouseEvent | KeyboardEvent) => e.shiftKey ? 'window' : e.altKey || e.ctrlKey || e.metaKey ? 'tab' : 'here';
  const drop = async (f: Row) => { const i = found.indexOf(f); await act('face:drop', { kind: f.kind, url: f.url }); found.splice(i, 1); at = Math.min(at, found.length - 1); erasing = true; paint(); if (at >= 0 && i === 0) field.value = typed; };
  const paint = () => {
    let head = '';
    list.replaceChildren(...found.flatMap((f, i) => {
      const bits = f.detail.split(/[\x02\x03]/);
      const row = h('div.hit' + (i === at ? '.at' : ''), { role: 'option', id: `hit-${i}`, 'aria-selected': String(i === at), onmousedown: (e: Event) => e.preventDefault(), onclick: (e: MouseEvent) => pick(f, how(e)), onauxclick: (e: MouseEvent) => { if (e.button === 1) pick(f, 'tab'); } },
        h('span.icon', {}, glyph(f)), h('b', {}, f.kind === 'sum' ? '= ' + f.title : f.title), h('span.where', {}, ...bits.map((b, k) => k % 2 ? h('mark', {}, b) : b)),
        i === at && f.tab && !scope ? h('span.hint', {}, h('kbd', {}, 'Tab'), ` to search ${f.tab.name}`) : f.hint ? h('span.hint', {}, f.hint) : f.keys ? h('kbd', {}, f.keys) : f.at && f.kind !== 'tab' ? h('time', {}, ago(f.at)) : null,
        f.drop && button('close', 'Remove from the list and from history (Shift+Delete)', e => { e.stopPropagation(); void drop(f); }, { cls: 'x', tabindex: -1 }));
      const name = mode === 'search' && !scope ? HEADS[f.kind] ?? '' : '', heading = name && name !== head ? h('h2', { role: 'presentation' }, name) : null;
      head = name;
      return [heading, row].filter((n): n is HTMLElement => !!n);
    }));
    list.hidden = !found.length;
    lead.replaceChildren(found[at] && at >= 0 ? glyph(found[at]) : line(untouched() ? 'page' : 'search'));
    if (found[at]) field.setAttribute('aria-activedescendant', `hit-${at}`); else field.removeAttribute('aria-activedescendant');
    list.querySelector('.at')?.scrollIntoView({ block: 'nearest' });
  };
  const ask = async () => {
    const n = ++asked, text = field.value, fresh = untouched();
    typed = text;
    if (!scope && /^@\w*$/.test(text)) { found = Object.entries(PLACES).filter(([k]) => k.startsWith(text.toLowerCase())).map(([place, name]) => ({ kind: 'command', title: place, detail: name, place })); at = 0; return paint(); }
    const got: Found[] = await act('ask', fresh ? '' : text, mode, scope);
    if (n !== asked) return;
    found = got; at = fresh || !text && mode === 'omni' && !scope ? -1 : 0;
    // Finish the address in the field, the finished part selected, so that Enter goes there and typing on replaces it.
    const top = got[0], full = top?.fill;
    if (mode === 'omni' && !erasing && text && full && full.length > text.length && field.value === text && field.selectionStart === text.length) { field.value = text + full.slice(text.length); field.setSelectionRange(text.length, full.length); }
    paint();
    if (mode === 'tabs' || scope || !store.state.settings.suggest || text.length < 2) return;
    void act('suggest', text).then((more: string[]) => {
      if (n !== asked) return;
      const after = found.findIndex(f => f.kind === 'search') + 1, rows = more.filter(m => m.toLowerCase() !== text.trim().toLowerCase()).slice(0, 4).map((title): Found => ({ kind: 'suggest', title, detail: '' }));
      found.splice(after, 0, ...rows);
      if (at >= after) at += rows.length;
      paint();
    });
  };
  /** Keep to one place, or one site's search: its name stands in front, and Backspace takes it away again. */
  const enter = (to: string, rest = '') => {
    left = to; scope = to; erasing = true;
    chip.hidden = false; chip.textContent = PLACES[to] ?? keywords().find(k => k.key === to)?.name ?? to;
    field.value = rest; field.placeholder = '';
    answer = ask();
  };
  const field = h('input', { type: 'text', role: 'combobox', 'aria-controls': 'found', 'aria-expanded': 'true', 'aria-autocomplete': 'list', 'aria-label': mode === 'tabs' ? 'Find an open tab' : mode === 'search' ? 'Search everything' : 'Address or search',
    placeholder: mode === 'tabs' ? 'Find an open tab' : mode === 'search' ? 'A tab, a page, words you have read, or something to do' : 'Search or type an address', spellcheck: 'false', autocomplete: 'off',
    oninput: (e: InputEvent) => {
      erasing = e.inputType?.startsWith('delete') ?? false;
      const [, word, rest] = /^(\S+) (.*)$/.exec(field.value) ?? [];
      if (!scope && mode !== 'tabs' && !erasing && word && (word.toLowerCase() in PLACES || keywords().some(k => k.key === word.toLowerCase())) && left !== word.toLowerCase()) return enter(word.toLowerCase(), rest);
      if (!field.value.startsWith(left)) left = '';
      if (!scope && mode === 'search' && field.value === '>') return enter('@commands');
      answer = ask();
    },
    /** Copied as a whole, it is the address with all that belongs to it. */
    oncopy: (e: ClipboardEvent) => { if (untouched() && field.selectionStart === 0 && field.selectionEnd === start.length) { e.preventDefault(); e.clipboardData!.setData('text/plain', url); } },
    onkeydown: async (e: KeyboardEvent) => {
      if (e.isComposing) return;
      const own = typed.trim().toLowerCase(), step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : e.key === 'PageDown' ? 8 : e.key === 'PageUp' ? -8 : 0;
      if (e.key === 'Tab') {
        e.preventDefault();
        const to = scope || mode === 'tabs' || e.shiftKey ? undefined : own in PLACES || keywords().some(k => k.key === own) ? own : found[at]?.place ?? found[at]?.tab?.key;
        if (to) return enter(to);
      }
      if (e.key === 'Backspace' && scope && !field.selectionEnd) { e.preventDefault(); const was = scope; scope = ''; chip.hidden = true; field.value = was + (field.value && ' ' + field.value); erasing = true; answer = ask(); return; }
      if (e.key === 'Delete' && e.shiftKey && found[at]?.drop) { e.preventDefault(); return drop(found[at]); }
      const move = step || (e.key === 'Tab' ? e.shiftKey ? -1 : 1 : 0);
      if (move && found.length) {
        e.preventDefault();
        at = Math.abs(move) > 1 ? Math.max(0, Math.min(found.length - 1, at + move)) : (Math.max(at, move > 0 ? -1 : 0) + move + found.length) % found.length;
        if (mode === 'omni' && !scope) { const f = found[at]; field.value = at === 0 && typed !== start ? f.fill ?? typed : f.kind === 'search' || f.kind === 'suggest' || f.kind === 'extension' ? f.title : f.url && f.kind !== 'tab' && f.kind !== 'page' ? plain(f.url) : typed; }
        return paint();
      }
      if (e.key !== 'Enter') return;
      e.preventDefault();
      const text = field.value.trim(), chosen = at > 0;
      if (mode === 'omni' && !scope && e.ctrlKey && /^[\w-]+$/.test(typed)) return void act('visit', `https://www.${typed}.com/`, false);
      if (untouched() && at < 0) return void act('visit', url, e.altKey);
      if (!chosen) await Promise.race([answer, new Promise(r => setTimeout(r, 400))]); // what is typed decides, though the list may be a letter behind
      if (found[Math.max(0, at)] && (text || at >= 0)) pick(found[Math.max(0, at)], how(e)); else if (text && !scope && mode !== 'tabs') void act('face:goTo', text, e.altKey);
    } }) as HTMLInputElement;
  field.value = seed || start; typed = field.value;
  answer = ask();
  queueMicrotask(() => { field.focus(); if (start) field.select(); });
  const box = h(`div.finder.${mode}`, { role: 'dialog', 'aria-label': mode === 'tabs' ? 'Open tabs' : 'Address and search' }, h('div.entry', {}, lead, chip, field), list);
  typing = field;
  if (mode === 'omni') { // sits exactly where the address is
    const place = () => { const r = $('address')?.getBoundingClientRect(); if (r) Object.assign(box.style, { left: `${r.left - 4}px`, top: `${r.top - 4}px`, width: `${r.width + 8}px` }); };
    place(); addEventListener('resize', place, { signal: AbortSignal.timeout(6e5) });
  }
  return box;
}

const pen = document.createElement('canvas').getContext('2d')!;
/** Where the text of a field begins. */
const left = (field: HTMLInputElement) => { const s = getComputedStyle(field); pen.font = s.font; return field.getBoundingClientRect().left + parseFloat(s.paddingLeft) - field.scrollLeft; };
/** The letter of a field that is under the pointer. */
function letterAt(field: HTMLInputElement, x: number) {
  const to = x - left(field);
  let i = 0;
  while (i < field.value.length && (pen.measureText(field.value.slice(0, i)).width + pen.measureText(field.value.slice(0, i + 1)).width) / 2 < to) i++;
  return i;
}
/** The letter of the address, as it is written out in the bar, that is under the pointer: counted from the end, as only the front is shortened. */
function fromEnd(box: HTMLElement, x: number) {
  const walk = document.createTreeWalker(box, NodeFilter.SHOW_TEXT), range = document.createRange();
  let tail: string | null = null;
  for (let n = walk.nextNode() as Text | null; n; n = walk.nextNode() as Text | null) {
    if (tail !== null) { tail += n.data; continue; }
    for (let i = 0; i < n.data.length; i++) { range.setStart(n, i); range.setEnd(n, i + 1); const r = range.getBoundingClientRect(); if (x < (r.left + r.right) / 2) { tail = n.data.slice(i); break; } }
  }
  const full = whole(), shown = box.textContent ?? '';
  return tail === null ? 0 : encodeURI(tail).length + (full.endsWith('/') && !shown.endsWith('/') ? 1 : 0);
}
/** A click on the address selects all of it. Pressed and drawn along, it selects from there to there. */
export function addressText(open: () => void) {
  let dragged = false;
  return {
    onpointerdown: (e: PointerEvent) => {
      dragged = false;
      if (e.button !== 0 || !whole()) return;
      const back = fromEnd(e.currentTarget as HTMLElement, e.clientX), from = e.clientX;
      const move = (m: PointerEvent) => {
        if (!dragged && Math.abs(m.clientX - from) > 4) { dragged = true; typing = null; open(); }
        if (!dragged || !typing?.isConnected) return;
        // Typed out, the address may begin with http://, and all of it stands further to the right than where the pointer was put down.
        const field = typing, a = Math.max(0, field.value.length - back), b = letterAt(field, m.clientX - from + left(field) + pen.measureText(field.value.slice(0, a)).width);
        field.focus(); field.setSelectionRange(Math.min(a, b), Math.max(a, b), b < a ? 'backward' : 'forward');
      };
      addEventListener('pointermove', move);
      addEventListener('pointerup', m => { move(m); removeEventListener('pointermove', move); }, { once: true });
    },
    onclick: () => { if (!dragged) open(); },
  };
}
