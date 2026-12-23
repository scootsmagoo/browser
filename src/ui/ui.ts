import type { Current, SiteInfo, State } from '../shared/types.ts';
import { $, BLOOM, OWN, act, ago, bare, button, h, icon, keyed, line, link, mark, onState, onTell, plural, stale, store } from './dom.ts';
import { beside } from './ext.ts';
import { Garden } from './garden.ts';
import { askDefault, barChips, barLink, homeButton, plainStart } from './face.ts';
import { addressText } from './finder.ts';
import { marks } from './marks.ts';
import { pageTools, stillThere } from './page.ts';
import { innerPage } from './pages.ts';
import { over, seedFinder } from './panels.ts';
import { foreignDrag, menuGone, renameGroup, sidebar, wireSidebar } from './sidebar.ts';
import { halves, wireHalves } from './split.ts';

// The bar ---------------------------------------------------------------------------------------------------------------
const toggle = (name: string) => act('overlay', store.state.overlay === name ? null : name);
function held(by: -1 | 1) { // hold or right-click Back and Forward to see where they lead
  let timer = 0, menu = false;
  return { oncontextmenu: (e: Event) => { e.preventDefault(); void act('historyMenu', by); }, onpointerdown: (e: PointerEvent) => { menu = false; if (e.button === 0) timer = window.setTimeout(() => { menu = true; void act('historyMenu', by); }, 450); },
    onpointerup: () => clearTimeout(timer), onpointerleave: () => clearTimeout(timer), onclick: () => { if (!menu) void act(by < 0 ? 'back' : 'forward'); } };
}
function bar(c: Current | null) {
  const { state } = store, pop = state.win.popup, url = c?.copyOf?.url ?? c?.url ?? '', open = (name: string) => ({ 'aria-expanded': String(state.overlay === name) });
  const out: (Node | null | false)[] = [];
  if (!state.win.side && !pop) out.push(button('side', 'Show tabs (Ctrl+Shift+S)', () => act('side')));
  out.push(button('back', 'Back (Alt+Left). Hold for a list', () => {}, { disabled: !c?.canBack, ...held(-1) }), button('forward', 'Forward (Alt+Right). Hold for a list', () => {}, { disabled: !c?.canForward, ...held(1) }),
    button(c?.loading ? 'stop' : 'reload', c?.loading ? 'Stop' : 'Reload (Ctrl+R)', e => act(c?.loading ? 'stop' : 'reload', e.shiftKey), { disabled: !c || !!c.inner }));
  if (state.settings.homeButton && !pop) out.push(homeButton());
  if (state.split) out.push(button('split', 'Side by side', () => act('tabs:splitMenu'), { cls: 'halved' }));
  // The address
  const inside: (Node | null | false)[] = [];
  if (c?.pending) inside.push(h('span.lock', {}, line('page')));
  else if (!c?.site) inside.push(h('span.lock', {}, line(c?.inner && OWN[c.inner] || 'search')));
  if (c?.site) inside.push(h('button.lock' + (c.secure || /localhost$/.test(c.site) ? '' : '.plain') + (c.kept ? '.kept' : ''), { title: c.kept ? 'A kept site: it may remember you' : 'About this site', ...open('site'), ...barLink(c), onclick: () => toggle('site') }, c.kept ? mark(BLOOM) : line(c.secure ? 'lock' : 'open'), !c.secure && !/localhost$/.test(c.site) && 'Not encrypted'));
  let text: (Node | string | false)[] = [h('span', {}, 'Search or type an address')];
  if (c?.inner && c.inner !== 'start') text = [h('b', {}, c.title)];
  else if (url && URL.canParse(url)) {
    const u = new URL(url.replace(/^view-source:/, '')), site = c!.site || u.host, at = u.host.lastIndexOf(site), rest = u.pathname + u.search + u.hash;
    // The site itself is never cut: first the path gives way, then the front of the host, where anyone may write anything.
    text = [url.startsWith('view-source:') && h('i', {}, 'Source of'), at > 0 && h('span.sub', {}, h('span', {}, u.host.slice(0, at).replace(/^www\.$/, ''))), h('b', {}, h('span', {}, at >= 0 ? site : u.host)), h('span.path', {}, (at >= 0 ? u.host.slice(at + site.length) : '') + (rest === '/' ? '' : decode(rest)))];
  }
  inside.push(h('button.text' + (url ? '' : '.empty'), { title: url || null, 'aria-label': url ? `Address: ${url}` : null, ...(pop ? {} : addressText(() => act('overlay', 'omni'))), oncontextmenu: (e: Event) => { e.preventDefault(); void act('face:addressMenu'); } }, ...text));
  if (c && c.zoom !== state.settings.zoom && c.site) inside.push(h('button.zoom', { title: keyed('Back to the usual size (Ctrl+0)'), onclick: () => act('face:command', 'zoom-reset') }, `${c.zoom}%`));
  if (c?.popupsBlocked) inside.push(h('button.chip', { title: 'Allow pop-ups from this site', onclick: () => act('popups') }, `${plural(c.popupsBlocked, 'pop-up')} stopped. Allow`));
  for (const l of c?.logins.slice(0, 2) ?? []) inside.push(h('button.chip', { title: 'Fill in this login', onclick: () => act('fill', l.id) }, line('key'), l.username || 'Saved login'));
  if (c?.changes) inside.push(h('button.chip', { ...open('changes'), onclick: () => toggle('changes') }, `Changed since ${ago(c.changes.since)}`));
  stillThere(c);
  if (c?.site && !c.copyOf && !pop) inside.push(...pageTools(c));
  inside.push(...barChips(c));
  if (c?.site && !c.copyOf && !pop) inside.push(button('star', c.bookmark ? 'Edit bookmark (Ctrl+D)' : 'Bookmark this page (Ctrl+D)', () => act('star'), { cls: c.bookmark ? 'starred' : '' }));
  out.push(h('div', { id: 'address' }, inside));
  if (c?.copyOf) out.push(h('span.still', {}, `Your copy, ${new Date(c.copyOf.at).toLocaleDateString(undefined, { dateStyle: 'medium' })}`), h('button.chip', { onclick: () => act('visit', c.copyOf!.url) }, 'See it live'));
  if (!pop) {
    const stopped = c?.ledger.reduce((n, r) => n + r.blocked, 0) ?? 0;
    if (c?.site) out.push(h('button.ib.shield' + (c.shield ? '' : '.off'), { title: c.shield ? `${plural(stopped, 'request')} stopped. See who this page talks to` : 'Ads and trackers are let through here', 'aria-label': 'Who this page talks to', ...open('shield'), onclick: () => toggle('shield') }, line('shield'), stopped > 0 && h('i', {}, stopped > 99 ? '99+' : String(stopped))));
    for (const x of state.extensions.filter(x => x.enabled && x.pinned)) out.push(h('button.ib.ext', { title: x.title || x.name, 'aria-label': x.name, onclick: () => act('ext:click', x.id), oncontextmenu: (e: Event) => { e.preventDefault(); void act('ext:menu', x.id); } }, icon(x.icon, line('puzzle')), x.badge?.text && h('i', { style: { background: x.badge.colour } }, x.badge.text)));
    if (state.extensions.length) out.push(button('puzzle', 'Extensions', () => toggle('exts'), open('exts')));
    if (state.downloads.length) {
      const going = state.downloads.filter(d => d.state === 'going'), size = going.reduce((n, d) => n + d.size, 0), part = size ? going.reduce((n, d) => n + d.got, 0) / size : 0;
      out.push(h('button.ib.dls' + (going.length ? '.going' : ''), { title: keyed('Downloads (Ctrl+J)'), 'aria-label': 'Downloads', ...open('downloads'), style: { '--part': `${Math.round(part * 100)}%` }, onclick: () => toggle('downloads') }, line('down')));
    }
    if (state.win.private) out.push(h('span.private', {}, 'Private'));
    out.push(button('more', state.news ? `Menu (Alt+F). ${state.news}` : 'Menu (Alt+F)', () => act('menu'), { cls: state.news ? 'news' : '' }));
  }
  $('bar').replaceChildren(...out.filter((n): n is Node => !!n));
}
const decode = (s: string) => { try { return decodeURI(s); } catch { return s; } };

