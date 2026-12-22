import { Menu, dialog, type BaseWindow, type Input, type MenuItemConstructorOptions, type WebContents } from 'electron';
import { join } from 'node:path';
import { Extensions, popupView, type ExtensionHost } from './extensions.ts';
import type { ExtensionSupport, Kudzu } from './kudzu.ts';
import type { Tab } from './tab.ts';
import type { Win } from './window.ts';
import { Sites } from './sites.ts';
import { searchUrl } from '../shared/settings.ts';

/** Kudzu as Chrome extensions see it. They live in the kept session only: private windows have none. */
export function extensionSupport(k: Kudzu, preload: string): ExtensionSupport & { ready: Promise<void> } {
  const { main } = k.sites, open = () => [...k.windows].filter(w => !w.private);
  const winOf = (base: BaseWindow | undefined) => open().find(w => w.base === base), tabOf = (wc: WebContents) => k.byContents.get(wc.id);
  const host: ExtensionHost = {
    tabs: () => open().flatMap(w => w.tabs.filter(t => t.wc && t.copy === null).map(t => ({ contents: t.wc!, window: w.base, active: t === w.active, pinned: t.pinned, opener: t.opener?.wc ?? undefined }))),
    windowOf: wc => tabOf(wc)?.win.base ?? open().find(w => w.popover?.view.webContents === wc)?.base ?? null,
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
    async confirm({ message, detail, ok }) { const { response } = await dialog.showMessageBox(k.normal.base, { message, detail, buttons: [ok, 'Cancel'], defaultId: 1, cancelId: 1 }); return response === 0; },
    changed: () => {
      if (known) for (const { origin } of k.store.all<{ origin: string }>("select distinct origin from permissions where origin like 'chrome-extension:%'")) if (!ext.list(null).some(x => origin.endsWith(x.id))) k.store.run('delete from permissions where origin=?', origin);
      k.sites.listen(); for (const x of ext.filtering) if (known && !known.has(x.id)) { known.add(x.id); if (bringsRules(x.id)) void whoFilters(x.name); } for (const w of open()) w.pushSoon(); },
    searchUrl: text => searchUrl(text, k.store.settings),
  };
  const ext = new Extensions({ session: main, dir: join(k.dir, 'extensions'), host, preload });
  let known: Set<string> | null = null; // blockers that have been asked about
  /** A blocker brings lists of rules. Others, as script managers, may make a rule or two for their own needs: not worth giving up the shield for. */
  const bringsRules = (id: string) => !!main.extensions.getExtension(id)?.manifest.declarative_net_request?.rule_resources?.length;
  /** A blocker was installed: it can only work if the shield stands aside. */
  const whoFilters = async (name: string) => {
    if (k.store.settings.filter === 'extensions') return;
    const { response } = await dialog.showMessageBox(k.normal.base, { message: `Let ${name} filter requests?`, buttons: ['Let it filter', 'Keep the shield'], defaultId: 0, cancelId: 1,
      detail: 'Only one can: Kudzu’s own shield, or your extensions. With extensions, Kudzu no longer counts what was stopped, sends no privacy signal, and tries https first only for addresses you type. You can change this in the settings.' });
    if (response === 0) k.set('filter', 'extensions');
  };
  const click = (win: Win, id: string, tab: Tab) => { // pressing the button of a pop-up that is open closes it; losing the focus has already done so
    if (win.popover?.id === id) return win.closePopover();
    if (win.lastPopover.id === id && Date.now() - win.lastPopover.at < 350) return;
    tab.wake();
    ext.click(id, tab.wc!);
  };
  return {
    ready: Promise.race([ext.load(), new Promise<void>(r => setTimeout(r, 5000))]).then(() => { known = new Set(ext.filtering.map(x => x.id)); k.sites.listen(); }).catch(e => console.error('extensions:', e.message)),
    tabAdded: wc => ext.tabAdded(wc), tabSelected: wc => ext.tabSelected(wc), tabsMoved: () => ext.tabsMoved(), filtering: () => ext.filtering,
    list: wc => ext.list(wc).map(x => ({ ...x, allowed: k.sites.permissions(`chrome-extension://${x.id}`).filter(p => p.allow).map(({ what }) => ({ what, text: Sites.asks[what] ?? what })) })), contextMenuItems: (wc, p) => ext.contextMenuItems(wc, p), shortcut: (i: Input, wc) => ext.shortcut(i, wc), flush: () => ext.flush(),
    async act(name, args, tab) {
      const id = String(args[0] ?? ''), info = () => ext.info(id);
      switch (name) {
        case 'install': return await ext.installFromStore(id) ? 'Installed.' : null;
        case 'unpacked': { const { filePaths } = await dialog.showOpenDialog(k.normal.base, { properties: ['openDirectory'], title: 'A folder with a manifest.json in it' }); return filePaths[0] && await ext.loadUnpacked(filePaths[0]) ? 'Loaded.' : null; }
        case 'update': { const done = await ext.update(); return done.length ? `Updated: ${done.join(', ')}.` : 'Everything is up to date.'; }
        case 'enable': return ext.setEnabled(id, !!args[1]);
        case 'pin': return ext.setPinned(id, !!args[1]);
        case 'disallow': k.store.run('delete from permissions where origin=? and what=?', `chrome-extension://${id}`, String(args[1])); return k.pushAll();
        case 'remove': { if (!await host.confirm({ message: `Remove ${info().name}?`, detail: 'What it stored goes too.', ok: 'Remove' })) return; return ext.remove(id); }
        case 'options': { const { optionsUrl } = info(); if (optionsUrl) k.normal.add({ url: optionsUrl }); return; }
        case 'click': if (tab && !tab.win.private) { tab.win.setOverlay(null); click(tab.win, id, tab); } return;
        case 'menu': {
          if (!tab?.wc) return;
          const x = info(), items: MenuItemConstructorOptions[] = [...ext.actionMenuItems(id, tab.wc) as unknown as MenuItemConstructorOptions[], { type: 'separator' }, { label: x.name, enabled: false }, ...(x.optionsUrl ? [{ label: 'Options', click: () => { k.normal.add({ url: x.optionsUrl! }); } }] : []),
            { label: x.pinned ? 'Unpin' : 'Pin to the bar', click: () => ext.setPinned(id, !x.pinned) }, { label: 'Manage extensions', click: () => k.inner(tab.win, 'extensions') }];
          k.menus.last = items;
          if (!process.env.KUDZU_TEST) Menu.buildFromTemplate(items).popup({ window: tab.win.base });
        }
      }
    },
  };
}
