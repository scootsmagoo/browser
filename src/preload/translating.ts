// Puts a translation in the place of a page's words. Part of page.ts: in the isolated world, main frame only.
// Only words are changed: the page keeps its own elements, and nothing the translator says is ever read as markup.
import { ipcRenderer } from 'electron';

const LEAVE = 'script,style,noscript,template,textarea,select,code,pre,kbd,samp,var,svg,math,canvas,iframe,object,video,audio,[translate=no],.notranslate,[contenteditable]:not([contenteditable=false])';
const NAMES = ['placeholder', 'title', 'alt', 'aria-label'];
const words = (s: string) => /\p{L}/u.test(s) && !/^\s*(https?:\/\/\S+|\S+@\S+)\s*$/.test(s);
interface Unit { parent: Node; nodes: Node[]; inner: Map<string, Element>; text: string; marked: boolean; lead: string; tail: string; seen: Map<Text, string>; box: Element | null; attr?: string }
interface Change { parent: Node; order: Node[]; texts: Map<Text, { was: string; now: string }>; made: Text[] }

class Translation {
  run: number; to: string;
  near = new Set<Unit>(); rest = new Set<Unit>(); out = new Map<number, { batch: Unit[]; near: boolean }>(); next = 1; far = 0;
  changes: Change[] = []; attrs: { el: Element; name: string; was: string; now: string }[] = []; named = new WeakMap<Element, Record<string, string>>();
  now = new WeakMap<Text, { was: string; now: string }>(); tries = new WeakMap<Node, number>();
  boxes = new Map<Element, Set<Unit>>(); cache = new Map<string, string>();
  roots: (Document | ShadowRoot)[] = []; stale = new Set<Node>(); timer = 0; told = ''; started = false;
  watch = new MutationObserver(all => this.changed(all));
  sight = new IntersectionObserver(all => { for (const e of all) if (e.isIntersecting) for (const u of this.boxes.get(e.target) ?? []) if (this.rest.delete(u)) this.near.add(u); this.started = true; this.pump(); }, { rootMargin: '60% 0px' });

  constructor(run: number, to: string) {
    this.run = run; this.to = to;
    this.root(document); if (document.body) this.collect(document.body);
    setTimeout(() => { this.started = true; this.pump(); }, 400); // a page out of sight is never told what is in view
  }
  root(r: Document | ShadowRoot) { if (!this.roots.includes(r)) { this.roots.push(r); this.watch.observe(r, { childList: true, characterData: true, subtree: true }); } }

