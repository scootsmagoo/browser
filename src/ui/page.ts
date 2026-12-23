import type { Current } from '../shared/types.ts';
import type { Settings } from '../shared/settings.ts';
import type { Look } from '../shared/reader.ts';
import { qr } from '../shared/qr.ts';
import { $, act, button, bytes, h, line, s, store } from './dom.ts';
import { toggle } from './pages.ts';

const NAMES = new Intl.DisplayNames(undefined, { type: 'language', fallback: 'code' }), name = (code: string) => { try { return NAMES.of(code) ?? code; } catch { return code; } };
/** Those the translator knows; kept beside the list in main/translate.ts. */
const CODES = 'af ar be bg bn bs ca cs da de el en es et eu fa fi fr gl gu he hi hr hu id is it ja kn ko lt lv ml mr ms nb nl pl pt ro ru sk sl sq sr sv ta te th tl tr ug uk ur vi zh-Hans zh-Hant'.split(' ');
const over = (id: string) => ({ 'aria-expanded': String(store.state.overlay === id), onclick: () => act('overlay', store.state.overlay === id ? null : id) });
const said = (e: unknown) => (e as Error).message.replace(/^Error invoking.*?Error: /, '');

// Reading aloud: with the voices the system has, spoken from here, so that it goes on while other tabs are looked at. ----------
let aloud: { id: number; url: string; lang: string; parts: string[]; at: number; on: boolean; none: boolean } | null = null, unasked: SpeechSynthesisUtterance | null = null;
const voiceFor = async (lang: string) => {
  let all = speechSynthesis.getVoices();
  if (!all.length) { await new Promise(r => { speechSynthesis.addEventListener('voiceschanged', r, { once: true }); setTimeout(r, 3000); }); all = speechSynthesis.getVoices(); }
  const is = (v: SpeechSynthesisVoice, want: string) => v.lang.toLowerCase() === want.toLowerCase() || v.lang.toLowerCase().startsWith(want.toLowerCase() + '-'), base = lang.split('-')[0], rank = (v: SpeechSynthesisVoice) => (v.default ? -2 : 0) + (navigator.languages.some(l => is(v, l)) ? -1 : 0) + v.lang.length / 100;
  // One engine has a hundred whispering and croaking variants of each; they have a plus in their name.
  return all.filter(v => !v.name.includes('+') && [base, ...{ zh: ['cmn'], nb: ['no'] }[base] ?? []].some(l => is(v, l))).sort((a, b) => rank(a) - rank(b))[0];
};
const hush = () => { if (aloud?.on) { aloud.on = false; unasked = null; speechSynthesis.cancel(); } };
async function speak(id: number) {
  const url = store.state.current?.url ?? '';
  if (aloud?.id !== id || aloud.url !== url || aloud.at >= aloud.parts.length) { hush(); const got: { lang: string; parts: string[] } | null = await act('page:words'); if (!got?.parts.length) return; aloud = { id, url, ...got, at: 0, on: false, none: false }; }
  const a = aloud; a.on = true; a.none = false; again();
  const voice = await voiceFor(a.lang);
  if (aloud !== a || !a.on) return;
  if (!voice) { a.on = false; a.none = true; return again(); }
  const next = () => {
    if (aloud !== a || !a.on) return;
    if (a.at >= a.parts.length) { a.on = false; return again(); }
    const u = unasked = new SpeechSynthesisUtterance(a.parts[a.at]); // held, or it may be collected before it has ended
    u.voice = voice; u.lang = voice.lang; u.onend = () => { if (unasked === u) { a.at++; next(); } }; u.onerror = () => { if (unasked === u) { a.on = false; again(); } };
    speechSynthesis.speak(u);
  };
  next();
}
function aloudButton(c: Current) {
  const a = aloud?.id === c.id && aloud.url === c.url ? aloud : null, on = !!a?.on;
  return a?.none ? h('button.chip.failed.aloud', { title: 'This computer has no voice for it. The packages speech-dispatcher and espeak-ng have some.', onclick: () => void speak(c.id) }, `No voice for ${name(a.lang)}`)
    : button('loud', on ? 'Stop reading aloud' : a?.at && a.at < a.parts.length ? 'Read on aloud' : 'Read aloud', () => { if (on) { hush(); again(); } else void speak(c.id); }, { cls: 'aloud' + (on ? '.reading' : ''), 'aria-pressed': String(on) });
}
const again = () => { const c = store.state.current; if (c?.page.reading) document.querySelector('#address .aloud')?.replaceWith(aloudButton(c)); };
/** The article that is being read has been closed, or left. */
export function stillThere(c: Current | null) { if (aloud?.on && (aloud.id === c?.id ? aloud.url !== c.url || !c.page.reading : !store.state.tabs.some(t => t.id === aloud!.id && t.url === aloud!.url))) hush(); }

