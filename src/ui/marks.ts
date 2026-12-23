import type { BookmarkInfo } from '../shared/types.ts';
import { $, act, button, h, line, link, siteIcon, store } from './dom.ts';

let carried: number | null = null, more: HTMLElement | null = null;
const unmark = () => { for (const x of document.querySelectorAll('#marks .land, #marks .into')) x.classList.remove('land', 'into'); };
/** A link from a page or from the address bar, with the words it had. */
function dropped(d: DataTransfer | null) {
  const url = d?.getData('text/uri-list').split('\n').find(l => /^https?:/.test(l)) ?? '';
  return url ? { url, title: new DOMParser().parseFromString(d!.getData('text/html'), 'text/html').querySelector('a')?.textContent?.trim() ?? '' } : null;
}
/** Bookmarks and links can be put before one that is there, into a folder, or at the end. */
const takes = (b: BookmarkInfo | null) => {
  const into = (e: DragEvent) => { if (!b || b.url) return false; const r = (e.currentTarget as Element).getBoundingClientRect(); return e.clientX > r.left + r.width * .25; };
  return {
    ondragover: (e: DragEvent) => { if (carried === null && !e.dataTransfer?.types.includes('text/uri-list')) return; e.preventDefault(); e.stopPropagation(); unmark(); (e.currentTarget as Element).classList.add(into(e) ? 'into' : 'land'); },
    ondragleave: unmark,
    ondrop: (e: DragEvent) => {
      e.preventDefault(); e.stopPropagation(); unmark();
      const parent = into(e) ? b!.id : 1, before = into(e) ? null : b?.id ?? null, link = dropped(e.dataTransfer);
      if (carried !== null) { if (carried !== before && carried !== parent) void act('setBookmark', carried, { parent, before }); } else if (link) void act('face:mark', link.url, link.title, parent, before);
    },
  };
};
export function marks(all: BookmarkInfo[]) {
  const box = $('marks'), on = store.state.settings.bookmarksBar && !store.state.win.popup;
  box.hidden = !on;
  if (!on) return;
  const items = all.filter(b => b.parent === 1);
  more = button('fold', 'More bookmarks', () => act('face:restOfBar', [...box.querySelectorAll<HTMLElement>('[data-id][hidden]')].map(e => +e.dataset.id!)), { cls: 'more', hidden: true });
  box.replaceChildren(...items.map(b => {
    const props = { 'data-id': b.id, draggable: 'true', ondragstart: (e: DragEvent) => { carried = b.id; e.dataTransfer!.effectAllowed = 'copyMove'; if (b.url) { e.dataTransfer!.setData('text/uri-list', b.url); e.dataTransfer!.setData('text/plain', b.url); } }, ondragend: () => { carried = null; unmark(); },
      ...takes(b), oncontextmenu: (e: Event) => { e.preventDefault(); void act('bookmarkMenu', b.id); } };
    return b.url ? h('button', { title: `${b.title}\n${b.url}`, ...link(e => act('visit', b.url, e)), ...props }, siteIcon(b.icon, new URL(b.url).hostname || b.title), h('span', {}, b.title)) : h('button', { title: b.title, 'aria-haspopup': 'menu', onclick: () => act('folderMenu', b.id), ...props }, line('folder'), h('span', {}, b.title));
  }), items.length ? '' : h('span.fine', {}, 'Bookmark a page with Ctrl+D, or drag the lock from the address bar here.'), h('span.rest', takes(null)), more);
  fit();
}
/** Those that do not fit are behind the arrow at the end. */
function fit() {
  const box = $('marks'), items = [...box.querySelectorAll<HTMLElement>('[data-id]')];
  for (const e of items) e.hidden = false;
  if (!more) return;
  more.hidden = true;
  const room = box.clientWidth - 10, last = items.at(-1);
  if (!last || last.offsetLeft + last.offsetWidth <= room) return;
  more.hidden = false;
  const over = items.findIndex(e => e.offsetLeft + e.offsetWidth > room - 34); // measured before any is hidden, as the rest then move up
  for (const e of items.slice(over)) e.hidden = true;
}
new ResizeObserver(fit).observe($('marks'));