  // Finding the words ----------------------------------------------------------------------------------------------------
  collect(e: Element | ShadowRoot) {
    if (e instanceof Element) {
      if (e.matches(LEAVE) || e !== document.body && e.getAttribute('lang')?.toLowerCase().split('-')[0] === this.to.split('-')[0]) return;
      this.names(e);
      if (e.shadowRoot) { this.root(e.shadowRoot); this.collect(e.shadowRoot); }
    }
    let line: Node[] = [];
    const end = () => { if (line.some(n => words(n.textContent ?? ''))) this.add(e, line); line = []; };
    for (const n of e.childNodes) {
      if (n instanceof Text) line.push(n);
      else if (n instanceof Element) {
        if (this.inline(n)) { line.push(n); this.inside(n); } else { end(); if (n.localName !== 'br') this.collect(n); }
      }
    }
    end();
  }
  inline(e: Element): boolean {
    if (e.localName === 'br') return false;
    if (e.matches(LEAVE)) return true;
    const { display } = getComputedStyle(e);
    return !e.shadowRoot && (display === 'inline' || display === 'contents' || display === 'none' && /^(span|a|b|i|em|strong|small|sup|sub)$/.test(e.localName)) && [...e.children].every(c => this.inline(c));
  }
  inside(e: Element) { if (!e.matches(LEAVE)) { this.names(e); for (const c of e.children) this.inside(c); } }
  names(e: Element) {
    // What a button says is its value, which a named submit button also sends: that one is left.
    for (const name of e.localName === 'input' && /^(submit|button|reset)$/.test((e as HTMLInputElement).type) && !(e as HTMLInputElement).name ? [...NAMES, 'value'] : NAMES) {
      const text = e.getAttribute(name);
      if (text && words(text) && this.named.get(e)?.[name] !== text) this.queue({ parent: e, nodes: [], inner: new Map(), text: text.trim(), marked: false, lead: '', tail: '', seen: new Map(), box: e, attr: name });
    }
  }
  add(parent: Node, nodes: Node[]) {
    while (nodes[0] instanceof Text && !nodes[0].data.trim()) nodes.shift();
    const inner = new Map<string, Element>(), seen = new Map<Text, string>(), lines = getComputedStyle(parent instanceof ShadowRoot ? parent.host : parent as Element).whiteSpaceCollapse.startsWith('preserve');
    let fresh = false, only = true;
    const escape = (s: string) => { const t = s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); if (!lines || !/\n/.test(t)) return t; only = false; return t.replace(/\n/g, '<img id="0">'); };
    const write = (n: Node): string => {
      if (n instanceof Text) {
        const done = this.now.get(n);
        seen.set(n, n.data);
        if (done?.now === n.data) return escape(done.was); // from what the page said, not from what was made of it
        if (words(n.data)) fresh = true;
        return escape(n.data);
      }
      if (!(n instanceof Element)) return '';
      only = false;
      const id = String(inner.size + 1);
      inner.set(id, n);
      const said = n.textContent ?? '';
      if (n.matches(LEAVE)) return words(said) && said.length < 100 && !n.matches('script,style,svg,textarea,select,noscript') ? `<b id="${id}">${escape(said)}</b>` : `<img id="${id}">`; // read for the sense, and left as it is
      return !words(said) ? `<img id="${id}">` : `<b id="${id}">${[...n.childNodes].map(write).join('')}</b>`;
    };
    const all = nodes.map(write).join('').replace(/\s+/g, ' ');
    if (!fresh || all.length > 20_000) return;
    const text = only ? all.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&') : all;
    this.queue({ parent, nodes, inner, text: text.trim(), marked: !only, lead: /^\s/.test(text) ? ' ' : '', tail: /\s$/.test(text) ? ' ' : '', seen, box: parent instanceof ShadowRoot ? parent.host : parent as Element });
  }
  queue(u: Unit) {
    const had = this.cache.get((u.marked ? '<' : '') + u.text);
    if (had !== undefined) return this.apply(u, had);
    this.rest.add(u);
    if (!u.box) return;
    let units = this.boxes.get(u.box);
    if (!units) { this.boxes.set(u.box, units = new Set()); }
    units.add(u);
    this.sight.unobserve(u.box); this.sight.observe(u.box); // says again whether it is in view
  }

  // Asking for them -------------------------------------------------------------------------------------------------------
  pump() {
    if (!this.started) return;
    while (this.out.size < 2) {
      const near = this.near.size > 0, from = near ? this.near : this.rest, batch: Unit[] = [];
      if (!from.size || !near && this.far > 60_000) break; // very long pages are done as they are scrolled
      let size = 0;
      for (const u of from) {
        if (batch.length && size + u.text.length > 1200 || batch.length >= 24) break;
        from.delete(u);
        this.boxes.get(u.box!)?.delete(u);
        if (u.parent.isConnected) { batch.push(u); size += u.text.length; }
      }
      if (!batch.length) continue;
      if (!near) this.far += size;
      const id = this.next++;
      this.out.set(id, { batch, near });
      ipcRenderer.send('page:translate', { run: this.run, id, texts: batch.map(u => ({ text: u.text, marked: u.marked })) });
    }
    const state = this.near.size || [...this.out.values()].some(o => o.near) ? 'working' : 'done';
    if (state !== this.told) { this.told = state; ipcRenderer.send('page:translating', { run: this.run, state }); }
  }
  answer(id: number, texts: (string | null)[]) {
    const batch = this.out.get(id)?.batch;
    if (!batch) return;
    this.out.delete(id);
    batch.forEach((u, i) => {
      const got = texts[i];
      if (typeof got !== 'string' || !got) return;
      if (this.cache.size < 5000) this.cache.set((u.marked ? '<' : '') + u.text, got);
      this.apply(u, got);
    });
    this.pump();
  }

  // Putting them in place ----------------------------------------------------------------------------------------------------
  apply(u: Unit, got: string) {
    if (u.attr) {
      const el = u.parent as Element, was = el.getAttribute(u.attr);
      if (was?.trim() === u.text) { el.setAttribute(u.attr, got); this.attrs.push({ el, name: u.attr, was: was!, now: got }); this.named.set(el, { ...this.named.get(el), [u.attr]: got }); }
      return;
    }
    this.changed(this.watch.takeRecords());
    if (!u.parent.isConnected || u.nodes.some(n => n.parentNode !== u.parent) || [...u.seen].some(([t, s]) => t.data !== s)) return void this.again(u.parent); // the page has moved on
    this.fill(u, u.parent, u.nodes, u.marked ? parse(got) : [got], u.lead, u.tail);
    this.watch.takeRecords();
  }
  fill(u: Unit, parent: Node, nodes: Node[], out: Out[], lead: string, tail: string) {
    const own = nodes.filter((n): n is Element => n instanceof Element), texts = nodes.filter((n): n is Text => n instanceof Text), used = new Set<Node>();
    // What it comes to: words, and this parent's own elements, each once.
    const line: (string | { e: Element; in: Out[] })[] = [];
    const say = (s: string) => { if (typeof line.at(-1) === 'string') line[line.length - 1] += s; else if (s) line.push(s); };
    for (const o of out) {
      if (typeof o === 'string') { say(o); continue; }
      const e = u.inner.get(o.id);
      if (e && own.includes(e) && !used.has(e)) { used.add(e); line.push({ e, in: o.in }); } else say(plain(o.in));
    }
    own.forEach((e, i) => { // one the translator lost stays behind the one it stood behind
      if (used.has(e)) return;
      const before = own[i - 1], at = before ? line.findIndex(x => typeof x !== 'string' && x.e === before) + 1 : 0;
      line.splice(at, 0, { e, in: [] }); used.add(e);
    });
    if (lead) { if (typeof line[0] === 'string') line[0] = lead + line[0].trimStart(); else line.unshift(lead); }
    if (tail) { const last = line.at(-1); if (typeof last === 'string') line[line.length - 1] = last.trimEnd() + tail; else line.push(tail); }
    const change: Change = { parent, order: nodes, texts: new Map(), made: [] }, set = (t: Text, s: string) => {
      const was = this.now.get(t)?.now === t.data ? this.now.get(t)!.was : t.data;
      change.texts.set(t, { was, now: s }); this.now.set(t, { was, now: s });
      if (t.data !== s) t.data = s;
    };
    // The page's own text nodes are used again, each where it stood if that can be, so that a page that keeps hold of them does not notice.
    const free = new Set(texts), order: Node[] = [];
    line.forEach((x, i) => {
      if (typeof x !== 'string') { order.push(x.e); return; }
      const next = line[i + 1], last = line[i - 1], by = (e: Element | undefined, side: 'previousSibling' | 'nextSibling') => { const n = e?.[side]; return n instanceof Text && free.has(n) ? n : null; };
      let t = by(typeof next === 'object' ? next.e : undefined, 'previousSibling') ?? by(typeof last === 'object' ? last.e : undefined, 'nextSibling') ?? [...free][0];
      if (t) free.delete(t); else { t = document.createTextNode(''); change.made.push(t); }
      set(t, x); order.push(t);
    });
    for (const t of free) set(t, '');
    const kept = nodes.filter(n => order.includes(n)), after = nodes.at(-1)!.nextSibling;
    if (change.made.length || kept.some((n, i) => n !== order[i])) {
      let next: Node | null = after;
      for (const n of [...order].reverse()) { if (n.nextSibling !== next || n.parentNode !== parent) parent.insertBefore(n, next); next = n; }
    }
    this.changes.push(change);
    for (const x of line) if (typeof x !== 'string' && !x.e.matches(LEAVE) && words(x.e.textContent ?? '')) this.fill(u, x.e, [...x.e.childNodes].filter(n => n instanceof Text || n instanceof Element), x.in, '', '');
  }

  // What the page adds later -----------------------------------------------------------------------------------------------
  changed(all: MutationRecord[]) {
    for (const r of all) {
      if (r.type === 'characterData') { if (this.now.get(r.target as Text)?.now !== (r.target as Text).data && r.target.parentNode) this.again(r.target.parentNode); }
      else for (const n of r.addedNodes) if (n instanceof Element || n instanceof Text && words(n.data) && this.now.get(n)?.now !== n.data) this.again(n instanceof Element ? n : r.target);
    }
  }
  again(n: Node) {
    const tries = this.tries.get(n) ?? 0;
    if (tries > 30) return; // a clock, or a page that puts its own words back
    this.tries.set(n, tries + 1); this.stale.add(n);
    this.timer ||= window.setTimeout(() => { this.timer = 0; const all = [...this.stale]; this.stale.clear(); this.recollect(all); }, 250);
  }
  recollect(all: Node[]) {
    const from = new Set<Element | ShadowRoot>();
    for (const n of all) {
      let e: Node | null = n;
      while (e instanceof Element && e !== document.body && this.inline(e)) e = e.parentNode; // a sentence is translated whole
      if ((e instanceof Element || e instanceof ShadowRoot) && e.isConnected && !(e instanceof Element ? e : e.host).closest(LEAVE)) from.add(e);
    }
    for (const e of from) if (![...from].some(o => o !== e && o.contains(e))) this.collect(e);
    this.pump();
  }
  /** Everything as the page had it, save what the page itself has changed since. */
  undo() {
    this.watch.disconnect(); this.sight.disconnect(); clearTimeout(this.timer);
    for (const c of this.changes.reverse()) {
      for (const [t, { was, now }] of c.texts) if (t.data === now && t.data !== was && !c.made.includes(t)) t.data = was;
      for (const t of c.made) t.remove();
      if (c.order.every(n => n.parentNode === c.parent) && c.order.some((n, i) => i > 0 && !(c.order[i - 1].compareDocumentPosition(n) & Node.DOCUMENT_POSITION_FOLLOWING))) {
        const mark = document.createComment('');
        c.parent.insertBefore(mark, c.order.reduce((a, b) => a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_PRECEDING ? b : a));
        for (const n of c.order) c.parent.insertBefore(n, mark);
        mark.remove();
      }
    }
    for (const a of this.attrs.reverse()) if (a.el.getAttribute(a.name) === a.now) a.el.setAttribute(a.name, a.was);
  }
  /** Let something read the page's own words. Nothing is drawn in between. */
  own<T>(fn: () => T): T {
    const texts = this.changes.flatMap(c => [...c.texts]).filter(([t, x]) => t.data === x.now);
    this.changed(this.watch.takeRecords());
    for (const [t] of texts) t.data = this.now.get(t)!.was;
    try { return fn(); } finally { for (const [t] of texts) t.data = this.now.get(t)!.now; this.watch.takeRecords(); }
  }
}