/** In the address bar: only what this page can do. */
export function pageTools(c: Current): Node[] {
  const { page: p } = c, t = p.translated, out: Node[] = [];
  live?.(c);
  if (t) out.push(h('button.chip.tongue' + (t.error ? '.failed' : t.step === 'done' ? '.done' : ''), { title: t.error ?? `From ${name(t.from)} to ${name(t.to)}, on this computer`, ...over('translate') }, line('tongue'),
    t.error ? 'Not translated' : t.step === 'fetching' ? `Fetching, ${Math.round(t.part * 100)}%` : t.step === 'working' ? 'Translating' : `From ${name(t.from)}`));
  else if (p.offer && p.language) out.push(h('button.chip.tongue', { title: `Translate from ${name(p.language)}`, ...over('translate') }, line('tongue'), name(p.language)));
  if (p.reading) out.push(aloudButton(c));
  if (p.reading) out.push(button('letters', 'Typeface, size and paper', () => {}, over('reader')));
  if (p.article || p.reading) out.push(button('book', p.reading ? 'Back to the page itself (F9)' : 'Reader view (F9)', () => act('page:read'), { cls: p.reading ? 'reading' : '', 'aria-pressed': String(p.reading) }));
  return out;
}

const choice = <T extends string>(label: string, now: T, all: [T, string][], fn: (v: T) => void) => h('div.choice', { role: 'group', 'aria-label': label }, h('span', {}, label), h('div.of', {}, ...all.map(([v, text]) => h('button', { 'aria-pressed': String(v === now), onclick: () => fn(v) }, text))));
export const pagePanels: Record<string, (c: Current) => HTMLElement | null> = {
  reader: c => {
    const { reader: r } = store.state.settings, look = (o: Partial<Look>) => act('page:look', o);
    return !c.page.reading ? null : h('div.panel', {}, h('h1', {}, 'Reader'),
      choice('Letters', r.face, [['serif', 'Serif'], ['sans', 'Sans']], face => look({ face })),
      h('div.choice', { role: 'group', 'aria-label': 'Size' }, h('span', {}, 'Size'), h('div.of', {}, h('button', { title: 'Smaller (Ctrl+-)', 'aria-label': 'Smaller', onclick: () => look({ size: r.size - 1 }) }, 'A−'), h('output', {}, String(r.size)), h('button', { title: 'Larger (Ctrl+Plus)', 'aria-label': 'Larger', onclick: () => look({ size: r.size + 1 }) }, 'A+'))),
      choice('Lines', r.width, [['narrow', 'Short'], ['medium', 'Medium'], ['wide', 'Long']], width => look({ width })),
      choice('Paper', r.paper, [['kudzu', 'Like Kudzu'], ['light', 'Light'], ['sepia', 'Sepia'], ['dark', 'Dark']], paper => look({ paper })));
  },
};

