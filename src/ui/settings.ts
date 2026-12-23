import type { Settings } from '../shared/settings.ts';
import type { Inner } from '../shared/types.ts';
import { OWN, act, button, h, line, store } from './dom.ts';
import { again } from './pages.ts';
import { pageSettings } from './page.ts';

type Choice = [value: any, label: string];
/** How the settings page makes its rows, for sections that are written elsewhere. */
export interface Rows {
  row(name: string, hint: string, control: Node): HTMLElement;
  flip(key: any, name: string, hint?: string): HTMLElement;
  pick(key: any, name: string, options: Choice[], hint?: string): HTMLElement;
}
const set = <K extends keyof Settings>(k: K, v: Settings[K]) => act('set', k, v);
const percents = (list: number[]) => list.map((n): Choice => [n, `${n}%`]);

/** Sections after the first ones. To add one: `SECTIONS.push(r => h('section', {}, h('h2', {}, 'Name'), r.flip(...)))`. The list on the left and the search find it by themselves. */
export const SECTIONS: ((r: Rows) => HTMLElement)[] = [
  r => h('section', {}, h('h2', {}, 'Pages'), r.pick('zoom', 'Size of pages', percents([75, 80, 90, 100, 110, 125, 150, 175, 200]), 'For sites you have not zoomed yourself.'),
    r.pick('font', 'Size of the text', [[13, 'Very small'], [14, 'Small'], [16, 'Usual'], [20, 'Large'], [24, 'Very large']], 'Where a page leaves it to you. In tabs opened from now on.'),
    r.pick('minFont', 'No text smaller than', [[0, 'Any size'], [10, '10 points'], [12, '12 points'], [14, '14 points'], [16, '16 points'], [18, '18 points']], 'In tabs opened from now on. A few pages will look crowded.'), languages(r), ...pageSettings(r.row, () => again())),
  r => { const box = h('section', {}, h('h2', {}, 'System')); void act('face:default').then((d: { can: boolean; is: boolean }) => box.append(r.row('Default browser', d.is ? 'Links from other programs open in Kudzu.' : d.can ? 'Links from other programs open in another browser.' : 'Run “npm run desktop” in Kudzu’s folder first: it puts Kudzu in the applications menu.',
    d.is ? h('span.fine', {}, 'It is Kudzu') : h('button', { disabled: !d.can, onclick: async () => { await act('face:makeDefault'); again(); } }, 'Make it Kudzu')))); return box; },
];
function languages(r: Rows) {
  const f = h('input', { type: 'text', value: store.state.settings.languages, placeholder: [...new Set(navigator.languages)].join(', '), 'aria-label': 'Languages, the best first', onchange: () => set('languages', f.value.trim()) }) as HTMLInputElement;
  return r.row('Languages', 'The best first, as en-US, de. Spelling is checked in them now; sites are told when Kudzu starts next.', f);
}
/** More rows about how it looks. */
export function looks(r: Rows): (Node | false)[] {
  const v = store.state.settings, home = h('input', { type: 'text', value: v.home, placeholder: 'The new tab page', 'aria-label': 'Home page', onchange: () => set('home', home.value.trim()) }) as HTMLInputElement;
  return [
    v.newTab === 'picture' && r.row('Its picture', 'JPEG or PNG. A copy is kept in the profile.', h('button', { onclick: (e: Event) => { e.preventDefault(); void act('face:choosePicture'); } }, 'Choose…')),
    v.newTab !== 'garden' && r.flip('tiles', 'The sites you go to most on a new tab'),
    v.offTiles.length > 0 && r.row('Sites taken off the list', v.offTiles.join(', '), h('button', { onclick: (e: Event) => { e.preventDefault(); void set('offTiles', []); } }, 'Bring them back')),
    r.pick('uiZoom', 'Size of the bar, the tabs and these pages', percents([80, 90, 100, 110, 125, 150])), r.flip('homeButton', 'Home button'), v.homeButton && r.row('Home page', 'An address, or nothing for the new tab page.', home)];
}
/** Searches of other sites by a word in front. */
export function searchWords(): HTMLElement {
  const list = store.state.settings.keywords, change = (i: number, key: 'key' | 'name' | 'url', value: string) => {
    const v = key === 'key' ? value.trim().toLowerCase().replace(/\s+/g, '') : value.trim(), bad = !v || key === 'url' && !(/^https?:\/\//.test(v) && v.includes('%s')) || key === 'key' && list.some((w, k) => k !== i && w.key === v);
    if (bad) again(); else void set('keywords', list.map((w, k) => k === i ? { ...w, [key]: v } : w));
  };
  const field = (i: number, key: 'key' | 'name' | 'url', label: string) => { const f = h('input', { type: 'text', value: list[i][key], 'aria-label': `${label} of ${list[i].name}`, spellcheck: 'false', onchange: () => change(i, key, f.value) }) as HTMLInputElement; return f; };
  return h('div.words', { 'data-set': 'Search words keywords site search' }, h('div.about', {}, h('b', {}, 'Search words'), h('small', {}, 'Type the word, a space, and what you look for: “w kudzu”. @tabs, @bookmarks and @history are always there. Right-click a search field on a page to add its site.')),
    ...list.map((w, i) => h('div.word', {}, field(i, 'key', 'Word'), field(i, 'name', 'Name'), field(i, 'url', 'Address'), button('close', `Remove ${w.name}`, () => set('keywords', list.filter((_, k) => k !== i)), { cls: 'x' }))),
    h('div.sources', {}, h('button', { onclick: () => act('face:addKeyword') }, 'Add one…')));
}

let query = '';
const ROOMS: [Inner, string][] = [['sites', 'Sites'], ['shortcuts', 'Keyboard shortcuts'], ['passwords', 'Passwords'], ['extensions', 'Extensions']];
/** A list of the sections beside them, and a search across all rows, whoever wrote them. */
export function laidOut(page: HTMLElement): HTMLElement {
  const sections = [...page.querySelectorAll<HTMLElement>(':scope > section')], tail = [...page.children].filter(e => e.tagName !== 'SECTION' && e.tagName !== 'HEADER');
  const none = h('p.fine', { hidden: true, role: 'status' }, 'No setting has those words.');
  const nav = h('nav.contents', { 'aria-label': 'Sections' }, ...sections.map(s => h('button', { onclick: () => { s.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); } }, s.querySelector('h2')!.textContent)),
    h('hr'), ...ROOMS.map(([to, name]) => h('button', { onclick: () => act('inner', to) }, line(OWN[to]!), name)));
  const sift = () => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    let any = false;
    for (const [i, s] of sections.entries()) {
      const title = s.querySelector('h2')!.textContent!.toLowerCase();
      let here = false;
      for (const e of s.children) if (e.tagName !== 'H2') { const text = `${title} ${e.textContent} ${(e as HTMLElement).dataset.set ?? ''} ${[...e.querySelectorAll('[aria-label]')].map(x => x.getAttribute('aria-label')).join(' ')}`.toLowerCase(), fits = words.every(w => text.includes(w)); (e as HTMLElement).hidden = !fits; here ||= fits; }
      s.hidden = !here && words.length > 0; (nav.children[i] as HTMLElement).classList.toggle('dim', s.hidden); any ||= here;
    }
    none.hidden = any;
    for (const e of tail) (e as HTMLElement).hidden = words.length > 0;
  };
  const field = h('input', { type: 'search', value: query, placeholder: 'Search settings', 'aria-label': 'Search settings', oninput: () => { query = field.value; page.scrollTop = 0; sift(); } }) as HTMLInputElement;
  page.querySelector('.actions')!.append(field);
  page.classList.add('settings');
  page.append(nav, h('div.sections', {}, ...sections, none, ...tail));
  // Rows may come a moment later, when something had to be looked up.
  const late = new MutationObserver(sift); for (const s of sections) late.observe(s, { childList: true });
  page.addEventListener('scroll', () => { const y = page.getBoundingClientRect().top + 130, at = page.scrollTop + page.clientHeight >= page.scrollHeight - 4 ? sections.length - 1 : sections.findLastIndex(s => !s.hidden && s.getBoundingClientRect().top < y); sections.forEach((_, i) => nav.children[i].classList.toggle('on', i === Math.max(0, at))); }, { passive: true });
  nav.children[0]?.classList.add('on');
  sift();
  return page;
}
export const freshSettings = () => { query = ''; };
