import { Menu, dialog, shell, type BaseWindow, type Input, type MenuItemConstructorOptions, type WebContents } from 'electron';
import { join } from 'node:path';
import { dataApi, groupId } from './extdata.ts';
import { Extensions, popupView, type ExtensionHost } from './extensions.ts';
import type { ExtensionSupport, Kudzu } from './kudzu.ts';
import type { Tab } from './tab.ts';
import type { Win } from './window.ts';
import { SidePanel } from './sidepanel.ts';
import { Sites } from './sites.ts';
import { searchUrl } from '../shared/settings.ts';

/** Kudzu as Chrome extensions see it. They live in the kept session only: private windows have none. */
export function extensionSupport(k: Kudzu, preload: string): ExtensionSupport & { ready: Promise<void> } {
  const { main } = k.sites, open = () => [...k.windows].filter(w => !w.private);
  const winOf = (base: BaseWindow | undefined) => open().find(w => w.base === base), tabOf = (wc: WebContents) => k.byContents.get(wc.id);
  const host: ExtensionHost = {
    tabs: () => open().flatMap(w => w.tabs.filter(t => t.wc && t.copy === null).map(t => ({ contents: t.wc!, window: w.base, active: t === w.active, pinned: t.pinned, group: groupId(w, t.group), opener: t.opener?.wc ?? undefined }))),
    windows: () => open().map(w => w.base),
    windowOf: wc => tabOf(wc)?.win.base ?? open().find(w => w.popover?.view.webContents === wc || w.beside?.view.webContents === wc)?.base ?? null,
    async openTab({ url, active = true, window, index, pinned, opener }) {
      const win = winOf(window) ?? k.normal, from = opener && tabOf(opener);
      const at = index === undefined ? undefined : index < 0 ? win.tabs.length : win.tabs.indexOf(win.tabs.filter(t => t.wc)[index]!);
      const tab = win.add({ url: url && url !== 'chrome://newtab/' ? url : undefined, opener: from?.win === win ? from : null, show: active, index: at === -1 ? undefined : at });
      if (pinned) win.move(tab, null, null, true);
      tab.wake();
      return tab.wc!;
    },
    selectTab: wc => { const t = tabOf(wc); if (t) t.win.show(t); },
    closeTab: wc => tabOf(wc)?.close(true),
    dropTab: wc => { const t = tabOf(wc); if (!t) return; if (t.win.tabs.length > 1) return t.close(true); t.sleep(); t.entries = []; t.index = -1; t.url = ''; t.goInner('start'); }, // the last tab of a window stays, or the window would go too
    moveTab(wc, { window, index }) {
      const t = tabOf(wc), to = winOf(window) ?? t?.win;
      if (!t || !to) return;
      if (to !== t.win) return to.take(t, index < 0 ? to.tabs.length : index);
      const others = to.tabs.filter(o => o !== t), before = index < 0 ? null : others[index] ?? null;
      to.move(t, before, before?.group ?? null);
    },
    pinTab: (wc, on) => { const t = tabOf(wc); if (t) t.win.move(t, null, null, on); },
    async openWindow({ url, focused = true, width, height }) {
      const front = k.front, win = k.openWindow({ url });
      if (width && height) win.base.setSize(width, height);
      if (!focused) front?.base.focus();
      win.active?.wake();
      return win.base;
    },
    closeWindow: base => winOf(base)?.close(),
    showPopup({ id, url, window }) { const win = winOf(window); win?.setPopover(id, (onSize, onClose) => popupView({ session: main, url, host, onSize, onClose })); },
    showPanel({ id, title, url, window }) {
      const win = winOf(window);
      if (!win || win.popup) return;
      if (win.beside?.id === id) win.beside.go(url); else new SidePanel(win, { id, title, url }, onClose => popupView({ session: main, url, host, onClose }));
    },
    hidePanel: (id, window) => { for (const w of open()) if (w.beside?.id === id && (!window || w.base === window)) w.beside.close(); },
    async confirm({ message, detail, ok }) { const { response } = await dialog.showMessageBox(k.normal.base, { message, detail, buttons: [ok, 'Cancel'], defaultId: 1, cancelId: 1 }); return response === 0; },
    changed: () => {
      if (loaded) for (const { origin } of k.store.all<{ origin: string }>("select distinct origin from permissions where origin like 'chrome-extension:%'")) if (!ext.list(null).some(x => origin.endsWith(x.id))) k.store.run('delete from permissions where origin=?', origin);
      if (loaded) { void k.sites.listen(); void data.changed(); } for (const w of open()) w.pushSoon(); },
    searchUrl: text => searchUrl(text, k.store.settings),
  };
  const ext = new Extensions({ session: main, dir: join(k.dir, 'extensions'), host, preload });
  const data = dataApi(k, ext);
  let loaded = false, soon: NodeJS.Timeout | null = null;
  const pushed = () => { soon ??= setTimeout(() => { soon = null; data.pushed(); }, 30); };
  k.sites.guardFrom(join(preload, '..'));
  /** The panel follows the tab in front: another page for it, or none. */
  const follow = (win: Win) => { const p = win.beside, wc = win.active?.wc; if (!p || !wc) return; const url = ext.info(p.id).enabled ? ext.panelFor(p.id, wc.id) : null; if (url) p.go(url); else p.close(); };
  ext.panelChanged = id => { for (const w of open()) if (w.beside?.id === id) follow(w); };
  /** Once a day, and only while something is installed from the store. */
  const DAY = 864e5, hour = Number(process.env.KUDZU_TEST && process.env.KUDZU_UPDATE_MS) || 36e5;
  const daily = async () => {
    const last = Number(k.store.one<{ value: string }>("select value from settings where key='extensionsCheckedAt'")?.value ?? 0);
    if (!k.store.settings.updateExtensions || Date.now() - last < DAY || !ext.running().some(x => x.store)) return;
    await ext.update(true).then(() => { k.store.run("insert or replace into settings values('extensionsCheckedAt', ?)", String(Date.now())); }, e => console.error('extensions: no word from the store:', e.message)); // then again in an hour
  };
  setTimeout(() => void daily(), Math.min(hour, 60_000)); setInterval(() => void daily(), hour);
  const click = (win: Win, id: string, tab: Tab) => { // pressing the button of a pop-up that is open closes it; losing the focus has already done so
    if (win.popover?.id === id) return win.closePopover();
    if (win.beside?.id === id && tab.wc && ext.panelClick(id, tab.wc)) return win.beside.close();
    if (win.lastPopover.id === id && Date.now() - win.lastPopover.at < 350) return;
    tab.wake();
    ext.click(id, tab.wc!);
  };
  return {
    ready: Promise.race([ext.load(), new Promise<void>(r => setTimeout(r, 5000))]).then(() => { loaded = true; void data.changed(); return k.sites.listen(); }).catch(e => console.error('extensions:', e.message)),
    tabAdded: wc => { ext.tabAdded(wc); const { id } = wc; wc.on('did-navigate', (_e, url) => k.sites.guard?.page(id, url)); wc.once('destroyed', () => k.sites.guard?.page(id, null)); }, tabSelected: wc => { ext.tabSelected(wc); const w = tabOf(wc)?.win; if (w) follow(w); }, newTab: () => ext.newTab(),
    omnibox: text => ext.keyword(text) && ext.typed(text).then(r => r ? [{ kind: 'extension' as const, title: r.first, detail: r.name, url: `${r.id} ${r.rest}`, icon: r.icon }, ...r.more.map(m => ({ kind: 'extension' as const, title: m.description, detail: '', url: `${r.id} ${m.content}`, icon: r.icon }))] : []), tabsMoved: () => { ext.tabsMoved(); pushed(); }, filtering: () => ext.filtering, watching: () => ext.watching, stopped: (tab, n) => ext.stopped(tab, n),
    list: wc => (pushed(), ext.list(wc)).map(x => ({ ...x, allowed: k.sites.permissions(`chrome-extension://${x.id}`).filter(p => p.allow).map(({ what }) => ({ what, text: Sites.asks[what] ?? what })) })), contextMenuItems: (wc, p) => ext.contextMenuItems(wc, p), shortcut: (i: Input, wc) => ext.shortcut(i, wc), flush: () => ext.flush(),
    async act(name, args, tab) {
      const id = String(args[0] ?? ''), info = () => ext.info(id);
      switch (name) {
        case 'install': return await ext.installFromStore(id) ? 'Installed.' : null;
        case 'unpacked': { const { filePaths } = await dialog.showOpenDialog(k.normal.base, { properties: ['openDirectory'], title: 'A folder with a manifest.json in it' }); return filePaths[0] && await ext.loadUnpacked(filePaths[0]) ? 'Loaded.' : null; }
        case 'update': { const done = await ext.update(); return done.length ? `Updated: ${done.join(', ')}.` : 'Everything is up to date.'; }
        case 'detail': { const d = ext.detail(id); return { ...d, panel: !!ext.panelFor(id, tab?.wc?.id) }; }
        case 'reload': await ext.reload(id); return 'Loaded again.';
        case 'sites': return ext.setSites(id, Array.isArray(args[1]) ? args[1].map(String) : null);
        case 'keys': return ext.setKeys(id, String(args[1]), String(args[2] ?? ''));
        case 'newTab': return ext.setNewTab(id, !!args[1]);
        case 'forbid': return ext.forbid(id, String(args[1]));
        case 'folder': return shell.showItemInFolder(join(ext.detail(id).path, 'manifest.json'));
        case 'panel': if (tab && !tab.win.private) { tab.wake(); ext.openPanel(id, tab.wc!); } return;
        case 'unpanel': return tab?.win.beside?.close();
        case 'panelWidth': return k.set('panel', Math.max(260, Math.min(900, Math.round(Number(args[0]) || 380))));
        case 'omni': return ext.entered(id, String(args[1] ?? ''), !!args[2]);
        case 'inspect': { // its pop-up, with the developer tools beside it
          if (!tab || tab.win.private || !info().hasPopup) return;
          click(tab.win, id, tab); const p = tab.win.popover; if (p?.id === id) p.view.webContents.openDevTools({ mode: 'detach' }); return;
        }
        case 'enable': return ext.setEnabled(id, !!args[1]);
        case 'pin': return ext.setPinned(id, !!args[1]);
        case 'disallow': k.store.run('delete from permissions where origin=? and what=?', `chrome-extension://${id}`, String(args[1])); return k.pushAll();
        case 'remove': { if (!await host.confirm({ message: `Remove ${info().name}?`, detail: 'What it stored goes too.', ok: 'Remove' })) return; return ext.remove(id); }
        case 'options': { const { optionsUrl } = info(); if (optionsUrl) k.normal.add({ url: optionsUrl }); return; }
        case 'click': if (tab && !tab.win.private) { tab.win.setOverlay(null); click(tab.win, id, tab); } return;
        case 'menu': {
          if (!tab?.wc) return;
          const x = info(), items: MenuItemConstructorOptions[] = [...ext.actionMenuItems(id, tab.wc) as unknown as MenuItemConstructorOptions[], { type: 'separator' }, { label: x.name, enabled: false }, ...(x.optionsUrl ? [{ label: 'Options', click: () => { k.normal.add({ url: x.optionsUrl! }); } }] : []),
            { label: x.pinned ? 'Unpin' : 'Pin to the bar', click: () => ext.setPinned(id, !x.pinned) }, ...(ext.panelFor(id, tab.wc.id) ? [{ label: tab.win.beside?.id === id ? 'Close its side panel' : 'Open its side panel', click: () => { if (tab.win.beside?.id === id) tab.win.beside.close(); else ext.openPanel(id, tab.wc!); } }] : []), { label: 'Manage extensions', click: () => k.inner(tab.win, 'extensions') }];
          k.menus.last = items;
          if (!process.env.KUDZU_TEST) Menu.buildFromTemplate(items).popup({ window: tab.win.base });
        }
      }
    },
  };
}