let live: ((c: Current) => void) | null = null;
export const pageForms: Record<string, (c: Current | null) => HTMLElement | null> = {
  translate: c => {
    if (!c?.site) return null;
    const pick = (label: string, now: string, first?: string) => h('select', { 'aria-label': label, onchange: () => void draw() }, first && h('option', { value: '' }, first), ...CODES.map(code => ({ code, text: name(code) })).sort((a, b) => a.text.localeCompare(b.text)).map(o => h('option', { value: o.code, selected: o.code === now }, o.text))) as HTMLSelectElement;
    const { page: p } = c, from = pick('From', p.translated?.from ?? p.language ?? '', CODES.includes(p.language ?? '') || p.translated ? undefined : 'Choose a language'), to = pick('To', p.translated?.to ?? p.target), body = h('div.rest'), id = c.id;
    let now = c, asked = 0, drawn = '';
    const draw = async () => {
      const n = ++asked, t = now.page.translated, same = t && t.from === from.value && t.to === to.value, need: string[] = t && same && !t.error ? [] : await act('page:needs', from.value, to.value);
      if (n !== asked || !body.isConnected && n > 1) return;
      const state = JSON.stringify([from.value, to.value, need, same && t.step, same && t.error]), bar = body.querySelector('progress');
      if (state === drawn) { if (bar && t) bar.value = t.part; return; }
      drawn = state;
      const { settings } = store.state, one = name(from.value), models = need.filter(m => m !== 'engine').length, flip = (label: string, on: boolean, what: string, turned = false) => h('label.check', {}, h('b', {}, label), toggle(on, label, v => act(what, from.value, turned ? !v : v)));
      const go = (yes: boolean) => () => act('page:translate', from.value, to.value, yes);
      const kids = same && !t.error
        ? t.step === 'fetching' ? [h('p', {}, 'Fetching from Mozilla. It is kept for next time.'), h('progress', { max: 1, value: t.part, 'aria-label': 'Fetched' }), h('button', { onclick: () => act('page:original') }, 'Stop')] : [h('button.main', { onclick: () => { void act('page:original'); void act('overlay', null); } }, 'Show the original')]
        : [same && t.error && h('p.error', { role: 'alert' }, t.error),
          need.length > 0 && h('p', {}, `Kudzu translates on this computer: what you read is not sent anywhere. For this it first needs ${models ? `${models === 2 ? 'two language models' : 'a language model'} from Mozilla, ${models === 2 ? '30 to 70' : '15 to 50'} MB` : 'the translator from Mozilla, 1.3 MB'}.${store.state.win.private ? ' From a private window it is not kept.' : ''}`),
          h('button.main', { disabled: !from.value || from.value === to.value, onclick: go(need.length > 0) }, need.length ? 'Fetch and translate' : 'Translate')];
      body.replaceChildren(...kids.filter(k => !!k), ...(from.value && !store.state.win.private ? [flip(`Always translate ${one}`, settings.translateAlways.includes(from.value), 'page:always'), flip(`Offer to translate ${one}`, !settings.translateNever.includes(from.value), 'page:never', true)] : []));
    };
    live = next => { if (next.id !== id || !body.isConnected) { if (asked > 0) live = null; return; } now = next; void draw(); };
    void draw();
    queueMicrotask(() => from.focus());
    return h('div.panel.translate', { role: 'dialog', 'aria-label': 'Translate this page' }, h('h1', {}, 'Translate this page'), h('label', {}, 'From', from), h('label', {}, 'To', to), body);
  },
  snap: c => {
    if (!c || c.inner || c.error) return null;
    const g = $('ground').getBoundingClientRect(), box = h('div.area', { hidden: true }, h('span')), note = h('span', { role: 'status' }, 'Drag over what you want, or take');
    const take = async (what: string, area?: object) => { all.classList.add('busy'); note.textContent = 'One moment'; try { if (await act('page:picture', what, area) === null) { all.classList.remove('busy'); note.textContent = 'Drag over what you want, or take'; } } catch (e) { all.classList.remove('busy'); note.textContent = said(e); } };
    let from: { x: number; y: number } | null = null, area = { x: 0, y: 0, width: 0, height: 0 };
    const at = (e: PointerEvent) => ({ x: Math.max(0, Math.min(g.width, e.clientX - g.x)), y: Math.max(0, Math.min(g.height, e.clientY - g.y)) });
    const all = h('div.snap', { style: { left: `${g.x}px`, top: `${g.y}px`, width: `${g.width}px`, height: `${g.height}px` },
      onpointerdown: (e: PointerEvent) => { if (e.button !== 0 || (e.target as Element).closest('.strip')) return; from = at(e); all.setPointerCapture(e.pointerId); },
      onpointermove: (e: PointerEvent) => {
        if (!from) return;
        const to = at(e); area = { x: Math.min(from.x, to.x), y: Math.min(from.y, to.y), width: Math.abs(to.x - from.x), height: Math.abs(to.y - from.y) };
        box.hidden = false; all.classList.add('drawn'); Object.assign(box.style, { left: `${area.x}px`, top: `${area.y}px`, width: `${area.width}px`, height: `${area.height}px` }); box.firstElementChild!.textContent = `${Math.round(area.width)} × ${Math.round(area.height)}`;
      },
      onpointerup: () => { if (!from) return; from = null; if (area.width > 4 && area.height > 4) void take('area', area); else { box.hidden = true; all.classList.remove('drawn'); } } },
      box, h('div.strip', { role: 'toolbar', 'aria-label': 'Take a picture' }, note, h('button', { onclick: () => take('seen') }, 'What is in view'), h('button', { onclick: () => take('whole') }, 'The whole page'), button('close', 'Cancel (Esc)', () => act('overlay', null))));
    queueMicrotask(() => all.querySelector('button')?.focus());
    return all;
  },
  picture: () => {
    const view = h('div.shot'), size = h('p.fine'), done = h('p.fine', { role: 'status' }), pair = h('div.pair');
    void act('page:shot').then((p: { width: number; height: number; bytes: number; image: string | null } | null) => {
      if (!p) return act('overlay', null);
      if (p.image) view.append(h('img', { src: p.image, alt: 'The picture' }));
      size.textContent = `${p.width} × ${p.height}, ${bytes(p.bytes)}`;
    });
    const save = h('button.main', { onclick: async () => { try { const path: string | null = await act('page:savePicture'); if (path) { done.textContent = `Saved as ${path.split('/').pop()}.`; save.replaceWith(h('button', { onclick: () => act('page:showPicture') }, 'Show in folder')); } } catch (e) { done.textContent = said(e); } } }, 'Save');
    pair.append(save, h('button', { onclick: async () => { try { done.textContent = await act('page:copyPicture') ? 'Copied.' : 'It could not be copied.'; } catch (e) { done.textContent = said(e); } } }, 'Copy'), h('button', { onclick: () => act('overlay', 'snap') }, 'Take another'));
    queueMicrotask(() => save.focus());
    return h('div.panel.wide', { role: 'dialog', 'aria-label': 'Picture of the page' }, h('h1', {}, 'Picture'), view, size, pair, done);
  },
  qr: c => {
    if (!c?.site) return null;
    const code = qr(c.url), n = code?.length ?? 0, put = h('button', { onclick: async () => { await navigator.clipboard.writeText(c.url); put.textContent = 'Copied'; } }, 'Copy the address');
    queueMicrotask(() => put.focus());
    return h('div.panel.qr', { role: 'dialog', 'aria-label': 'QR code of the address' }, h('h1', {}, 'Open it on your phone'), code ? s('svg', { viewBox: `-4 -4 ${n + 8} ${n + 8}`, role: 'img', 'aria-label': 'QR code', 'shape-rendering': 'crispEdges' }, s('path', { d: code.flatMap((row, y) => row.map((on, x) => on ? `M${x} ${y}h1v1h-1Z` : '')).join('') })) as unknown as Node : h('p', {}, 'This address is too long for a QR code.'), h('p.fine', {}, c.url.slice(0, 400)), put);
  },
};

