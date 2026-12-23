// What pages expect to find in Chrome and Electron leaves out. Runs in every web frame, before its scripts.
import { contextBridge, ipcRenderer } from 'electron';

function likeChrome(decided: (what: string) => string, letChange: () => Promise<boolean>, gpc: boolean) {
  // Sites that look for robots read the source of functions. Behind a proxy it reads as native code, which most of these stand in for.
  type Fn = (...a: any[]) => any;
  const native = <T extends Fn>(f: T, apply?: (f: T, self: any, args: any[]) => unknown) => new Proxy(f, apply ? { apply } : {});
  const own = (o: object, name: string, value: unknown) => { if (!(name in o)) Object.defineProperty(o, name, { value, writable: true, configurable: true, enumerable: true }); };
  const getter = (o: object, name: string, get: (was: Fn, self: any) => unknown) => {
    const was = Object.getOwnPropertyDescriptor(o, name);
    if (was?.get) Object.defineProperty(o, name, { ...was, get: native(was.get as Fn, get) });
  };
  if (gpc && !('globalPrivacyControl' in navigator)) Object.defineProperty(Navigator.prototype, 'globalPrivacyControl', { get: native(Object.getOwnPropertyDescriptor({ get globalPrivacyControl() { return true; } }, 'globalPrivacyControl')!.get!), configurable: true, enumerable: true });

  const w = window as unknown as { chrome?: object }, time = () => performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
  own(w, 'chrome', {});
  own(w.chrome!, 'loadTimes', native((() => {
    const t = time(), at = (ms = 0) => (performance.timeOrigin + ms) / 1000, h2 = t?.nextHopProtocol ?? '', quick = /^h[23]/.test(h2);
    return { requestTime: at(t?.startTime), startLoadTime: at(t?.startTime), commitLoadTime: at(t?.responseStart), finishDocumentLoadTime: at(t?.domContentLoadedEventEnd), finishLoadTime: at(t?.loadEventEnd), firstPaintTime: at(performance.getEntriesByType('paint')[0]?.startTime), firstPaintAfterLoadTime: 0,
      navigationType: t?.type === 'reload' ? 'Reload' : t?.type === 'back_forward' ? 'BackForward' : 'Other', wasFetchedViaSpdy: quick, wasNpnNegotiated: quick, npnNegotiatedProtocol: h2, wasAlternateProtocolAvailable: false, connectionInfo: h2 };
  })));
  own(w.chrome!, 'csi', native((() => ({ startE: Math.round(performance.timeOrigin), onloadT: Math.round(performance.timeOrigin + (time()?.domContentLoadedEventEnd ?? 0)), pageT: performance.now(), tran: 15 }))));
  own(w.chrome!, 'app', { isInstalled: false, InstallState: { DISABLED: 'disabled', INSTALLED: 'installed', NOT_INSTALLED: 'not_installed' }, RunningState: { CANNOT_RUN: 'cannot_run', READY_TO_RUN: 'ready_to_run', RUNNING: 'running' }, getDetails: native({ getDetails() { return null; } }.getDetails), getIsInstalled: native({ getIsInstalled() { return false; } }.getIsInstalled) });

  if (!isSecureContext) return;
  // Electron answers "denied" where Chrome says "not asked yet", and pages that hear it never ask.
  const NAMES: Record<string, string> = { geolocation: 'geolocation', notifications: 'notifications', push: 'notifications', camera: 'media', microphone: 'media', 'clipboard-read': 'clipboard-read', midi: 'midi', 'window-management': 'window-management', 'idle-detection': 'idle-detection', 'storage-access': 'storage-access', 'display-capture': 'display-capture', 'persistent-storage': 'persistent-storage', 'local-network-access': 'local-network' };
  // Changing a file that was opened from the disk: refused at first, then asked about, then tried again.
  type Writes = Record<'requestPermission' | 'queryPermission' | 'createWritable', Fn>;
  const handle = window.FileSystemHandle?.prototype as unknown as Writes | undefined, file = window.FileSystemFileHandle?.prototype as unknown as Writes | undefined;
  if (handle && file) {
    const { queryPermission } = handle, wants = (args: any[]) => args[0]?.mode === 'readwrite';
    handle.queryPermission = native(queryPermission, async (f, self, args) => { const now = await Reflect.apply(f, self, args); return now === 'denied' && wants(args) ? 'prompt' : now; });
    handle.requestPermission = native(handle.requestPermission, async (f, self, args) => { const now = await Reflect.apply(f, self, args); return now === 'denied' && wants(args) && await letChange() ? Reflect.apply(f, self, args) : now; });
    file.createWritable = native(file.createWritable, async (f, self, args) => { try { return await Reflect.apply(f, self, args); } catch (e) { if ((e as Error).name === 'NotAllowedError' && await letChange()) return Reflect.apply(f, self, args); throw e; } });
  }
  // There is no list of saved passwords to choose from: none was chosen, rather than an error that stops a sign-in page.
  for (const name of ['get', 'store', 'preventSilentAccess'] as const) if (typeof CredentialsContainer !== 'undefined') CredentialsContainer.prototype[name] = native(CredentialsContainer.prototype[name] as Fn, (f, self, args) =>
    (Reflect.apply(f, self, args) as Promise<unknown>).catch(e => { if (e?.name === 'NotSupportedError' && !args[0]?.publicKey) return name === 'get' ? null : undefined; throw e; })) as never;
  const policy = (document as unknown as { featurePolicy?: { allowsFeature(name: string): boolean; features(): string[] } }).featurePolicy;
  const barred = (name: string) => !!policy?.features().includes(name) && !policy.allowsFeature(name);
  const about = new WeakMap<PermissionStatus, string>();
  Permissions.prototype.query = native(Permissions.prototype.query, async (f, self, args) => {
    const got = await Reflect.apply(f, self, args) as PermissionStatus, name = String(args[0]?.name);
    if (NAMES[name] && !barred(name)) about.set(got, NAMES[name]);
    return got;
  });
  getter(PermissionStatus.prototype, 'state', (f, self) => { const now = Reflect.apply(f, self, []); return now === 'denied' && about.has(self) ? decided(about.get(self)!) : now; });
  if (typeof Notification !== 'undefined' && window === top) getter(Notification, 'permission', (f, self) => { const now = Reflect.apply(f, self, []); return now === 'denied' && decided('notifications') === 'prompt' ? 'default' : now; });
}

let last = { what: '', at: 0, said: 'denied' }; // a page may look at this many times in a row
const decided = (what: string) => {
  if (last.what !== what || Date.now() - last.at > 200) last = { what, at: Date.now(), said: ipcRenderer.sendSync('decided', what) as string };
  return last.said;
};
if (/^https?:$/.test(location.protocol)) contextBridge.executeInMainWorld({ func: likeChrome, args: [decided, () => ipcRenderer.invoke('let-change') as Promise<boolean>, process.argv.includes('--gpc')] });
