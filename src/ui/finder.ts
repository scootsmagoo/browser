import type { Found } from '../shared/types.ts';
import { asUrl } from '../shared/site.ts';
import { $, LEAF, act, ago, bare, h, icon, line, mark, store } from './dom.ts';

const HEADS: Partial<Record<Found['kind'], string>> = { tab: 'Open tabs', page: 'Pages you have read', trail: 'Trails' };
const glyph = (f: Found): Node => f.kind === 'search' || f.kind === 'suggest' ? line('search') : f.kind === 'go' ? line('page') : f.kind === 'trail' ? mark(LEAF) : f.kind === 'page' ? line('clock') : icon(f.icon, line(f.kind === 'bookmark' ? 'star' : 'page'));

/** The address bar while it is typed in, and the two larger searches: everything (Ctrl+K), and open tabs. */
export function finder(mode: 'omni' | 'search' | 'tabs', seed: string): HTMLElement {
  let found: Found[] = [], at = 0, asked = 0, typed = '', erasing = false;
  const cur = store.state.current, start = mode === 'omni' && !seed ? cur?.copyOf?.url ?? cur?.url ?? '' : '';
  const list = h('div.found', { role: 'listbox', id: 'found' });
  const pick = (f: Found | undefined, elsewhere: boolean) => {
    if (!f) return;
    if (f.kind === 'tab') void act('show', f.id);
    else if (f.kind === 'page') void act('copy', f.id);
    else if (f.kind === 'trail') void act('trail', f.id);
    else if (f.kind === 'suggest') void act('search', f.title, elsewhere);
    else void act('visit', f.typed ?? f.url, elsewhere);
  };
  const paint = () => {
    let kind = '';
    list.replaceChildren(...found.flatMap((f, i) => {
      const bits = f.detail.split(/[\x02\x03]/);
      const row = h('button.hit' + (i === at ? '.at' : ''), { role: 'option', 'aria-selected': String(i === at), tabindex: -1, onmousedown: (e: Event) => e.preventDefault(), onclick: (e: MouseEvent) => pick(f, e.ctrlKey || e.metaKey), onauxclick: (e: MouseEvent) => { if (e.button === 1) pick(f, true); } },
        h('span.icon', {}, glyph(f)), h('b', {}, f.title), f.detail && h('span.where', {}, ...bits.map((b, k) => k % 2 ? h('mark', {}, b) : b)), f.at && f.kind !== 'tab' ? h('time', {}, ago(f.at)) : null);
      const head = f.kind !== kind && HEADS[f.kind] && mode !== 'tabs' ? h('h2', {}, HEADS[f.kind]!) : null;
      kind = f.kind;
      return [head, row].filter((n): n is HTMLElement => !!n);
    }));
    list.hidden = !found.length;
    list.querySelector('.at')?.scrollIntoView({ block: 'nearest' });
  };
  const ask = async () => {
    const n = ++asked, text = field.value;
    typed = text;
    const got: Found[] = await act('ask', text === start ? '' : text, mode);
    if (n !== asked) return;
    found = got; at = 0; paint();
    // Finish the address in the field, the finished part selected, so that Enter goes there and typing on replaces it.
    const top = got[0];
    if (mode === 'omni' && !erasing && text && top?.url && (top.kind === 'past' || top.kind === 'site') && field.selectionStart === text.length) {
      const full = bare(top.url);
      if (full.toLowerCase().startsWith(text.toLowerCase()) && full.length > text.length) { field.value = text + full.slice(text.length); field.setSelectionRange(text.length, full.length); }
    }
    if (mode === 'tabs' || !store.state.settings.suggest || text.length < 2) return;
    const more: string[] = await act('suggest', text);
    if (n !== asked) return;
    const after = found.findIndex(f => f.kind === 'search') + 1;
    found.splice(after, 0, ...more.filter(m => m.toLowerCase() !== text.trim().toLowerCase()).slice(0, 4).map((title): Found => ({ kind: 'suggest', title, detail: '' })));
    paint();
  };
  const field = h('input', { type: 'text', role: 'combobox', 'aria-controls': 'found', 'aria-expanded': 'true', 'aria-label': mode === 'tabs' ? 'Find an open tab' : 'Address or search',
    placeholder: mode === 'tabs' ? 'Find an open tab' : mode === 'search' ? 'Words from a page you have read, a tab, a bookmark, an address' : 'Search or type an address', spellcheck: 'false', autocomplete: 'off',
    oninput: (e: InputEvent) => { erasing = e.inputType?.startsWith('delete') ?? false; void ask(); },
    onkeydown: (e: KeyboardEvent) => {
      const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
      if (step && found.length) {
        e.preventDefault(); at = (at + step + found.length) % found.length; paint();
        if (mode === 'omni') { const f = found[at]; field.value = at === 0 ? typed : f.kind === 'search' || f.kind === 'suggest' || !f.url ? f.title : f.url; }
      }
      if (e.key !== 'Enter') return;
      e.preventDefault();
      const text = field.value.trim(), url = asUrl(text), elsewhere = e.altKey || (mode === 'search' && e.ctrlKey);
      if (mode === 'omni' && e.ctrlKey && /^[\w-]+$/.test(text)) return void act('visit', `https://www.${text}.com/`, false);
      if (at > 0 || mode === 'tabs') return pick(found[at], elsewhere);
      // The list may still be a keystroke behind; what stands in the field decides.
      const top = found[0]; // finished in the field from an address that was: that one, scheme and all
      if (url && top && (top.kind === 'past' || top.kind === 'site') && bare(top.url!) === text) pick(top, elsewhere);
      else if (url) void act('visit', text, elsewhere); else if (mode === 'search' && found[0]?.kind === 'tab') pick(found[0], elsewhere); else if (text) void act('search', text, elsewhere);
    } }) as HTMLInputElement;
  field.value = seed || start; typed = field.value;
  void ask();
  queueMicrotask(() => { field.focus(); if (start) field.select(); });
  const box = h(`div.finder.${mode}`, { role: 'dialog', 'aria-label': mode === 'tabs' ? 'Open tabs' : 'Address and search' }, field, list);
  if (mode === 'omni') { // sits exactly where the address is
    const place = () => { const r = $('address')?.getBoundingClientRect(); if (r) Object.assign(box.style, { left: `${r.left - 4}px`, top: `${r.top - 4}px`, width: `${r.width + 8}px` }); };
    place(); addEventListener('resize', place, { signal: AbortSignal.timeout(6e5) });
  }
  return box;
}