export function pageSettings(row: (name: string, hint: string, control: Node) => HTMLElement, again: () => void): HTMLElement[] {
  const v = store.state.settings, set = <K extends keyof Settings>(k: K, x: Settings[K]) => act('set', k, x), flip = (k: 'translate' | 'darkPages', label: string, hint: string) => row(label, hint, toggle(v[k], label, on => set(k, on)));
  const to = h('select', { 'aria-label': 'Translate into', onchange: () => set('translateTo', to.value) }, h('option', { value: '' }, 'The system’s language'), ...CODES.map(code => ({ code, text: name(code) })).sort((a, b) => a.text.localeCompare(b.text)).map(o => h('option', { value: o.code, selected: o.code === v.translateTo }, o.text))) as HTMLSelectElement;
  const models = h('div.models'), list = (label: string, codes: string[], what: string) => codes.length > 0 && row(label, '', h('span.pair', {}, ...codes.map(c => h('button', { title: `Take ${name(c)} off the list`, onclick: () => act(what, c, false) }, name(c), ' ×'))));
  void act('page:models').then((all: { name: string; from: string; to: string }[]) => models.replaceChildren(...all.map(m => row(`${name(m.from)} to ${name(m.to)}`, 'On this computer', h('button', { onclick: async () => { await act('page:removeModel', m.name); again(); } }, 'Remove')))));
  return [flip('darkPages', 'Darken light pages', 'Those with a dark theme of their own use that. One site can be set apart in the menu.'),
    flip('translate', 'Offer to translate', 'For pages in a language that is not yours. It is done on this computer, once a language has been fetched.'), row('Translate into', '', to), list('Always translate', v.translateAlways, 'page:always') || h('span', { hidden: true }), list('Never offer for', v.translateNever, 'page:never') || h('span', { hidden: true }), models];
}
