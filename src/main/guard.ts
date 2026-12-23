import { ipcMain, type IpcMainEvent, type Session, type WebContents } from 'electron';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Rules, Seen } from '../guard/guard.ts';

/** Kudzu's own extension that looks at requests, while there are others that want to. It holds the filter engine and answers by itself; here is what tells it and hears from it. */
export class Guard {
  readonly id: string; readonly dir: string; readonly session: Session;
  #wc: WebContents | null = null; #hello: (() => void) | null = null;
  #said = ''; #asked = 0; #waiting = new Map<number, () => void>();

  constructor(o: { session: Session; dist: string; seen(all: Seen[]): void; lost(): void }) {
    this.session = o.session; this.dir = join(o.dist, 'guard').replace('app.asar', 'app.asar.unpacked'); // Chromium loads it, and cannot look inside the package
    const key = (JSON.parse(readFileSync(join(this.dir, 'manifest.json'), 'utf8')) as { key: string }).key;
    this.id = createHash('sha256').update(Buffer.from(key, 'base64')).digest('hex').slice(0, 32).replace(/./g, c => String.fromCharCode(97 + parseInt(c, 16)));
    this.session.registerPreloadScript({ id: 'guard', type: 'frame', filePath: join(o.dist, 'preload/guard.cjs'), matches: [`chrome-extension://${this.id}/*`] });
    ipcMain.on('guard', (e: IpcMainEvent, what: string, value: unknown) => {
      if (e.sender.session !== this.session || !e.senderFrame?.url.startsWith(`chrome-extension://${this.id}/`)) return;
      if (what === 'hello') {
        const wc = this.#wc = e.sender;
        wc.once('render-process-gone', () => { if (this.#wc === wc) { this.#wc = null; o.lost(); } });
        this.#hello?.();
      } else if (e.sender !== this.#wc) return;
      if (what === 'seen') o.seen(value as Seen[]);
      if (what === 'heard') { this.#waiting.get(value as number)?.(); this.#waiting.delete(value as number); }
    });
  }
  get up() { return !!this.#wc; }
  async start(rules: Rules, engine: Uint8Array | null, pages: [number, string][]) {
    if (this.#wc) return;
    const hello = new Promise<void>((ok, no) => { this.#hello = ok; setTimeout(no, 5000, new Error('it does not answer')); });
    if (this.session.extensions.getExtension(this.id)) this.session.extensions.removeExtension(this.id);
    await Promise.all([this.session.extensions.loadExtension(this.dir), hello]);
    if (engine) this.#send('engine', engine);
    for (const [tab, url] of pages) this.page(tab, url);
    this.#said = '';
    await this.tell(rules);
  }
  stop() {
    this.#wc = null; this.#said = '';
    if (this.session.extensions.getExtension(this.id)) this.session.extensions.removeExtension(this.id);
  }
  #send(what: string, value: unknown) { if (this.#wc && !this.#wc.isDestroyed()) this.#wc.send('guard', what, value); }
  engine(bytes: Uint8Array) { this.#send('engine', bytes); }
  /** Where a tab has arrived; null when it is gone. */
  page(tab: number, url: string | null) { this.#send('page', { tab, url }); }
  /** Done once the guard goes by it. */
  async tell(rules: Rules) {
    const said = JSON.stringify(rules);
    if (!this.#wc || said === this.#said) return;
    this.#said = said;
    this.#send('rules', rules);
    const n = ++this.#asked;
    await new Promise<void>(ok => { this.#waiting.set(n, ok); this.#send('heard', n); setTimeout(ok, 2000); });
  }
}
