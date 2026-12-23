import { Menu, clipboard, type MenuItemConstructorOptions } from 'electron';
import { strongPassword, type Kudzu } from './kudzu.ts';
import type { Tab } from './tab.ts';
import type { Win } from './window.ts';
import { ENGINES, searchUrl } from '../shared/settings.ts';
import { isWeb } from '../shared/site.ts';
import { COLOURS } from '../shared/types.ts';

type Item = MenuItemConstructorOptions;
const LINE: Item = { type: 'separator' };
const short = (s: string) => s.length > 32 ? s.slice(0, 31) + '…' : s;
/** Keys are shown here, and handled in Win.shortcut. */
const key = (accelerator: string): Item => ({ accelerator, registerAccelerator: false });

export class Menus {
  k: Kudzu;
  /** What was last put up, for the tests: a native menu cannot be looked into. */
  last: Item[] = [];
  constructor(k: Kudzu) { this.k = k; }
  #show(items: Item[], win: Win) {
    this.last = items = this.k.face.commands.shown(items);
    if (process.env.KUDZU_TEST) return;
    win.menuOpen = true;
    Menu.buildFromTemplate(items).popup({ window: win.base, callback: () => { win.menuOpen = false; win.tell('menu-gone', null); } });
  }
  field(win: Win) {
    const list = (more: Item[]) => this.#show([{ role: 'cut' }, { role: 'copy' }, { role: 'paste' }, ...more, { role: 'selectAll' }], win);
    if (win.overlay === 'omni') void this.k.face.omni.pasteItem(win).then(list); else list([]);
  }
  /** The address, while it is not being typed in. */
  async address(win: Win) {
    const tab = win.active, web = !!tab && isWeb(tab.url) && !tab.inner;
    this.#show([{ label: 'Copy address', enabled: web, click: () => clipboard.writeText(tab!.url) }, ...await this.k.face.omni.pasteItem(win), LINE,
      ...(web ? [{ label: 'Search this site from here…', click: () => void this.k.face.omni.addFromSite(win) }] : []), { label: 'Search words…', click: () => this.k.inner(win, 'settings') }], win);
  }

  main(win: Win) {
    const { k } = this, tab = win.active, page = !!tab?.wc && !tab.inner;
    const news = k.updates.news();
    this.#show([
      ...(news ? [{ label: news + '…', click: () => k.updates.tell() }, LINE] : []),
      { label: 'New tab', ...key('Ctrl+T'), click: () => win.add() }, { label: 'New window', ...key('Ctrl+N'), click: () => k.openWindow({}) },
      { label: 'New private window', ...key('Ctrl+Shift+N'), click: () => k.openWindow({ private: true }) }, { label: 'Reopen closed tab', ...key('Ctrl+Shift+T'), enabled: k.closed.length > 0, click: () => k.reopen() },
      ...(k.closed.length && !win.private ? [this.#closed()] : []), LINE,
      { label: 'History', ...key('Ctrl+H'), click: () => k.inner(win, 'history') }, { label: 'Downloads', ...key('Ctrl+J'), click: () => k.inner(win, 'downloads') },
      { label: 'Bookmarks', submenu: [{ label: 'Bookmark this page', ...key('Ctrl+D'), enabled: page, click: () => k.star(win) }, { label: 'Bookmark all tabs', click: () => k.starAll(win) },
        { label: 'Bookmarks bar', type: 'checkbox', checked: k.store.settings.bookmarksBar, ...key('Ctrl+Shift+B'), click: () => k.set('bookmarksBar', !k.store.settings.bookmarksBar) },
        { label: 'All bookmarks', ...key('Ctrl+Shift+O'), click: () => k.inner(win, 'bookmarks') }] },
      { label: 'Reading list', click: () => k.inner(win, 'reading') },
      { label: 'Passwords', click: () => k.inner(win, 'passwords') }, { label: 'Extensions', click: () => k.inner(win, 'extensions') }, { label: 'Clear browsing data…', ...key('Ctrl+Shift+Delete'), click: () => win.setOverlay('clear') }, LINE,
      { label: `Zoom (${tab?.wc ? Math.round(tab.wc.getZoomFactor() * 100) : 100}%)`, submenu: [{ label: 'In', ...key('Ctrl+Plus'), click: () => win.zoom(1) }, { label: 'Out', ...key('Ctrl+-'), click: () => win.zoom(-1) }, { label: 'Reset', ...key('Ctrl+0'), click: () => win.zoom(0) }] },
      { label: 'Find on this page', ...key('Ctrl+F'), enabled: page, click: () => win.shortcut({ type: 'keyDown', key: 'f', control: true } as Electron.Input, true) },
      { label: 'Print…', ...key('Ctrl+P'), enabled: page, click: () => tab?.face?.print({}, () => {}) }, { label: 'Save page as…', ...key('Ctrl+S'), enabled: page, click: () => tab && void k.savePage(tab) },
      ...k.page.menu(win),
      { label: 'Full screen', ...key('F11'), click: () => win.base.setFullScreen(!win.base.isFullScreen()) }, { label: win.sideShown ? 'Hide tabs' : 'Show tabs', ...key('Ctrl+Shift+S'), click: () => win.toggleSide() },
      { label: 'More', submenu: [...(page && !win.private && tab!.trail === null ? [{ label: 'Start a trail from this tab', click: () => tab!.track() }, LINE] : []),
        { label: 'View source', ...key('Ctrl+U'), enabled: page, click: () => tab && win.open('view-source:' + tab.url, { opener: tab }) }, { label: 'Developer tools', ...key('F12'), enabled: page, click: () => tab?.wc?.toggleDevTools() },
        { label: 'Task manager', ...key('Shift+Escape'), click: () => k.inner(win, 'tasks') }, { label: 'What sites may do', click: () => k.inner(win, 'sites') }, { label: 'Keyboard shortcuts', click: () => k.inner(win, 'shortcuts') },
        { label: 'Save page as PDF…', enabled: page, click: () => tab && void k.savePdf(tab) }] }, LINE,
      { label: 'Settings', ...key('Ctrl+,'), click: () => k.inner(win, 'settings') }, { label: 'Quit', ...key('Ctrl+Q'), click: () => k.quit() },
    ], win);
  }

  #closed(): Item {
    const { closedTabs } = this.k;
    return { label: 'Recently closed', submenu: closedTabs.list().slice(0, 15).map(c => ({ label: c.tabs ? `${c.tabs} tab${c.tabs > 1 ? 's' : ''}: ${short(c.title)}` : short(c.title), click: () => closedTabs.reopen(c.id) })) };
  }
  /** On a tab, or on all that are chosen when it is one of them. */
  tab(tab: Tab) {
    const { k } = this, win = tab.win, tabs = win.picked(tab), many = tabs.length > 1, n = many ? ` ${tabs.length} tabs` : '', order = win.order(), below = order.slice(order.indexOf(tabs.at(-1)!) + 1).filter(t => !t.pinned), others = win.tabs.filter(t => !tabs.includes(t) && !t.pinned);
    const { active } = win, beside = win.half(tab), awake = tabs.filter(t => t.awake && !win.shows(t)), web = tabs.filter(t => isWeb(t.url)), pinned = tabs.every(t => t.pinned), muted = tabs.every(t => t.muted), groups = new Set(tabs.map(t => t.group));
    const rest = win.tabs.some(t => !tabs.includes(t) && !tabs.includes(win.half(t)!));
    this.#show([
      { label: 'New tab below', click: () => { const t = win.add({ index: win.tabs.indexOf(tab) + 1 }); if (tab.group !== null) win.group(t, tab.group); } }, { label: 'Reload' + n, click: () => tabs.forEach(t => t.reload()) }, { label: 'Duplicate' + n, enabled: tabs.some(t => t.entries.length), click: () => tabs.forEach(t => { if (t.entries.length) k.duplicate(t); }) },
      { label: (pinned ? 'Unpin' : 'Pin') + n, click: () => win.move(tabs, pinned ? win.tabs.find(t => !t.pinned) ?? null : null, null, !pinned) }, { label: (muted ? 'Unmute' : 'Mute') + n, click: () => tabs.forEach(t => t.mute(!muted)) },
      { label: many ? `Put${n} to sleep` : 'Put to sleep', enabled: awake.length > 0, click: () => awake.forEach(t => t.sleep()) }, LINE,
      ...(win.popup ? [] : many ? tabs.length === 2 && win.half(tabs[0]) !== tabs[1] ? [{ label: 'Show the two side by side', click: () => { win.join(tabs[0], tabs[1]); win.show(tabs[0]); } }] : []
        : beside ? [{ label: 'Side by side', submenu: this.#sides(win, tab) }] : tab === active ? [{ label: 'New tab beside this one', ...key('Alt+Shift+N'), click: () => win.openBeside(tab) }] : [{ label: 'Open beside this page', enabled: !!active, click: () => win.join(active!, tab) }]),
      { label: many ? `Group${n}` : 'Group', submenu: [{ label: 'New group', click: () => win.nameGroup(win.group(tabs, -1)!) }, ...win.groups.map(g => ({ label: g.name || `${g.colour[0].toUpperCase() + g.colour.slice(1)} group`, type: 'radio' as const, checked: groups.size === 1 && groups.has(g.id), click: () => win.group(tabs, g.id) })),
        ...(tabs.some(t => t.group !== null) ? [LINE, { label: 'Take out of the group', click: () => win.group(tabs, null) }] : [])] },
      { label: many ? `Move${n} to` : 'Move to', submenu: [{ label: 'New window', enabled: rest, click: () => k.openWindow({ private: win.private, empty: true }).take(tabs) },
        ...[...k.windows].filter(w => w !== win && w.private === win.private && !w.popup).map(w => ({ label: short(w.active?.label() ?? 'Window'), click: () => w.take(tabs) }))] },
      ...(many || win.private || !tab.entries.length ? [] : [tab.trail === null ? { label: 'Start a trail', click: () => tab.track() } : { label: 'Take off the trail', click: () => tab.untrack() }]),
      { label: many ? `Bookmark${n}` : 'Bookmark', enabled: web.length > 0, click: () => many ? k.starAll(win, web) : k.star(win, tab) }, { label: many ? 'Copy addresses' : 'Copy address', enabled: web.length > 0, click: () => clipboard.writeText(web.map(t => t.url).join('\n')) }, LINE,
      { label: 'Close' + n, click: () => win.closeTabs(tabs) }, { label: 'Close the others', enabled: others.length > 0, click: () => win.closeTabs(others) }, { label: 'Close those below', enabled: below.length > 0, click: () => win.closeTabs(below) },
      { label: 'Reopen closed tab', enabled: k.closed.length > 0, click: () => k.reopen() },
    ], win);
  }
  #sides(win: Win, tab: Tab): Item[] {
    const p = win.pair(tab)!;
    return [{ label: 'Swap the sides', click: () => { win.join(p.right, p.left, 'right'); } }, { label: 'Same width', click: () => { p.share = 0.5; win.layout(); win.saveSoon(); win.push(); } }, { label: 'Show one at a time', click: () => win.part(tab) }, LINE,
      { label: 'Close the left one', click: () => win.closeTabs([p.left]) }, { label: 'Close the right one', click: () => win.closeTabs([p.right]) }];
  }
  split(win: Win) { if (win.pair(win.active)) this.#show(this.#sides(win, win.active!), win); }
  group(win: Win, id: number) {
    const { k } = this, g = win.groups.find(g => g.id === id), tabs = win.tabs.filter(t => t.group === id);
    if (!g) return;
    this.#show([
      { label: 'Rename…', click: () => win.nameGroup(id) },
      { label: 'Colour', submenu: COLOURS.map(c => ({ label: c[0].toUpperCase() + c.slice(1), type: 'radio' as const, checked: g.colour === c, click: () => { g.colour = c; win.saveSoon(); win.push(); } })) },
      { label: 'New tab in the group', click: () => win.group(win.add(), id) }, LINE, { label: 'Ungroup', click: () => win.group(tabs, null) }, { label: 'Move to a new window', enabled: tabs.length < win.tabs.length, click: () => k.openWindow({ private: win.private, empty: true }).take(tabs) }, { label: 'Close the group', click: () => win.closeTabs(tabs) },
    ], win);
  }
  /** A folder on the bookmarks bar, folded out. */
  folder(win: Win, id: number, only?: number[]) {
    const all = this.k.store.bookmarks(), items = (parent: number): Item[] => {
      const inside = all.filter(b => b.parent === parent && (parent !== id || !only || only.includes(b.id)));
      return inside.length ? inside.map(b => b.url ? { label: short(b.title), click: (_i, _w, e) => { win.visit(b.url!, !!(e?.ctrlKey || e?.metaKey)); } } : { label: short(b.title), submenu: items(b.id) }) : [{ label: 'Empty', enabled: false }];
    };
    this.#show(items(id), win);
  }
  bookmark(win: Win, id: number) {
    const { k } = this, b = k.store.bookmarks().find(b => b.id === id);
    if (!b) return;
    const inside = k.store.bookmarks().filter(c => c.parent === id && c.url);
    this.#show([
      ...(b.url ? [{ label: 'Open in a new tab', click: () => { win.add({ url: b.url! }); } }, { label: 'Open in a new window', click: () => { k.openWindow({ url: b.url!, private: win.private }); } }, { label: 'Open in a private window', click: () => { k.openWindow({ url: b.url!, private: true }); } }]
        : [{ label: `Open all (${inside.length})`, enabled: inside.length > 0, click: () => { for (const c of inside) win.add({ url: c.url!, show: false }); } }]), LINE,
      { label: 'Edit…', click: () => void k.editBookmark(win, id) }, { label: 'Delete', click: () => k.removeBookmark(id) }, LINE,
      { label: 'New folder…', click: () => void k.newFolder(win, b.url ? b.parent : b.id) }, { label: 'All bookmarks', click: () => k.inner(win, 'bookmarks') },
    ], win);
  }

  page(tab: Tab, p: Electron.ContextMenuParams) {
    const { k } = this, win = tab.win, wc = tab.face, items: Item[] = [];
    if (!wc) return;
    const { settings } = k.store, engine = settings.engine === 'custom' ? 'your search engine' : ENGINES[settings.engine]?.name;
    if (p.misspelledWord) items.push(...p.dictionarySuggestions.slice(0, 5).map(s => ({ label: s, click: () => wc.replaceMisspelling(s) })), { label: 'Add to dictionary', click: () => { wc.session.addWordToSpellCheckerDictionary(p.misspelledWord); } }, LINE);
    if (isWeb(p.linkURL)) items.push(
      { label: 'Open link in a new tab', click: () => { win.open(p.linkURL, { opener: tab, show: false }); } }, { label: 'Open link in a new window', click: () => { k.openWindow({ url: p.linkURL, private: win.private }); } },
      ...(win.popup ? [] : [{ label: 'Open link beside this page', click: () => win.openBeside(win.active === tab ? tab : win.active ?? tab, p.linkURL) }, ...(win.peek ? [] : [{ label: 'Peek at link', click: () => win.peekAt(p.linkURL, tab) }])]),
      { label: 'Open link in a private window', click: () => { k.openWindow({ url: p.linkURL, private: true }); } }, LINE,
      { label: 'Save link as…', click: () => { k.downloads.askFor(p.linkURL); wc.downloadURL(p.linkURL); } }, { label: 'Copy link address', click: () => clipboard.writeText(p.linkURL) }, LINE);
    if (isWeb(p.linkURL) && !win.private) items.splice(-1, 0, { label: 'Read link later', click: () => k.face.later(p.linkURL, p.linkText, win) });
    else if (/^(mailto|tel):/.test(p.linkURL)) items.push({ label: 'Copy address', click: () => clipboard.writeText(p.linkURL.replace(/^\w+:/, '')) }, LINE);
    if (p.mediaType === 'image') items.push(
      { label: 'Open image in a new tab', enabled: isWeb(p.srcURL), click: () => { win.open(p.srcURL, { opener: tab }); } }, { label: 'Save image as…', click: () => { k.downloads.askFor(p.srcURL); wc.downloadURL(p.srcURL); } },
      { label: 'Copy image', click: () => wc.copyImageAt(p.x, p.y) }, { label: 'Copy image address', click: () => clipboard.writeText(p.srcURL) }, LINE);
    if (p.mediaType === 'video' || p.mediaType === 'audio') {
      const on = (code: string) => () => { void p.frame?.executeJavaScript(`(() => { const m = document.elementsFromPoint(${p.x}, ${p.y}).find(e => e instanceof HTMLMediaElement) ?? document.querySelector('video,audio'); if (m) { ${code} } })()`, true).catch(() => {}); };
      items.push({ label: p.mediaFlags.isLooping ? 'Stop looping' : 'Loop', click: on('m.loop = !m.loop') }, { label: p.mediaFlags.isControlsVisible ? 'Hide controls' : 'Show controls', click: on('m.controls = !m.controls') },
        ...(p.mediaType === 'video' ? [{ label: 'Picture in picture', click: on('document.pictureInPictureElement ? document.exitPictureInPicture() : m.requestPictureInPicture()') }] : []),
        ...(isWeb(p.srcURL) ? [{ label: 'Save as…', click: () => { k.downloads.askFor(p.srcURL); wc.downloadURL(p.srcURL); } }] : []), LINE);
    }
    const text = p.selectionText.trim();
    if (p.formControlType === 'input-password' && !win.private) items.push({ label: 'Suggest a strong password', click: () => { const word = strongPassword(); void wc.insertText(word); k.copySecret(word); } }, LINE);
    items.push(...k.face.omni.fieldItems(tab, p));
    if (p.isEditable) items.push({ role: 'undo' }, { role: 'redo' }, LINE, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'pasteAndMatchStyle', label: 'Paste as plain text' }, { role: 'selectAll' }, LINE);
    else if (text) items.push({ role: 'copy' }, { label: `Search ${engine} for “${short(text)}”`, click: () => { win.open(searchUrl(text.slice(0, 500), settings), { opener: tab }); } }, { label: 'Print…', click: () => wc.print({}, () => {}) }, LINE);
    if (!p.linkURL && p.mediaType === 'none' && !p.isEditable && !text) items.push(
      { label: 'Back', ...key('Alt+Left'), enabled: tab.canBack, click: () => tab.step(-1) }, { label: 'Forward', ...key('Alt+Right'), enabled: tab.canForward, click: () => tab.step(1) }, { label: 'Reload', ...key('Ctrl+R'), click: () => tab.reload() }, LINE,
      { label: 'Save page as…', ...key('Ctrl+S'), click: () => void k.savePage(tab) }, { label: 'Print…', ...key('Ctrl+P'), click: () => wc.print({}, () => {}) },
      ...(win.private || tab.copy ? [] : [{ label: 'Read later', click: () => k.face.later(tab.url, tab.title, win) }, { label: 'Remember this page now', click: () => { void k.memory.remember(tab); } }]), ...(tab === win.active && !tab.copy ? k.page.menu(win).slice(0, 2) : []), LINE);
    if (tab.pointed && !tab.page.reader && !tab.copy && !win.private) { const selector = tab.pointed; items.push({ label: 'Remove this for good', click: () => { void k.removeForGood(tab, selector); } }); }
    const extra = !win.private && !tab.copy ? k.extensions?.contextMenuItems(wc, p) ?? [] : [];
    if (extra.length) items.push(LINE, ...extra as unknown as Item[]);
    items.push(LINE, { label: 'View page source', ...key('Ctrl+U'), click: () => { win.open('view-source:' + tab.url, { opener: tab }); } }, { label: 'Inspect', click: () => wc.inspectElement(p.x, p.y) });
    this.#show(items, win);
  }
  /** Back and Forward held down: where they lead. */
  history(win: Win, by: -1 | 1) {
    const tab = win.active;
    if (!tab?.entries.length) return;
    const steps = tab.entries.map((e, i) => ({ e, i })).filter(({ i }) => by < 0 ? i < tab.index : i > tab.index);
    if (by < 0) steps.reverse();
    this.#show(steps.slice(0, 15).map(({ e, i }) => ({ label: short(e.title || e.url), click: () => tab.stepTo(i) })), win);
  }
}