// Notices: things that push the page down instead of covering it ------------------------------------------------------
/** It comes up where a page may have made you press: not to be answered before it can be seen. */
const rest = (box: HTMLElement) => { const all = [...box.querySelectorAll('button')].filter(b => !b.disabled); for (const b of all) b.disabled = true; setTimeout(() => { for (const b of all) b.disabled = false; }, 500); };
function notice(c: Current | null) {
  const box = $('notice'), { state } = store;
  if (c?.ask) {
    if (!stale('notice', c.ask)) return;
    box.replaceChildren(h('p', {}, h('b', {}, c.ask.text), ' ', c.ask.detail), h('button.main', { onclick: () => act('answer', true) }, c.ask.yes), h('button', { onclick: () => act('answer', false) }, c.ask.no));
    box.hidden = false; rest(box);
  } else if (c?.offer) {
    if (!stale('notice', [c.offer, c.kept, c.site])) return;
    const { username, update, via, host, what, label } = c.offer, login = what === 'login', elsewhere = login && !via && host !== c.host, forgets = state.settings.forget;
    const ask = !login ? `Save this ${what}?` : via ? `Keep ${c.site}?` : update ? `Update the password for ${username || host}?` : c.kept || !forgets ? `Save the login${username ? ` ${username}` : ''}?` : `Keep ${c.site}?`;
    const detail = !login ? label : via ? `You signed in with ${via}. Kept, it still knows you next time.` : state.vaultLocked ?? (update || c.kept || !forgets ? `For ${host}.` : `Saves ${username ? username + '’s' : 'your'} password${elsewhere ? ` for ${host}` : ''} and lets the site remember you.`);
    box.replaceChildren(mark(BLOOM, 'big'), h('p', {}, h('b', {}, ask), ' ', detail),
      h('button.main', { disabled: !via && !!state.vaultLocked, onclick: () => act('offer', true) }, update ? 'Update' : login && (via || (!c.kept && forgets)) ? 'Keep it' : 'Save'), ...(login && !via && !state.vaultLocked ? [h('button', { onclick: () => act('offer', 'change') }, 'Change…')] : []), h('button', { onclick: () => act('offer', false) }, 'Not this time'), ...(login && !via && !update ? [h('button', { title: `Do not ask again at ${host}`, onclick: () => act('offer', 'never') }, 'Never here')] : []));
    box.hidden = false; rest(box);
  } else if (state.finding) {
    if (!stale('notice', 'find')) return;
    const field = h('input', { id: 'find', type: 'text', placeholder: 'Find on this page', 'aria-label': 'Find on this page', oninput: () => act('find', field.value, true), onkeydown: (e: KeyboardEvent) => { if (e.key === 'Enter') void act('find', field.value, !e.shiftKey); } }) as HTMLInputElement;
    const go = (on: boolean) => () => act('find', field.value, on);
    box.replaceChildren(field, h('span', { id: 'hits', role: 'status' }), button('back', 'Previous', go(false)), button('forward', 'Next', go(true)), h('button', { onclick: () => act('find', null) }, 'Done'));
    box.hidden = false; field.focus();
  } else if (stale('notice', null)) { box.hidden = true; box.replaceChildren(); }
}

