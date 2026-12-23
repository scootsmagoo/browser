import { ipcMain, type IpcMainInvokeEvent, type Session } from 'electron';
import { ElectronBlocker } from '@ghostery/adblocker-electron';
import { createRequire } from 'node:module';
import { readFile, stat, writeFile } from 'node:fs/promises';

const WEEK = 7 * 864e5;

/** The ad and tracker blocker: uBlock Origin's and EasyList's filters, through Ghostery's engine. */
export class Shield {
  engine: ElectronBlocker | null = null; #cache = '';
  /** Newer lists have come. */ fresh: (bytes: Uint8Array) => void = () => {};
  #preload = createRequire(import.meta.url).resolve('@ghostery/adblocker-electron-preload');
  /** Cosmetic rules are asked for by the pages themselves; `on` says whether that page's site has the shield up. */
  constructor(on: (wcId: number) => boolean) {
    // The library registers these once per session, which throws from the second session on; one pair serves all jars.
    ipcMain.handle('@ghostery/adblocker/inject-cosmetic-filters', (e, url, msg) =>
      this.engine && on(e.sender.id) ? this.#dress(this.engine, e, url, msg) : undefined);
    ipcMain.handle('@ghostery/adblocker/is-mutation-observer-enabled', e => this.engine?.onIsMutationObserverEnabled(e) ?? false);
  }
  /** The library runs its scripts one by one in the page's own scope, where their names clash and half of them fail, and as if you had clicked. Here they run together, each in a scope of its own. */
  async #dress(engine: ElectronBlocker, e: IpcMainInvokeEvent, url: string, msg: Parameters<ElectronBlocker['onInjectCosmeticFilters']>[2]) {
    const scripts: string[] = [], quiet = () => { /* the page has moved on */ };
    const sender = { insertCSS: (css: string, o: Electron.InsertCSSOptions) => { e.sender.insertCSS(css, o).catch(quiet); }, executeJavaScript: (code: string) => { scripts.push(`try{(function(){${code}\n})()}catch{}`); } };
    await engine.onInjectCosmeticFilters({ sender, frameId: e.frameId, processId: e.processId } as unknown as IpcMainInvokeEvent, url, msg);
    if (scripts.length) e.senderFrame?.executeJavaScript(scripts.join('\n')).catch(quiet);
  }
  guard(session: Session) { session.registerPreloadScript({ type: 'frame', filePath: this.#preload }); }

  /** The engine as it is kept, for the copy that runs in the guard. */
  bytes(): Promise<Uint8Array | null> { return this.#cache ? readFile(this.#cache).catch(() => null) : Promise.resolve(null); }
  async load(cache: string) {
    this.#cache = cache;
    const age = await stat(cache).then(s => Date.now() - s.mtimeMs, () => Infinity);
    const saved = async () => ElectronBlocker.deserialize(await readFile(cache));
    if (!this.engine && age < Infinity) this.engine = await saved().catch(() => null);
    if (this.engine && age < WEEK) return;
    const fresh = await ElectronBlocker.fromPrebuiltAdsAndTracking(fetch);
    const bytes = fresh.serialize();
    await writeFile(cache, bytes); this.fresh(bytes);
    this.engine = fresh;
  }
}
