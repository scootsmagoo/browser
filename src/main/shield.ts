import { ipcMain, type Session } from 'electron';
import { ElectronBlocker } from '@ghostery/adblocker-electron';
import { createRequire } from 'node:module';
import { readFile, stat, writeFile } from 'node:fs/promises';

const WEEK = 7 * 864e5;

/** The ad and tracker blocker: uBlock Origin's and EasyList's filters, through Ghostery's engine. */
export class Shield {
  engine: ElectronBlocker | null = null;
  #preload = createRequire(import.meta.url).resolve('@ghostery/adblocker-electron-preload');
  /** Cosmetic rules are asked for by the pages themselves; `on` says whether that page's site has the shield up. */
  constructor(on: (wcId: number) => boolean) {
    // The library registers these once per session, which throws from the second session on; one pair serves all jars.
    ipcMain.handle('@ghostery/adblocker/inject-cosmetic-filters', (e, url, msg) =>
      this.engine && on(e.sender.id) ? this.engine.onInjectCosmeticFilters(e, url, msg) : undefined);
    ipcMain.handle('@ghostery/adblocker/is-mutation-observer-enabled', e => this.engine?.onIsMutationObserverEnabled(e) ?? false);
  }
  guard(session: Session) { session.registerPreloadScript({ type: 'frame', filePath: this.#preload }); }

  async load(cache: string) {
    const age = await stat(cache).then(s => Date.now() - s.mtimeMs, () => Infinity);
    const saved = async () => ElectronBlocker.deserialize(await readFile(cache));
    if (age < Infinity) this.engine = await saved().catch(() => null);
    if (this.engine && age < WEEK) return;
    const fresh = await ElectronBlocker.fromPrebuiltAdsAndTracking(fetch);
    await writeFile(cache, fresh.serialize());
    this.engine = fresh;
  }
}
