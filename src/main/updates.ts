import { app, net } from 'electron';
import type { Kudzu } from './kudzu.ts';
import type { Shield } from './shield.ts';

const DAY = 864e5, RELEASES = 'https://releases.electronjs.org/releases.json';
interface Release { version: string; date: string; chrome: string }
/** What was found, for these versions: another Electron makes it old news. */
interface Found { at: number; with: string; date: string | null; newest: Release | null }

const parts = (v: string) => v.split('.').map(Number);
export const newer = (a: string, b: string) => { const x = parts(a), y = parts(b); for (let i = 0; i < 4; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0); return false; };
const isRelease = (r: unknown): r is Release => { const o = r as Release; return /^\d+\.\d+\.\d+$/.test(o?.version) && /^\d+(\.\d+){3}$/.test(o.chrome) && /^\d{4}-\d\d-\d\d$/.test(o.date); };

/** Holes in Chromium are mended every week or two, and by then everybody can read what they were. Kudzu cannot update itself, but it can say so. */
export class Updates {
  k: Kudzu; #found: Found | null = null; #from: string;
  constructor(k: Kudzu) {
    this.k = k; this.#from = process.env.KUDZU_TEST ? process.env.KUDZU_RELEASES ?? '' : RELEASES;
    try { this.#found = JSON.parse(k.store.one<{ value: string }>("select value from settings where key='updatesFound'")?.value ?? 'null') as Found | null; } catch { /* asked again */ }
    if (this.#found?.with !== process.versions.electron) this.#found = null;
    if (!this.#from) return;
    setTimeout(() => void this.look(), process.env.KUDZU_TEST ? 0 : 60_000); // when the start is long over
    setInterval(() => void this.look(), DAY / 24);
  }
  /** Asks at most once a day, and only for a list that is the same for everyone. */
  async look() {
    if (!this.k.store.settings.updates || this.#found && Math.abs(Date.now() - this.#found.at) < DAY) return;
    try {
      const got = await net.fetch(this.#from, { credentials: 'omit', signal: AbortSignal.timeout(60_000) }), all = got.ok ? await got.json() as unknown : null;
      if (!Array.isArray(all)) throw new Error(`the list of releases could not be read (${got.status})`);
      const real = all.filter(isRelease), mine = real.find(r => r.version === process.versions.electron), best = real.reduce<Release | null>((a, r) => !a || newer(r.chrome, a.chrome) || r.chrome === a.chrome && newer(r.version, a.version) ? r : a, null);
      const pick = best && newer(best.chrome, process.versions.chrome) ? { version: best.version, date: best.date, chrome: best.chrome } : null;
      this.#found = { at: Date.now(), with: process.versions.electron, date: mine?.date ?? null, newest: pick };
      this.k.store.run("insert or replace into settings values('updatesFound', ?)", JSON.stringify(this.#found));
      this.k.pushAll();
    } catch (e) { console.error('updates:', (e as Error).message); }
  }
  /** One line about it, or null. */
  news(): string | null {
    const f = this.#found;
    if (!this.k.store.settings.updates || !f?.newest) return null;
    const days = f.date ? Math.floor((Date.now() - Date.parse(f.date)) / DAY) : 0, old = days >= 14 ? ` is ${Math.floor(days / 7)} weeks old` : days >= 2 ? ` is ${days} days old` : '';
    return `Chromium ${parseInt(process.versions.chrome)}${old ? `${old}, a newer one is out` : ': a newer one is out'}`;
  }
  tell() {
    const n = this.#found?.newest;
    if (n) void this.k.front?.askFor({ title: 'A newer Chromium is out', ok: 'OK', fields: [], text: `Kudzu runs on Chromium ${process.versions.chrome} (Electron ${process.versions.electron}). Chromium ${n.chrome} came with Electron ${n.version} on ${n.date}, and mends holes that sites could use. To have it, run this in Kudzu's folder${app.isPackaged ? ' and install the package it makes' : ', and start Kudzu again'}: npm install electron@${n.version} && node node_modules/electron/install.js${app.isPackaged ? ' && npm run package' : ''}` });
  }
}

/** The filter lists: had at the start, looked at again every few hours, and tried for again when there is no network. */
export function keepLists(shield: Shield, file: string) {
  let pause = 30_000;
  const go = () => void shield.load(file).then(() => { pause = 30_000; setTimeout(go, 6 * 36e5); }, (e: Error) => {
    console.error('shield: the filter lists could not be fetched:', e.message);
    pause = Math.min(pause * 2, 36e5); setTimeout(go, pause);
  });
  go();
}