// The ground: what is there when no page is ---------------------------------------------------------------------------
const garden = new Garden(), plots = h('div.plots');
let groundIs = '';
async function ground(c: Current | null) {
  const { state } = store, box = $('ground'), want = !c ? '' : c.inner ? `${c.inner}:${c.id}` : c.error ? 'error' + c.error + c.url : 'page';
  if (want === groundIs) {
    // Kudzu's own pages follow what changes under them, but not while a field on them is being typed in.
    if (c?.inner === 'downloads' && stale('downloads', state.downloads)) innerPage('downloads', false);
    if (c?.inner === 'extensions' && stale('extensions', state.extensions) || c?.inner === 'settings' && stale('settings', state.settings)) if (!(document.activeElement instanceof HTMLInputElement && document.activeElement.type === 'text' && document.activeElement.value && c.inner === 'extensions')) innerPage(c.inner as 'settings', false);
    return;
  }
  groundIs = want;
  garden.stop();
  if (!c || want === 'page') return box.replaceChildren();
  if (c.inner && c.inner !== 'start') { stale('settings', state.settings); stale('extensions', state.extensions); stale('downloads', state.downloads); return innerPage(c.inner, true); }
  if (!c.inner) return box.replaceChildren(h('div.lost', {}, h('h1', {}, `${c.host || 'The page'} did not load`), h('p', {}, why(c.error!)), h('p.fine', {}, c.error!), h('div.pair', {}, h('button.main', { onclick: () => act('reload') }, 'Try again'), c.certificate && h('button.danger', { onclick: () => act('anyway') }, 'Go there anyway'))));
  const where = h('button.where', { onclick: () => toggle('omni') }, 'Search or type an address');
  if (state.win.private) return box.replaceChildren(h('div.lost', {}, h('h1', {}, 'Private window'), h('p', {}, 'No history, no remembered pages, no extensions. What sites store is held in memory and gone when the last private window closes.'), h('p', {}, 'The sites themselves, your network and your employer can still see that you were there. Downloads and bookmarks stay.'), where));
  if (state.settings.newTab !== 'garden') return plainStart(box, where, () => groundIs === want);
  const sites: SiteInfo[] = await act('sites');
  if (groundIs !== want) return;
  box.replaceChildren(garden.canvas, h('div.welcome', {}, where, await askDefault(), !sites.length && h('p', {}, 'Nothing built here yet. Every site you visit puts something up by this road, and the kudzu takes back the ones you leave.')), plots);
  garden.show(sites, true);
  signs();
}
function signs() {
  plots.replaceChildren(...garden.plots.map(p => {
    const side = p.x < 90 ? '.left' : p.x + p.w > $('ground').clientWidth - 90 ? '.right' : '';
    return h('button.plot' + side, { style: { left: p.x + 'px', top: p.y + 'px', width: p.w + 'px', height: p.h + 'px' }, 'aria-label': `${p.site.site}, last visited ${ago(p.site.last)}`, ...link(e => act('visit', `https://${p.site.site}/`, e)) },
      h('span.sign', {}, h('b', {}, p.site.site), h('span', {}, `${plural(p.site.visits, 'visit')}, last ${ago(p.site.last)}${p.site.kept ? '. Kept' : ''}`)));
  }));
}
const redraw = async () => { if (groundIs.startsWith('start') && garden.canvas.isConnected) { garden.show(await act('sites'), false); signs(); } };
new ResizeObserver(() => void redraw()).observe($('ground'));
setInterval(() => void redraw(), 5 * 60_000);
function why(error: string) {
  if (/NAME_NOT_RESOLVED/.test(error)) return 'There is no site at that address. Check the spelling.';
  if (/INTERNET_DISCONNECTED|NETWORK_CHANGED/.test(error)) return 'This computer is offline.';
  if (/CONNECTION_REFUSED|TIMED_OUT|CONNECTION_RESET|CONNECTION_CLOSED/.test(error)) return 'The site is there but did not answer.';
  if (/BLOCKED_BY/.test(error)) return 'An extension or a rule stopped this page.';
  if (/CERT|SSL/.test(error)) return 'The site could not prove who it is, so Kudzu did not connect. Someone may be in between, or its certificate is broken. Do not type anything private if you go on.';
  if (/process ended/.test(error)) return 'The page stopped working. What was typed on it may be gone.';
  return 'Something went wrong on the way.';
}

