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
  receive((name, args, id) => known.get(name)?.fire(args, id));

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
    ...calls('tabs', 'query get getCurrent create update remove reload move duplicate highlight goBack goForward captureVisibleTab discard'),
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
      sendNativeMessage: refuse('Specified native messaging host not found.'),
      connectNative: () => {
        const none = { addListener() {}, removeListener() {}, hasListener: () => false }, port: any = { name: '', disconnect() {}, postMessage() {}, onMessage: none };
        port.onDisconnect = { ...none, addListener: (fn: any) => { void answer(Promise.reject(new Error('Specified native messaging host not found.')), () => fn(port)); } };
        return port;
      },
    } : {}),
  });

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
  if (may('downloads')) put('downloads', { ...calls('downloads', 'download search cancel'), ...events('downloads', 'onCreated onChanged onErased onDeterminingFilename') });
  if (may('search')) put('search', { Disposition: { CURRENT_TAB: 'CURRENT_TAB', NEW_TAB: 'NEW_TAB', NEW_WINDOW: 'NEW_WINDOW' }, ...calls('search', 'query') });
  if (may('sidePanel')) put('sidePanel', { ...calls('sidePanel', 'setOptions getOptions open'), setPanelBehavior: fixed(), getPanelBehavior: fixed({ openPanelOnActionClick: false }), ...events('sidePanel', 'onOpened onClosed') });
  if (may('identity')) put('identity', { getRedirectURL: (path = '') => `https://${native.runtime.id}.chromiumapp.org/${path.replace(/^\//, '')}`, ...calls('identity', 'launchWebAuthFlow'),
    getProfileUserInfo: fixed({ email: '', id: '' }), getAuthToken: refuse('There is no Google account in this browser'), removeCachedAuthToken: fixed(), clearAllCachedAuthTokens: fixed(), ...events('identity', 'onSignInChanged') });

  if (may('userScripts')) {
    put('userScripts', { ExecutionWorld: { MAIN: 'MAIN', USER_SCRIPT: 'USER_SCRIPT' }, ...calls('userScripts', 'register update unregister getScripts configureWorld resetWorldConfiguration getWorldConfigurations execute') });
    put('runtime', events('runtime', 'onUserScriptMessage'));
    // A message to a tab has to reach the user scripts there too, which Electron does not know about.
    const send = native.tabs.sendMessage;
    put('tabs', { sendMessage(...all: any[]) {
      const { callback, args: [tab, message, options] } = split(all);
      const both = [send(tab, message, options ?? {}), ask('userScripts.message', JSON.parse(JSON.stringify([tab, message, options ?? {}])))];
      return answer(Promise.any(both).catch((e: AggregateError) => { throw e.errors[0]; }), callback);
    } });
  }

  // Kudzu has nothing behind these yet. They are here because many extensions add listeners to them on their first lines and stop if they are missing.
  const setting = { get: fixed({ value: undefined, levelOfControl: 'not_controllable' }), set: refuse('This setting cannot be controlled by extensions'), clear: fixed(), onChange: event('') };
  if (may('history')) put('history', { search: fixed([]), getVisits: fixed([]), addUrl: fixed(), deleteUrl: fixed(), deleteRange: fixed(), deleteAll: refuse('Not supported'), ...events('history', 'onVisited onVisitRemoved') });
  if (may('bookmarks')) put('bookmarks', { getTree: fixed([]), getRecent: fixed([]), search: fixed([]), get: fixed([]), getChildren: fixed([]), getSubTree: fixed([]), create: refuse('Not supported'), update: refuse('Not supported'), move: refuse('Not supported'), remove: refuse('Not supported'), removeTree: refuse('Not supported'),
    ...events('bookmarks', 'onCreated onRemoved onChanged onMoved onChildrenReordered onImportBegan onImportEnded') });
  if (may('sessions')) put('sessions', { MAX_SESSION_RESULTS: 25, getRecentlyClosed: fixed([]), getDevices: fixed([]), restore: refuse('Not supported'), ...events('sessions', 'onChanged') });
  if (may('topSites')) put('topSites', { get: fixed([]) });
  if (may('tabGroups')) put('tabGroups', { TAB_GROUP_ID_NONE: -1, query: fixed([]), get: refuse('No group with that id'), update: refuse('Not supported'), move: refuse('Not supported'), ...events('tabGroups', 'onCreated onRemoved onUpdated onMoved') });
  if (may('fontSettings')) put('fontSettings', { getFontList: fixed([]), ...events('fontSettings', 'onFontChanged onDefaultFontSizeChanged'), ...Object.fromEntries('getFont getDefaultFontSize getDefaultFixedFontSize getMinimumFontSize'.split(' ').map(n => [n, fixed({ levelOfControl: 'not_controllable' })])) });
  if (may('privacy')) put('privacy', { network: { networkPredictionEnabled: setting, webRTCIPHandlingPolicy: setting }, websites: { hyperlinkAuditingEnabled: setting, referrersEnabled: setting, doNotTrackEnabled: setting, thirdPartyCookiesAllowed: setting, topicsEnabled: setting, fledgeEnabled: setting, adMeasurementEnabled: setting, relatedWebsiteSetsEnabled: setting },
    services: Object.fromEntries('passwordSavingEnabled autofillEnabled autofillAddressEnabled autofillCreditCardEnabled searchSuggestEnabled spellingServiceEnabled safeBrowsingEnabled translationServiceEnabled alternateErrorPagesEnabled safeBrowsingExtendedReportingEnabled'.split(' ').map(n => [n, setting])) });
  if (may('proxy')) put('proxy', { settings: setting, onProxyError: event('proxy.onProxyError') });
  if (manifest.omnibox) put('omnibox', { setDefaultSuggestion: fixed(), ...events('omnibox', 'onInputStarted onInputChanged onInputEntered onInputCancelled onDeleteSuggestion') });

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
  tight.replaceSync('html { width: min-content !important; height: auto !important; min-width: 0 !important; }');
  bare.replaceSync('html::-webkit-scrollbar, body::-webkit-scrollbar { display: none; }'); // while it can still grow it needs none
  document.adoptedStyleSheets.push(bare);
  const size = () => {
    due = false;
    document.adoptedStyleSheets.push(tight);
    const over = (all: number, seen: number) => all > seen ? all : 0;
    const width = Math.max(root.offsetWidth, document.body?.scrollWidth ?? 0, over(root.scrollWidth, innerWidth));
    drop(tight);
    // How high it is can only be told once it is as wide as it will be.
    const height = Math.abs(Math.min(800, Math.max(25, width)) - innerWidth) > 1 ? innerHeight : Math.max(root.offsetHeight, document.body?.scrollHeight ?? 0, over(root.scrollHeight, innerHeight));
    const now = `${width} ${height}`, full = width > 800 || height > 600;
    if (full) drop(bare); else if (!document.adoptedStyleSheets.includes(bare)) document.adoptedStyleSheets.push(bare);
    if (now !== last) { last = now; ipcRenderer.send('crx-size', width, height); }
  };
  const soon = () => { if (!due) { due = true; requestAnimationFrame(size); } };
  const shape = new ResizeObserver(soon); shape.observe(root); if (document.body) shape.observe(document.body);
  new MutationObserver(soon).observe(root, { subtree: true, childList: true, characterData: true, attributes: true });
  addEventListener('load', soon, true); addEventListener('resize', soon); void document.fonts.ready.then(soon);
  size();
}
if (typeof document !== 'undefined' && location.protocol === 'chrome-extension:') ipcRenderer.once('crx-measure', measure);

if (process.type as string === 'service-worker' || location.protocol === 'chrome-extension:') contextBridge.executeInMainWorld({ func: chromeApi, args: [bridge] });
else if (location.origin === 'https://chromewebstore.google.com') contextBridge.executeInMainWorld({ func: storeApi, args: [bridge] });
