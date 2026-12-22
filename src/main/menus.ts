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
    this.last = items;
    if (!process.env.KUDZU_TEST) Menu.buildFromTemplate(items).popup({ window: win.base });
  }
  field(win: Win) { this.#show([{ role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }], win); }

  main(win: Win) {
    const { k } = this, tab = win.active, page = !!tab?.wc && !tab.inner;
    this.#show([
      { label: 'New tab', ...key('Ctrl+T'), click: () => win.add() }, { label: 'New window', ...key('Ctrl+N'), click: () => k.openWindow({}) },
      { label: 'New private window', ...key('Ctrl+Shift+N'), click: () => k.openWindow({ private: true }) }, { label: 'Reopen closed tab', ...key('Ctrl+Shift+T'), enabled: k.closed.length > 0, click: () => k.reopen() }, LINE,
      { label: 'History', ...key('Ctrl+H'), click: () => k.inner(win, 'history') }, { label: 'Downloads', ...key('Ctrl+J'), click: () => k.inner(win, 'downloads') },
      { label: 'Bookmarks', submenu: [{ label: 'Bookmark this page', ...key('Ctrl+D'), enabled: page, click: () => k.star(win) }, { label: 'Bookmark all tabs', click: () => k.starAll(win) },
        { label: 'Bookmarks bar', type: 'checkbox', checked: k.store.settings.bookmarksBar, ...key('Ctrl+Shift+B'), click: () => k.set('bookmarksBar', !k.store.settings.bookmarksBar) },
        { label: 'All bookmarks', ...key('Ctrl+Shift+O'), click: () => k.inner(win, 'bookmarks') }] },
      { label: 'Passwords', click: () => k.inner(win, 'passwords') }, { label: 'Extensions', click: () => k.inner(win, 'extensions') }, { label: 'Clear browsing data…', ...key('Ctrl+Shift+Delete'), click: () => win.setOverlay('clear') }, LINE,
      { label: `Zoom (${tab?.wc ? Math.round(tab.wc.getZoomFactor() * 100) : 100}%)`, submenu: [{ label: 'In', ...key('Ctrl+Plus'), click: () => win.zoom(1) }, { label: 'Out', ...key('Ctrl+-'), click: () => win.zoom(-1) }, { label: 'Reset', ...key('Ctrl+0'), click: () => win.zoom(0) }] },
      { label: 'Find on this page', ...key('Ctrl+F'), enabled: page, click: () => win.shortcut({ type: 'keyDown', key: 'f', control: true } as Electron.Input) },
      { label: 'Print…', ...key('Ctrl+P'), enabled: page, click: () => tab?.wc?.print({}, () => {}) }, { label: 'Save page as…', ...key('Ctrl+S'), enabled: page, click: () => tab && void k.savePage(tab) },
      { label: 'Full screen', ...key('F11'), click: () => win.base.setFullScreen(!win.base.isFullScreen()) }, { label: win.sideShown ? 'Hide tabs' : 'Show tabs', ...key('Ctrl+Shift+S'), click: () => win.toggleSide() },
      { label: 'More', submenu: [...(page && !win.private && tab!.trail === null ? [{ label: 'Start a trail from this tab', click: () => tab!.track() }, LINE] : []),
        { label: 'View source', ...key('Ctrl+U'), enabled: page, click: () => tab && win.open('view-source:' + tab.url, { opener: tab }) }, { label: 'Developer tools', ...key('F12'), enabled: page, click: () => tab?.wc?.toggleDevTools() },
        { label: 'Save page as PDF…', enabled: page, click: () => tab && void k.savePdf(tab) }] }, LINE,
      { label: 'Settings', ...key('Ctrl+,'), click: () => k.inner(win, 'settings') }, { label: 'Quit', ...key('Ctrl+Q'), click: () => k.quit() },
    ], win);
  }

  tab(tab: Tab) {
    const { k } = this, win = tab.win, at = win.order().indexOf(tab), below = win.order().slice(at + 1).filter(t => !t.pinned), others = win.tabs.filter(t => t !== tab && !t.pinned);
    this.#show([
      { label: 'New tab below', click: () => win.add({ index: win.tabs.indexOf(tab) + 1 }) }, { label: 'Reload', click: () => tab.reload() }, { label: 'Duplicate', enabled: !!tab.entries.length, click: () => k.duplicate(tab) },
      { label: tab.pinned ? 'Unpin' : 'Pin', click: () => win.move(tab, null, null, !tab.pinned) }, { label: tab.muted ? 'Unmute' : 'Mute', click: () => tab.mute(!tab.muted) },
      { label: 'Put to sleep', enabled: tab.awake && tab !== win.active, click: () => tab.sleep() }, LINE,
      { label: 'Group', submenu: [{ label: 'New group', click: () => win.group(tab, -1) }, ...win.groups.map(g => ({ label: g.name || `${g.colour[0].toUpperCase() + g.colour.slice(1)} group`, type: 'radio' as const, checked: g.id === tab.group, click: () => win.group(tab, g.id) })),
        ...(tab.group !== null ? [LINE, { label: 'Take out of the group', click: () => win.group(tab, null) }] : [])] },
      { label: 'Move to', submenu: [{ label: 'New window', enabled: win.tabs.length > 1, click: () => k.openWindow({ private: win.private, empty: true }).take(tab) },
        ...[...k.windows].filter(w => w !== win && w.private === win.private && !w.popup).map(w => ({ label: short(w.active?.label() ?? 'Window'), click: () => w.take(tab) }))] },
      ...(win.private || !tab.entries.length ? [] : [tab.trail === null ? { label: 'Start a trail', click: () => tab.track() } : { label: 'Take off the trail', click: () => tab.untrack() }]),
      { label: 'Bookmark', enabled: isWeb(tab.url), click: () => k.star(win, tab) }, { label: 'Copy address', enabled: isWeb(tab.url), click: () => clipboard.writeText(tab.url) }, LINE,
      { label: 'Close', click: () => tab.close() }, { label: 'Close the others', enabled: others.length > 0, click: () => others.forEach(t => t.close()) }, { label: 'Close those below', enabled: below.length > 0, click: () => below.forEach(t => t.close()) },
      { label: 'Reopen closed tab', enabled: k.closed.length > 0, click: () => k.reopen() },
    ], win);
  }
  group(win: Win, id: number) {
    const g = win.groups.find(g => g.id === id), tabs = win.tabs.filter(t => t.group === id);
    if (!g) return;
    this.#show([
      { label: 'Rename…', click: () => void win.askFor({ title: 'Name this group', text: '', ok: 'Rename', fields: [{ name: 'name', label: 'Name', value: g.name }] }).then(v => { if (v) { g.name = v.name.trim(); win.saveSoon(); win.push(); } }) },
      { label: 'Colour', submenu: COLOURS.map(c => ({ label: c[0].toUpperCase() + c.slice(1), type: 'radio' as const, checked: g.colour === c, click: () => { g.colour = c; win.saveSoon(); win.push(); } })) },
      { label: 'New tab in the group', click: () => win.group(win.add(), id) }, LINE, { label: 'Ungroup', click: () => tabs.forEach(t => win.group(t, null)) }, { label: 'Close the group', click: () => tabs.forEach(t => t.close()) },
    ], win);
  }
  /** A folder on the bookmarks bar, folded out. */
  folder(win: Win, id: number) {
    const all = this.k.store.bookmarks(), items = (parent: number): Item[] => {
      const inside = all.filter(b => b.parent === parent);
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
    const { k } = this, win = tab.win, wc = tab.wc, items: Item[] = [];
    if (!wc) return;
    const { settings } = k.store, engine = settings.engine === 'custom' ? 'your search engine' : ENGINES[settings.engine]?.name;
    if (p.misspelledWord) items.push(...p.dictionarySuggestions.slice(0, 5).map(s => ({ label: s, click: () => wc.replaceMisspelling(s) })), { label: 'Add to dictionary', click: () => { wc.session.addWordToSpellCheckerDictionary(p.misspelledWord); } }, LINE);
    if (isWeb(p.linkURL)) items.push(
      { label: 'Open link in a new tab', click: () => { win.open(p.linkURL, { opener: tab, show: false }); } }, { label: 'Open link in a new window', click: () => { k.openWindow({ url: p.linkURL, private: win.private }); } },
      { label: 'Open link in a private window', click: () => { k.openWindow({ url: p.linkURL, private: true }); } }, LINE,
      { label: 'Save link as…', click: () => { k.downloads.askFor(p.linkURL); wc.downloadURL(p.linkURL); } }, { label: 'Copy link address', click: () => clipboard.writeText(p.linkURL) }, LINE);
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
    if (p.isEditable) items.push({ role: 'undo' }, { role: 'redo' }, LINE, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'pasteAndMatchStyle', label: 'Paste as plain text' }, { role: 'selectAll' }, LINE);
    else if (text) items.push({ role: 'copy' }, { label: `Search ${engine} for “${short(text)}”`, click: () => { win.open(searchUrl(text.slice(0, 500), settings), { opener: tab }); } }, { label: 'Print…', click: () => wc.print({}, () => {}) }, LINE);
    if (!p.linkURL && p.mediaType === 'none' && !p.isEditable && !text) items.push(
      { label: 'Back', ...key('Alt+Left'), enabled: tab.canBack, click: () => tab.step(-1) }, { label: 'Forward', ...key('Alt+Right'), enabled: tab.canForward, click: () => tab.step(1) }, { label: 'Reload', ...key('Ctrl+R'), click: () => tab.reload() }, LINE,
      { label: 'Save page as…', ...key('Ctrl+S'), click: () => void k.savePage(tab) }, { label: 'Print…', ...key('Ctrl+P'), click: () => wc.print({}, () => {}) },
      ...(win.private || tab.copy ? [] : [{ label: 'Remember this page now', click: () => { void k.memory.remember(tab); } }]), LINE);
    if (tab.pointed && !tab.copy && !win.private) { const selector = tab.pointed; items.push({ label: 'Remove this for good', click: () => { void k.removeForGood(tab, selector); } }); }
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
