// What the browser wants to know of a page to offer the reader and translation. Part of page.ts: in the isolated world, main frame only.
import { ipcRenderer } from 'electron';
import { Readability, isProbablyReaderable } from '@mozilla/readability';
import type { Article, Bit } from '../shared/reader.ts';

const SKIP = 'script,style,noscript,template,textarea,select,code,pre,svg,math,[contenteditable]';
/** A few thousand letters of the page's own words, to tell its language by. */
function sample() {
  let text = '', seen = 0;
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, n => n.parentElement?.closest(SKIP) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT);
  for (let n = walk.nextNode(); n && text.length < 4000 && seen++ < 4000; n = walk.nextNode()) if (/\p{L}{2}/u.test(n.nodeValue!)) text += n.nodeValue!.replace(/\s+/g, ' ').slice(0, 400) + ' ';
  return text;
}
let told = '';
function look(again = false) {
  if (!document.body || !/^https?:$/.test(location.protocol)) return;
  let article = false;
  try { article = location.pathname !== '/' && isProbablyReaderable(document); } catch { /* odd markup */ }
  const seen = { article, lang: document.documentElement.lang.slice(0, 20), sample: sample() }, now = JSON.stringify(seen);
  if (now !== told || again) { told = now; ipcRenderer.send('page:seen', seen); }
}
let waiting = false;
const soon = (again = false) => { if (!waiting) { waiting = true; requestIdleCallback(() => { waiting = false; look(again); }, { timeout: 1500 }); } };

// The article, as a tree of plain elements. The browser checks it again: this side of it belongs to the page. ----------
const web = (v: string | null) => { try { return v ? new URL(v, document.baseURI).href : ''; } catch { return ''; } };
/** The widest picture on offer that is not much wider than a page. */
function best(srcset: string | null) {
  const all = (srcset ?? '').split(/,\s+/).map(s => s.trim().split(/\s+/)).filter(([u]) => u).map(([url, size = '1x']) => ({ url, size: parseFloat(size) * (size.endsWith('w') ? 1 : 1000) || 0 })).sort((a, b) => a.size - b.size);
  return (all.filter(p => p.size <= 2000).at(-1) ?? all[0])?.url ?? null;
}
const KEEP: Record<string, string[]> = { td: ['colspan', 'rowspan'], th: ['colspan', 'rowspan'], ol: ['start'] };
function bits(node: Node, depth = 0): Bit[] {
  const out: Bit[] = [], here = document.URL.replace(/#.*/, '') + '#';
  for (const n of node.childNodes) {
    if (n.nodeType === Node.TEXT_NODE) { if (n.nodeValue) out.push(n.nodeValue); continue; }
    if (!(n instanceof Element) || depth > 60) continue;
    const tag = n.localName, attrs: Record<string, string> = {}, get = (a: string) => n.getAttribute(a);
    if (/^(script|style|noscript|template|form|button|input|select|textarea|svg|object|embed|link|meta)$/.test(tag)) continue;
    if (tag === 'math') { out.push(n.getAttribute('alttext') ?? n.textContent ?? ''); continue; }
    if (/^(iframe|video|audio)$/.test(tag)) { // these play on their own page
      const at = web(get('src') ?? n.querySelector('source')?.getAttribute('src') ?? null);
      if (/^https?:/.test(at)) out.push(['p', {}, ['a', { href: at }, `${tag === 'audio' ? 'Sound' : tag === 'video' ? 'Video' : 'Embedded'} at ${new URL(at).host}`]]);
      continue;
    }
    for (const a of ['id', 'lang', 'dir', ...KEEP[tag] ?? []]) if (get(a)) attrs[a] = get(a)!;
    if (tag === 'a' && get('href')) { const to = web(get('href')); attrs.href = to.startsWith(here) ? to.slice(here.length - 1) : to; }
    if (tag === 'img') {
      const src = get('src'), set = best(get('srcset')) ?? best(n.parentElement?.querySelector('source')?.getAttribute('srcset') ?? null);
      attrs.src = web(!src || set && src.startsWith('data:') ? set : src); attrs.alt = get('alt') ?? '';
      for (const a of ['width', 'height']) if (/^\d+$/.test(get(a) ?? '')) attrs[a] = get(a)!;
      if (attrs.width && +attrs.width < 3) continue; // a counter, not a picture
    }
    out.push([tag, attrs, ...bits(n, depth + 1)]);
  }
  return out;
}
function article(): Article | null {
  const copy = document.cloneNode(true) as Document, shown = document.images;
  [...copy.images].forEach((img, i) => { // what the page has settled on, and loaded, is the right one of its many sizes
    const live = shown[i];
    if (live?.currentSrc && live.naturalWidth > 1) { img.src = live.currentSrc; img.removeAttribute('srcset'); img.setAttribute('width', String(live.naturalWidth)); img.setAttribute('height', String(live.naturalHeight)); }
  });
  const got = new Readability(copy, { serializer: e => e as unknown as string }).parse();
  if (!got?.content) return null;
  const body = bits(got.content as unknown as Node);
  return { url: document.URL, title: got.title || document.title, byline: got.byline ?? '', lang: got.lang || document.documentElement.lang, rtl: got.dir === 'rtl' || getComputedStyle(document.documentElement).direction === 'rtl', body };
}

if (process.isMainFrame) {
  addEventListener('DOMContentLoaded', () => soon());
  addEventListener('load', () => { soon(); setTimeout(soon, 2000); });
  ipcRenderer.on('page:look', () => { soon(true); setTimeout(soon, 1500); }); // the address changed without a page load: what belongs to it may still be on its way
  ipcRenderer.on('page:article', (_e, reply: string) => {
    let got: Article | null = null;
    try { got = article(); } catch { /* said below */ }
    ipcRenderer.send(reply, got);
  });
}