type Out = string | { id: string; in: Out[] };
const plain = (out: Out[]): string => out.map(o => typeof o === 'string' ? o : plain(o.in)).join('');
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };
/** The translator gives back the marks it was given, and nothing else is understood here. */
export function parse(text: string): Out[] {
  const top: Out[] = [], open: { id: string; in: Out[] }[] = [];
  for (const [, tag, id, word] of text.matchAll(/(<\/b>|<(?:b|img) id="(\d+)"\s*\/?>)|([^<]+|<)/g)) {
    const into = open.at(-1)?.in ?? top;
    if (word !== undefined) into.push(word.replace(/&(#\d+|#x[0-9a-f]+|\w+);/gi, (all, e: string) => e[0] === '#' ? String.fromCodePoint(Math.min(0x10ffff, /x/i.test(e[1]) ? parseInt(e.slice(2), 16) : +e.slice(1))) : ENTITIES[e] ?? all));
    else if (tag === '</b>') open.pop();
    else if (id === '0') into.push('\n'); // a line ends here, in text that shows them
    else { const e = { id, in: [] }; into.push(e); if (tag.startsWith('<b')) open.push(e); }
  }
  return top;
}

let now: Translation | null = null;
export const ownWords = <T>(fn: () => T): T => now ? now.own(fn) : fn();
if (process.isMainFrame) {
  ipcRenderer.on('translate', (_e, run: number, to: string) => { now?.undo(); now = new Translation(run, to); });
  ipcRenderer.on('translated', (_e, run: number, id: number, texts: (string | null)[]) => { if (now?.run === run) now.answer(id, texts); });
  ipcRenderer.on('translate-undo', () => { now?.undo(); now = null; });
}
