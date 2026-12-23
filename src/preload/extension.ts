// Runs before every extension page and extension worker, and fills in the parts of chrome.* that Electron does not have.
// On the Chrome Web Store it answers the store's own questions, so that "Add to Chrome" works. Everywhere else it does nothing.
import { contextBridge, ipcRenderer } from 'electron';

type Reply = { value?: unknown; error?: string };
type Invoke = (name: string, args: unknown[]) => Promise<Reply>;
type Bridge = { invoke: Invoke; listen: (event: string, on: boolean) => void; receive: (fn: (event: string, args: unknown[], reply?: string) => void) => void; reply: (id: string, value: unknown, none?: boolean) => void };

const bridge: Bridge = {
  invoke: (name, args) => ipcRenderer.invoke('crx', name, args),
  listen: (event, on) => ipcRenderer.send('crx-listen', event, on),
  receive: fn => { ipcRenderer.on('crx-event', (_e, event, args, reply) => fn(event, args, reply)); },
  reply: (id, value, none) => ipcRenderer.send('crx-reply', id, value, none),
};

/** Runs in the extension's own world: it is sent there as text, so it can use nothing from outside itself. */
function chromeApi({ invoke, listen, receive, reply }: Bridge) {
  const g = globalThis as any, roots: any[] = [g.chrome, g.browser].filter(Boolean), native = g.chrome;
  if (!native?.runtime?.id) return;
  const manifest = native.runtime.getManifest(), page = typeof document !== 'undefined';
  const may = (...names: string[]) => names.some(n => manifest.permissions?.includes(n));
  const set = (on: any, key: string, value: unknown) => Object.defineProperty(on, key, { value, configurable: true, enumerable: true, writable: true });
  /** chrome.x and browser.x are the same object where Electron has x, so they stay so. */
  const put = (name: string, members: Record<string, unknown>) => {
    const space = native[name] ?? {};
    for (const key of Object.keys(members)) set(space, key, members[key]);
    for (const root of roots) if (root[name] !== space) set(root, name, space);
  };

  // Calls: a promise, or a callback with chrome.runtime.lastError.
  const answer = (work: Promise<unknown>, callback?: (v?: unknown) => void) => {
    if (!callback) return work;
    work.then(v => callback(v), e => {
      set(native.runtime, 'lastError', { message: String(e?.message ?? e) });
      try { callback(); } finally { delete native.runtime.lastError; }
    });
  };
  const ask = async (name: string, args: unknown[]) => {
    const r = await invoke(name, args);
    if (r.error !== undefined) throw new Error(r.error);
    return r.value;
  };
  const split = (args: any[]) => ({ callback: typeof args.at(-1) === 'function' ? args.pop() : undefined, args });
  const call = (name: string, map: (args: any[]) => unknown[] | Promise<unknown[]> = a => JSON.parse(JSON.stringify(a))) => (...all: any[]) => {
    const { callback, args } = split(all);
    return answer((async () => ask(name, await map(args)))(), callback);
  };
  const calls = (space: string, names: string): Record<string, any> => Object.fromEntries(names.split(' ').map(n => [n, call(`${space}.${n}`)]));
  const fixed = (value?: unknown) => (...all: any[]) => answer(Promise.resolve(value), split(all).callback);
  const refuse = (why: string) => (...all: any[]) => answer(Promise.reject(new Error(why)), split(all).callback);

  // Events. One that arrives while a worker is still starting waits for its listener.
  const known = new Map<string, { fire(args: any[], id?: string): void }>();
  const matches = (filter: any, details: any) => {
    if (!filter?.url || !details?.url) return true;
    let u: URL; try { u = new URL(details.url); } catch { return false; }
    const text: Record<string, string> = { host: '.' + u.hostname, path: u.pathname, query: u.search.slice(1), url: u.href.replace(/#.*/, '') };
    return filter.url.some((f: any) => Object.entries<any>(f).every(([key, want]) => {
      if (key === 'schemes') return want.includes(u.protocol.slice(0, -1));
      if (key === 'ports') return want.flat().includes(+(u.port || (u.protocol === 'https:' ? 443 : 80)));
      const [, part, how] = /^(host|path|query|url|originAndPath)(\w+)$/.exec(key) ?? [];
      const have = part === 'originAndPath' ? u.origin + u.pathname : text[part!] ?? '';
      if (how === 'Contains') return have.includes(want);
      if (how === 'Equals') return have === (part === 'host' ? '.' + want : want);
      if (how === 'Prefix') return have.startsWith(part === 'host' ? '.' + want : want);
      if (how === 'Suffix') return have.endsWith(want);
      try { return new RegExp(want).test(have); } catch { return false; }
    }));
  };
  const event = (name: string) => {
    const listeners = new Map<any, any>();
    let early: any[][] = [];
    const run = (fn: any, filter: any, args: any[]) => { if (matches(filter, args[0])) try { return fn(...args); } catch (e) { (g.reportError ?? console.error)(e); } };
    known.set(name, { fire(args, id) {
      if (id !== undefined) {
        // A message that wants an answer: the first listener to give one wins, and a page with none to give leaves it to the others.
        let done = false, waiting = false;
        const send = (value: unknown, none = false) => { if (!done) { done = true; reply(id, value === undefined ? null : JSON.parse(JSON.stringify(value)), none); } };
        for (const [fn, filter] of listeners) { const r = run(fn, filter, [...args, (value: unknown) => send(value)]); if (r === true) waiting = true; else if (typeof r?.then === 'function') { waiting = true; r.then((v: unknown) => send(v), () => send(undefined, true)); } }
        if (!waiting) send(undefined, true);
      } else if (listeners.size) for (const [fn, filter] of [...listeners]) run(fn, filter, args);
      else { early.push(args); setTimeout(() => { early = []; }, 3000); }
    } });
    return {
      addListener(fn: any, filter?: any) {
        if (typeof fn !== 'function') throw new TypeError('A listener must be a function');
        if (!listeners.size) listen(name, true);
        listeners.set(fn, filter);
        const held = early; early = [];
        if (held.length) queueMicrotask(() => held.forEach(args => run(fn, filter, args)));
      },
      removeListener(fn: any) { if (listeners.delete(fn) && !listeners.size) listen(name, false); },
      hasListener: (fn: any) => listeners.has(fn), hasListeners: () => listeners.size > 0,
      addRules() {}, removeRules() {}, getRules: fixed([]),
    };
  };
  const events = (space: string, names: string) => Object.fromEntries(names.split(' ').map(n => [n, event(`${space}.${n}`)]));
  const lost = new Map<string, any[][]>(); // what a line said before its port was made
  receive((name, args, id) => {
    const to = known.get(name);
    if (to) to.fire(args, id); else if (name.startsWith('port ')) { lost.set(name, [...lost.get(name) ?? [], args]); setTimeout(() => lost.delete(name), 5000); }
  });
  /** One end of a line that Kudzu holds the other end of. */
  const port = (id: string, name: string, sender?: unknown, ready: Promise<unknown> = Promise.resolve()) => {
    const hook = () => { const all = new Set<any>(); return { all, api: { addListener: (f: any) => { all.add(f); }, removeListener: (f: any) => { all.delete(f); }, hasListener: (f: any) => all.has(f), hasListeners: () => all.size > 0 } }; };
    const message = hook(), gone = hook(), key = `port ${id}`, each = (all: Set<any>, ...args: any[]) => { for (const f of [...all]) try { f(...args); } catch (e) { (g.reportError ?? console.error)(e); } };
    let open = true;
    const end = (why?: string) => {
      if (!open) return;
      open = false; known.delete(key);
      if (why) set(native.runtime, 'lastError', { message: why });
      try { each(gone.all, p); } finally { if (why) delete native.runtime.lastError; }
    };
    const p = { name, ...(sender ? { sender } : {}), onMessage: message.api, onDisconnect: gone.api,
      postMessage(m: unknown) { if (!open) throw new Error('Attempting to use a disconnected port object'); const copy = m === undefined ? null : JSON.parse(JSON.stringify(m)); void ready.then(() => ask('port.post', [id, copy])).catch(() => {}); },
      disconnect() { if (open) { open = false; known.delete(key); void ready.then(() => ask('port.close', [id])).catch(() => {}); } } };
    known.set(key, { fire([kind, value]) { if (kind === 'message') each(message.all, value, p); else end(value); } });
    ready.catch(e => end(e.message));
    for (const args of lost.get(key) ?? []) queueMicrotask(() => known.get(key)?.fire(args));
    lost.delete(key);
    return p;
  };

  // The toolbar button
  const pixels = async (args: any[]) => {
    const details = { ...args[0] }, images = details.imageData, plain = (i: ImageData) => ({ width: i.width, height: i.height, data: new Uint8Array(i.data) });
    delete details.imageData;
    // A relative path is relative to the page or worker that asks, as in Chrome.
    const full = (p: string) => new URL(p, location.href).href;
    if (typeof details.path === 'string') details.path = full(details.path);
    else if (details.path) details.path = Object.fromEntries(Object.entries<string>(details.path).map(([k, p]) => [k, full(p)]));
    if (images) details.images = 'data' in images ? [plain(images)] : Object.values<ImageData>(images).map(plain);
    return [details];
  };
  const action: Record<string, any> = {
    ...calls('action', 'setTitle getTitle setPopup getPopup setBadgeText getBadgeText setBadgeBackgroundColor getBadgeBackgroundColor setBadgeTextColor getBadgeTextColor enable disable isEnabled getUserSettings openPopup'),
    setIcon: call('action.setIcon', pixels), ...events('action', 'onClicked onUserSettingsChanged'),
  };
  if (manifest.action || manifest.manifest_version === 3) put('action', action);
  if (manifest.browser_action) put('browserAction', action);
  if (manifest.page_action) put('pageAction', { ...action, show: action.enable, hide: action.disable });

  put('tabs', {
    TAB_ID_NONE: -1, TAB_INDEX_NONE: -1, MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND: 2,
    ...calls('tabs', 'query get getCurrent create update remove reload move duplicate highlight goBack goForward captureVisibleTab discard group ungroup detectLanguage'),
    ...events('tabs', 'onCreated onUpdated onActivated onRemoved onMoved onAttached onDetached onReplaced onHighlighted'),
  });
  put('windows', { WINDOW_ID_NONE: -1, WINDOW_ID_CURRENT: -2, WindowState: { NORMAL: 'normal', MINIMIZED: 'minimized', MAXIMIZED: 'maximized', FULLSCREEN: 'fullscreen' }, CreateType: { NORMAL: 'normal', POPUP: 'popup', PANEL: 'panel' },
    ...calls('windows', 'get getCurrent getLastFocused getAll create update remove'), ...events('windows', 'onCreated onRemoved onFocusChanged onBoundsChanged') });
  put('commands', { ...calls('commands', 'getAll'), ...events('commands', 'onCommand onCommandChanged') });
  put('extension', { isAllowedIncognitoAccess: fixed(false), isAllowedFileSchemeAccess: fixed(false), getViews: () => page ? [g] : [] });
  put('permissions', { ...calls('permissions', 'contains getAll remove'), ...events('permissions', 'onAdded onRemoved'),
    request: call('permissions.request', a => [a[0], !page || !!g.navigator.userActivation?.isActive]) });

  put('runtime', {
    ...events('runtime', 'onInstalled onStartup'), openOptionsPage: call('runtime.openOptionsPage'),
    setUninstallURL: fixed(), requestUpdateCheck: fixed({ status: 'no_update' }),
    ...(may('nativeMessaging') ? {
      sendNativeMessage: call('native.send'),
      connectNative: (name: string) => { const id = g.crypto.randomUUID(); return port(id, '', undefined, ask('native.connect', [id, name])); },
    } : {}),
  });

  if (may('declarativeNetRequest', 'declarativeNetRequestWithHostAccess')) put('declarativeNetRequest', calls('declarativeNetRequest', 'setExtensionActionOptions'));
  if (may('declarativeNetRequest', 'declarativeNetRequestWithHostAccess') && manifest.declarative_net_request?.rule_resources?.length) {
    const { getEnabledRulesets, updateEnabledRulesets } = native.declarativeNetRequest;
    const first = ask('rules.first', []).then(async (change: any) => { if (change) await updateEnabledRulesets(change).then(() => ask('rules.done', [true]), (e: Error) => { console.error(e.message); return ask('rules.done', [false]); }); }).catch(() => {});
    const after = (does: any) => (...all: any[]) => { const { callback, args } = split(all); return answer(first.then(() => does(...args)), callback); };
    put('declarativeNetRequest', { getEnabledRulesets: after(getEnabledRulesets), updateEnabledRulesets: after(updateEnabledRulesets) });
  }
  if (may('contextMenus')) {
    const clicks = new Map<unknown, any>(), clicked = event('contextMenus.onClicked');
    let count = 0;
    clicked.addListener((info: any, tab: any) => clicks.get(info.menuItemId)?.(info, tab));
    const menus = {
      ContextType: Object.fromEntries('all page frame selection link editable image video audio launcher browser_action page_action action'.split(' ').map(c => [c.toUpperCase(), c])), ItemType: { NORMAL: 'normal', CHECKBOX: 'checkbox', RADIO: 'radio', SEPARATOR: 'separator' },
      ACTION_MENU_TOP_LEVEL_LIMIT: 6, ...calls('contextMenus', 'remove removeAll'), onClicked: clicked,
      create(props: any, callback?: any) {
        const { onclick, ...rest } = props, id = rest.id ?? ++count;
        if (onclick) clicks.set(id, onclick);
        const made = ask('contextMenus.create', [{ ...JSON.parse(JSON.stringify(rest)), id }]);
        if (callback) answer(made, callback); else made.catch(e => console.error('Unchecked runtime.lastError: ' + e.message));
        return id;
      },
      update: call('contextMenus.update', ([id, { onclick, ...rest }]) => { if (onclick) clicks.set(id, onclick); return [id, JSON.parse(JSON.stringify(rest))]; }),
    };
    put('contextMenus', menus);
  }
  if (may('webNavigation')) put('webNavigation', { ...calls('webNavigation', 'getFrame getAllFrames'),
    ...events('webNavigation', 'onBeforeNavigate onCommitted onDOMContentLoaded onCompleted onErrorOccurred onCreatedNavigationTarget onReferenceFragmentUpdated onHistoryStateUpdated onTabReplaced') });
  if (may('cookies')) put('cookies', { ...calls('cookies', 'get getAll set remove getAllCookieStores'), ...events('cookies', 'onChanged') });
  if (may('notifications')) put('notifications', { ...calls('notifications', 'create update clear getAll getPermissionLevel'), ...events('notifications', 'onClicked onClosed onButtonClicked onPermissionLevelChanged onShowSettings') });
  if (may('downloads')) put('downloads', { State: { IN_PROGRESS: 'in_progress', INTERRUPTED: 'interrupted', COMPLETE: 'complete' }, ...calls('downloads', 'download search cancel pause resume show showDefaultFolder open erase removeFile'), getFileIcon: fixed(''), setUiOptions: fixed(), setShelfEnabled: fixed(), acceptDanger: fixed(), ...events('downloads', 'onCreated onChanged onErased onDeterminingFilename') });
  if (may('search')) put('search', { Disposition: { CURRENT_TAB: 'CURRENT_TAB', NEW_TAB: 'NEW_TAB', NEW_WINDOW: 'NEW_WINDOW' }, ...calls('search', 'query') });
  if (may('sidePanel')) put('sidePanel', { ...calls('sidePanel', 'setOptions getOptions close setPanelBehavior getPanelBehavior'), open: call('sidePanel.open', a => [a[0], !page || !!g.navigator.userActivation?.isActive]), getLayout: fixed({ side: 'right' }), Side: { LEFT: 'left', RIGHT: 'right' }, ...events('sidePanel', 'onOpened onClosed') });
  if (may('identity')) put('identity', { getRedirectURL: (path = '') => `https://${native.runtime.id}.chromiumapp.org/${path.replace(/^\//, '')}`, ...calls('identity', 'launchWebAuthFlow'),
    getProfileUserInfo: fixed({ email: '', id: '' }), getAuthToken: refuse('There is no Google account in this browser'), removeCachedAuthToken: fixed(), clearAllCachedAuthTokens: fixed(), ...events('identity', 'onSignInChanged') });

  if (may('userScripts')) {
    put('userScripts', { ExecutionWorld: { MAIN: 'MAIN', USER_SCRIPT: 'USER_SCRIPT' }, ...calls('userScripts', 'register update unregister getScripts configureWorld resetWorldConfiguration getWorldConfigurations execute') });
    const lines = event('runtime.onUserScriptConnect'), listeners = new Map<any, any>();
    put('runtime', { ...events('runtime', 'onUserScriptMessage'), onUserScriptConnect: { ...lines, hasListener: (f: any) => listeners.has(f),
      addListener(f: any) { if (!listeners.size) lines.addListener(({ line, name, sender }: any) => { const p = port(line, name, sender); for (const l of listeners.keys()) l(p); }); listeners.set(f, f); }, removeListener(f: any) { listeners.delete(f); } } });
    // A message to a tab has to reach the user scripts there too, which Electron does not know about.
    const send = native.tabs.sendMessage;
    put('tabs', { sendMessage(...all: any[]) {
      const { callback, args: [tab, message, options] } = split(all);
      const both = [send(tab, message, options ?? {}), ask('userScripts.message', JSON.parse(JSON.stringify([tab, message, options ?? {}])))];
      return answer(Promise.any(both).catch((e: AggregateError) => { throw e.errors[0]; }), callback);
    } });
  }

  // The browser's own data and settings
  if (may('history')) put('history', { ...calls('history', 'search getVisits addUrl deleteUrl deleteRange deleteAll'), ...events('history', 'onVisited onVisitRemoved') });
  if (may('bookmarks')) put('bookmarks', { MAX_WRITE_OPERATIONS_PER_HOUR: 1e6, MAX_SUSTAINED_WRITE_OPERATIONS_PER_MINUTE: 1e6, ...calls('bookmarks', 'getTree getRecent search get getChildren getSubTree create update move remove removeTree'), ...events('bookmarks', 'onCreated onRemoved onChanged onMoved onChildrenReordered onImportBegan onImportEnded') });
  if (may('sessions')) put('sessions', { MAX_SESSION_RESULTS: 25, ...calls('sessions', 'getRecentlyClosed restore'), getDevices: fixed([]), ...events('sessions', 'onChanged') });
  if (may('topSites')) put('topSites', calls('topSites', 'get'));
  if (may('tabGroups')) put('tabGroups', { TAB_GROUP_ID_NONE: -1, Color: Object.fromEntries('grey blue red yellow green pink purple cyan orange'.split(' ').map(c => [c.toUpperCase(), c])), ...calls('tabGroups', 'query get update move'), ...events('tabGroups', 'onCreated onRemoved onUpdated onMoved') });
  const setting = (name: string) => ({ ...Object.fromEntries(['get', 'set', 'clear'].map(does => [does, call(`setting.${does}`, ([details]) => [name, JSON.parse(JSON.stringify(details ?? {}))])])), onChange: event(`${name}.onChange`) });
  const settings = (space: string, names: string) => Object.fromEntries(names.split(' ').map(n => [n, setting(`${space}.${n}`)]));
  if (may('privacy')) put('privacy', { IPHandlingPolicy: { DEFAULT: 'default', DEFAULT_PUBLIC_AND_PRIVATE_INTERFACES: 'default_public_and_private_interfaces', DEFAULT_PUBLIC_INTERFACE_ONLY: 'default_public_interface_only', DISABLE_NON_PROXIED_UDP: 'disable_non_proxied_udp' },
    network: settings('privacy.network', 'networkPredictionEnabled webRTCIPHandlingPolicy'), websites: settings('privacy.websites', 'hyperlinkAuditingEnabled referrersEnabled doNotTrackEnabled thirdPartyCookiesAllowed protectedContentEnabled topicsEnabled fledgeEnabled adMeasurementEnabled relatedWebsiteSetsEnabled'),
    services: settings('privacy.services', 'passwordSavingEnabled autofillEnabled autofillAddressEnabled autofillCreditCardEnabled searchSuggestEnabled spellingServiceEnabled safeBrowsingEnabled translationServiceEnabled alternateErrorPagesEnabled safeBrowsingExtendedReportingEnabled') });
  if (may('proxy')) put('proxy', { Mode: Object.fromEntries('direct auto_detect pac_script fixed_servers system'.split(' ').map(m => [m.toUpperCase(), m])), settings: setting('proxy.settings'), onProxyError: event('proxy.onProxyError') });
  // Nothing is behind this one. It is here because some add listeners to it on their first lines and stop if it is missing.
  if (may('fontSettings')) put('fontSettings', { getFontList: fixed([]), ...events('fontSettings', 'onFontChanged onDefaultFontSizeChanged'), ...Object.fromEntries('getFont getDefaultFontSize getDefaultFixedFontSize getMinimumFontSize'.split(' ').map(n => [n, fixed({ levelOfControl: 'not_controllable' })])) });
  if (manifest.omnibox) {
    const changed = event('omnibox.onInputChanged'), listeners = new Map<any, any>();
    put('omnibox', { OnInputEnteredDisposition: { CURRENT_TAB: 'currentTab', NEW_BACKGROUND_TAB: 'newBackgroundTab', NEW_FOREGROUND_TAB: 'newForegroundTab' }, DescriptionStyleType: { DIM: 'dim', MATCH: 'match', URL: 'url' }, setDefaultSuggestion: call('omnibox.setDefaultSuggestion'), ...events('omnibox', 'onInputStarted onInputEntered onInputCancelled onDeleteSuggestion'),
      onInputChanged: { ...changed, addListener(f: any) { const fn = (text: string, id: number) => f(text, (all: unknown) => { void ask('omnibox.suggest', [id, JSON.parse(JSON.stringify(all ?? []))]).catch(() => {}); }); listeners.set(f, fn); changed.addListener(fn); }, removeListener(f: any) { changed.removeListener(listeners.get(f)); listeners.delete(f); }, hasListener: (f: any) => listeners.has(f) } });
  }

  // /_favicon/ is an address Electron never answers, and a page can wait on it for ever.
  if (may('favicon')) {
    const asked = (url: unknown) => { try { const u = new URL(String(url), g.location.href); return u.origin === g.location.origin && u.pathname === '/_favicon/' ? u.searchParams.get('pageUrl') ?? '' : null; } catch { return null; } };
    const icon = (of: string) => ask('favicon.get', [of]) as Promise<string>, fetch = g.fetch;
    set(g, 'fetch', async (what: any, how?: any) => {
      const of = asked(what?.url ?? what); if (of === null) return fetch(what, how);
      const [head, data] = (await icon(of)).split(',') as [string, string];
      return new Response(Uint8Array.from(atob(data), c => c.charCodeAt(0)), { headers: { 'content-type': head.slice(5).split(';')[0]! } });
    });
    if (page) {
      const proto = HTMLImageElement.prototype, src = Object.getOwnPropertyDescriptor(proto, 'src')!, latest = new WeakMap<HTMLImageElement, unknown>();
      const show = (img: HTMLImageElement, of: string, still: () => boolean) => void icon(of).then(data => { if (still()) src.set!.call(img, data); }, () => {});
      Object.defineProperty(proto, 'src', { ...src, set(this: HTMLImageElement, url) { latest.set(this, url); const of = asked(url); if (of === null) src.set!.call(this, url); else show(this, of, () => latest.get(this) === url); } });
      const look = (n: Node) => { for (const img of n instanceof HTMLImageElement ? [n] : n instanceof Element ? n.querySelectorAll('img') : []) { const at = img.getAttribute('src'), of = at && asked(at); if (typeof of === 'string') show(img, of, () => img.getAttribute('src') === at); } };
      new MutationObserver(all => { for (const m of all) if (m.type === 'attributes') look(m.target); else m.addedNodes.forEach(look); }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['src'] });
    }
  }

  // Kudzu's own: empty the extension's storage before it is removed.
  known.set('kudzu.wipe', { fire(_args, id) { void Promise.allSettled([native.storage?.local.clear(), native.storage?.sync.clear()]).then(() => reply(id!, true)); } });
}

/** What the store's page asks Chrome through chrome.webstorePrivate and chrome.management. */
function storeApi({ invoke, receive }: Bridge) {
  const g = globalThis as any, ask = (name: string) => (...args: any[]) => {
    const callback = typeof args.at(-1) === 'function' ? args.pop() : undefined;
    const p = invoke('store.' + name, JSON.parse(JSON.stringify(args))).then(r => { if (r.error) throw new Error(r.error); return r.value; });
    if (callback) p.then(callback, () => callback()); else return p;
  };
  const on = new Map<string, Set<(v: unknown) => void>>();
  const event = (name: string) => { const all = new Set<any>(); on.set(name, all); return { addListener: (f: any) => all.add(f), removeListener: (f: any) => all.delete(f), hasListener: (f: any) => all.has(f), hasListeners: () => all.size > 0 }; };
  receive((name, args) => on.get(name)?.forEach(f => f(args[0])));
  const each = (names: string) => Object.fromEntries(names.split(' ').map(n => [n, ask(n)])), put = (key: string, value: object) => Object.defineProperty(g.chrome, key, { value, enumerable: true, configurable: false, writable: false }); // fixed: Electron puts a chrome.management of its own here whenever an extension is loaded, and that one hangs
  g.chrome ??= {};
  put('webstorePrivate', {
    ...each('beginInstallWithManifest3 completeInstall enableAppLauncher getBrowserLogin getExtensionStatus getFullChromeVersion getIsLauncherEnabled getMV2DeprecationStatus getReferrerChain getStoreLogin getWebGLStatus install isInIncognitoMode isPendingCustodianApproval setStoreLogin'),
    ExtensionInstallStatus: { BLOCKED_BY_POLICY: 'blocked_by_policy', CAN_REQUEST: 'can_request', CORRUPTED: 'corrupted', CUSTODIAN_APPROVAL_REQUIRED: 'custodian_approval_required', CUSTODIAN_APPROVAL_REQUIRED_FOR_INSTALLATION: 'custodian_approval_required_for_installation', DEPRECATED_MANIFEST_VERSION: 'deprecated_manifest_version', DISABLED: 'disabled', ENABLED: 'enabled', FORCE_INSTALLED: 'force_installed', INSTALLABLE: 'installable', REQUEST_PENDING: 'request_pending', TERMINATED: 'terminated' },
    MV2DeprecationStatus: { INACTIVE: 'inactive', SOFT_DISABLE: 'soft_disable', WARNING: 'warning' }, WebGlStatus: { WEBGL_ALLOWED: 'webgl_allowed', WEBGL_BLOCKED: 'webgl_blocked' },
    Result: Object.fromEntries('already_installed blocked_by_policy install_error install_in_progress invalid_id manifest_error success unknown_error user_cancelled'.split(' ').map(r => [r.toUpperCase(), r])),
  });
  put('management', { ...each('getAll get setEnabled uninstall'), onInstalled: event('installed'), onUninstalled: event('uninstalled'), onEnabled: event('enabled'), onDisabled: event('disabled') });
}

/** A popup is as wide as its page needs at least, and then as high as that makes it, up to 800 by 600: what Chrome does. */
function measure() {
  const root = document.documentElement, tight = new CSSStyleSheet(), bare = new CSSStyleSheet(), drop = (gone: CSSStyleSheet) => { document.adoptedStyleSheets = document.adoptedStyleSheets.filter(s => s !== gone); };
  let due = false, last = '';
  // A size the page gives itself in so many pixels counts. One that is only the window's own size again (100vw) does not.
  const said: Record<string, number> = {}, given = (side: 'width' | 'height', seen: number) => { const v = root.computedStyleMap().get(side) as CSSUnitValue; return v?.unit === 'px' && (v.value !== seen || said[side] === seen) ? said[side] = v.value : 0; };
  bare.replaceSync('html::-webkit-scrollbar, body::-webkit-scrollbar { display: none; }'); // while it can still grow it needs none
  document.adoptedStyleSheets.push(bare);
  const size = () => {
    due = false;
    const wide = given('width', innerWidth), high = given('height', innerHeight);
    tight.replaceSync(`html { ${wide ? '' : 'width: min-content !important;'} ${high ? '' : 'height: auto !important;'} }`);
    document.adoptedStyleSheets.push(tight);
    const over = (all: number, seen: number) => all > seen ? all : 0;
    const box = root.getBoundingClientRect(), width = Math.max(Math.ceil(box.width), document.body?.scrollWidth ?? 0, over(root.scrollWidth, innerWidth));
    drop(tight);
    // How high it is can only be told once it is as wide as it will be.
    const height = Math.abs(Math.min(800, Math.max(25, width)) - innerWidth) > 1 ? innerHeight : Math.max(high || Math.ceil(root.getBoundingClientRect().height), document.body?.scrollHeight ?? 0, over(root.scrollHeight, innerHeight));
    const now = `${width} ${height}`, full = width > 800 || height > 600;
    if (full) drop(bare); else if (!document.adoptedStyleSheets.includes(bare)) document.adoptedStyleSheets.push(bare);
    if (now !== last) { last = now; ipcRenderer.send('crx-size', width, height); }
  };
  const soon = () => { if (!due) { due = true; requestAnimationFrame(size); } };
  const shape = new ResizeObserver(soon); shape.observe(root);
  new MutationObserver(() => { if (document.body) shape.observe(document.body); soon(); }).observe(root, { subtree: true, childList: true, characterData: true, attributes: true });
  addEventListener('load', soon, true); addEventListener('resize', soon); void document.fonts.ready.then(soon);
  size();
}
// From the first element on: some pages write down the size they find when their scripts start.
if (typeof document !== 'undefined' && location.protocol === 'chrome-extension:' ) ipcRenderer.once('crx-measure', () => {
  const first = new MutationObserver(() => { if (document.documentElement) { first.disconnect(); measure(); } });
  if (document.documentElement) measure(); else first.observe(document, { childList: true });
});

// Chromium's PDF viewer is one too, and keeps the interfaces it came with: its links go through them.
if (process.type as string === 'service-worker' || location.protocol === 'chrome-extension:' && location.host !== 'mhjfbmdgcfjbbpaeojofohoefgiehjai') { if (process.contextIsolated === false) chromeApi(bridge); else contextBridge.executeInMainWorld({ func: chromeApi, args: [bridge] }); } // background pages of version 2 have one world only
else if (location.origin === 'https://chromewebstore.google.com') contextBridge.executeInMainWorld({ func: storeApi, args: [bridge] });