onState(next => {
  store.state = next;
  const { win, current: c } = next;
  Object.assign(document.documentElement.dataset, { private: String(win.private), popup: String(win.popup) });
  document.documentElement.style.setProperty('--side', `${win.side}px`);
  sidebar(); beside();
  const { drawn, asker } = halves(next);
  if (!pressed) around(next, drawn, asker);
});
/** What stands around the page. Not drawn anew while a button is down on it: the click would be lost with the button. */
function around(next: State, drawn: Current | null, asker: Current | null) {
  const { win, current: c } = next;
  if (stale('bar', [c, next.overlay, next.downloads, next.extensions, win, !!next.split, next.settings, next.news])) bar(c);
  if (stale('marks', [next.bar, next.settings.bookmarksBar])) marks(next.bar);
  notice(asker); over(); void ground(drawn);
}
let pressed = 0;
const release = () => { if (!pressed) return; clearTimeout(pressed); pressed = 0; const { drawn, asker } = halves(store.state); around(store.state, drawn, asker); };
addEventListener('pointerdown', e => { if ((e.target as Element).closest?.(':is(#bar, #marks, #notice, #over, #ground) :is(button:not(.text), label, summary)')) { clearTimeout(pressed); pressed = window.setTimeout(release, 1500); } }, true); // a menu that opens may keep the release to itself
for (const e of ['pointerup', 'pointercancel', 'dragstart']) addEventListener(e, () => setTimeout(release), true);
onTell((what, arg) => {
  if (what === 'find') $<HTMLInputElement>('find')?.select();
  if (what === 'found') { const hits = $('hits'); if (hits) hits.textContent = arg.of ? `${arg.at} of ${arg.of}` : 'Not on this page'; }
  if (what === 'again') document.querySelector<HTMLInputElement>('.finder input')?.select();
  if (what === 'told') { const foot = $('foot'); foot.textContent = arg; setTimeout(() => { if (foot.textContent === arg) foot.textContent = ''; }, 4000); }
  if (what === 'drag') foreignDrag(arg); if (what === 'rename') renameGroup(arg); if (what === 'menu-gone') menuGone();
  if (what === 'hover') $('foot').textContent = arg ? decode(bare(arg)) : '';
});
wireSidebar();
wireHalves();
$('over').addEventListener('mousedown', e => { if (e.target === e.currentTarget) void act('overlay', null); });
addEventListener('keydown', e => { // typing on the start page is typing where to go
  const { state } = store;
  if (state.current?.inner !== 'start' || state.overlay || state.finding || e.ctrlKey || e.altKey || e.metaKey || e.key.length !== 1 || e.key === ' ' && document.activeElement instanceof HTMLButtonElement) return;
  e.preventDefault(); seedFinder(e.key);
});
addEventListener('paste', e => { const { state } = store, text = e.clipboardData?.getData('text/plain').trim(); if (text && state.current?.inner === 'start' && !state.overlay && !(document.activeElement instanceof HTMLInputElement)) seedFinder(text); });
