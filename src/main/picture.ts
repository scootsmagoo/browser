import { nativeImage, type WebContents } from 'electron';
import { once } from 'node:events';
import { crc32, createDeflate } from 'node:zlib';

const chunk = (type: string, data: Uint8Array) => { const head = Buffer.alloc(8), end = Buffer.alloc(4), t = Buffer.from(type); head.writeUInt32BE(data.length); t.copy(head, 4); end.writeUInt32BE(crc32(data, crc32(t))); return Buffer.concat([head, data, end]); };
/** Writes a PNG a strip at a time, so that a page of any length fits in memory and nothing waits while it is packed. */
export class Png {
  width: number; height = 0; #zip = createDeflate({ level: 6 }); #out: Buffer[] = []; #last: Buffer;
  constructor(width: number) { this.width = width; this.#last = Buffer.alloc(width * 3); this.#zip.on('data', d => this.#out.push(d)); }
  /** Rows of blue, green, red and alpha, as the engine has them, `across` to a row and from row `first` on; what is over the width is left out. */
  async add(bgra: Buffer, rows: number, across = this.width, first = 0) {
    const { width } = this, line = width * 3, out = Buffer.allocUnsafe(rows * (line + 1));
    for (let y = 0; y < rows; y++) {
      const now = Buffer.allocUnsafe(line), at = y * (line + 1);
      for (let x = 0, i = (first + y) * across * 4, o = 0; x < width; x++, i += 4, o += 3) { now[o] = bgra[i + 2]; now[o + 1] = bgra[i + 1]; now[o + 2] = bgra[i]; }
      out[at] = 2; // each row as its difference from the one above
      for (let o = 0; o < line; o++) out[at + 1 + o] = now[o] - this.#last[o];
      this.#last = now;
    }
    this.height += rows;
    if (!this.#zip.write(out)) await once(this.#zip, 'drain');
  }
  async end() {
    this.#zip.end(); await once(this.#zip, 'end');
    const head = Buffer.alloc(13); head.writeUInt32BE(this.width); head.writeUInt32BE(this.height, 4); head[8] = 8; head[9] = 2;
    return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', Buffer.concat(this.#out)), chunk('IEND', Buffer.alloc(0))]);
  }
}

const LONGEST = 100_000, WORLD = 1207; // the tallest a picture gets, in the page's pixels; and the world its helper runs in, apart from the page's own
const until = <T>(p: Promise<T>, ms = 10_000) => { let t: NodeJS.Timeout; return Promise.race([p, new Promise<never>((_, no) => { t = setTimeout(() => no(new Error('the page did not answer')), ms); })]).finally(() => clearTimeout(t)); };
/** Runs in the page: `go(y)` scrolls there, and past the top leaves out what stays put on the screen, or it would be on every piece. */
const HELPER = `(() => {
  const root = document.scrollingElement || document.documentElement, was = [scrollX, scrollY], kept = new Map(), pause = ms => new Promise(r => setTimeout(r, ms));
  const set = (e, o) => { const style = e.getAttribute('style'); for (const [k, v] of Object.entries(o)) e.style.setProperty(k, v, 'important'); kept.set(e, { style, now: e.getAttribute('style'), names: Object.keys(o) }); };
  const all = function* (r) { for (const e of r.querySelectorAll('*')) { yield e; if (e.shadowRoot) yield* all(e.shadowRoot); } };
  const coming = () => [...document.images].some(i => { if (i.complete || !i.currentSrc && !i.src) return false; const b = i.getBoundingClientRect(); return b.width > 1 && b.bottom > 0 && b.top < innerHeight; });
  set(document.documentElement, { 'scroll-snap-type': 'none', 'scroll-behavior': 'auto', 'overflow-anchor': 'none' });
  const seen = new WeakSet();
  globalThis.kudzuPicture = {
    async go(y) {
      scrollTo({ left: 0, top: y, behavior: 'instant' });
      for (let turn = 0; turn < 3; turn++) { // some pages pin things only once they have been scrolled
        const before = kept.size;
        for (const e of all(document)) {
          if (seen.has(e)) continue;
          const p = getComputedStyle(e).position;
          if (p === 'sticky') { seen.add(e); set(e, { position: 'relative', inset: 'auto' }); } else if (p === 'fixed' && y) { seen.add(e); set(e, { visibility: 'hidden', transition: 'none' }); }
        }
        if (turn && kept.size === before) break;
        await new Promise(r => { requestAnimationFrame(() => setTimeout(r)); setTimeout(r, 300); });
      }
      for (const end = performance.now() + 1500; coming() && performance.now() < end;) await pause(50);
      return { y: root.scrollTop, across: innerWidth, width: root.clientWidth, view: root === document.body ? innerHeight : root.clientHeight, height: root.scrollHeight };
    },
    end() { for (const [e, { style, now, names }] of kept) if (e.getAttribute('style') !== now) for (const n of names) e.style.removeProperty(n); else if (style === null) e.removeAttribute('style'); else e.setAttribute('style', style); scrollTo({ left: was[0], top: was[1], behavior: 'instant' }); delete globalThis.kudzuPicture; },
  };
})()`;
/**
 * The page from top to bottom, a view at a time. (The engine can draw past the view in one go, but it lays the page out anew for
 * that, and one with many tables then stands still for a minute.) The reader has no scripts to scroll by, and is simply made tall.
 */
export async function wholePage(wc: WebContents, scripts = true): Promise<Buffer> {
  const mine = !wc.debugger.isAttached();
  if (mine) wc.debugger.attach('1.3');
  const ask = (method: string, args = {}) => until(wc.debugger.sendCommand(method, args));
  const shot = async (clip?: object) => nativeImage.createFromBuffer(Buffer.from((await ask('Page.captureScreenshot', { format: 'png', optimizeForSpeed: true, ...clip && { clip } }) as { data: string }).data, 'base64'));
  const run = (code: string) => until(wc.executeJavaScriptInIsolatedWorld(WORLD, [{ code }]));
  let png: Png | null = null;
  try {
    if (!scripts) {
      const { cssContentSize: { width, height } } = await ask('Page.getLayoutMetrics') as { cssContentSize: { width: number; height: number } }, tall = Math.min(LONGEST, Math.ceil(height));
      await ask('Emulation.setDeviceMetricsOverride', { width: 0, height: tall, deviceScaleFactor: 0, mobile: false });
      for (let y = 0; y < tall; y += 2000) { const strip = await shot({ x: 0, y, width, height: Math.min(2000, tall - y), scale: 1 }), size = strip.getSize(); png ??= new Png(size.width); await png.add(strip.toBitmap(), size.height, size.width); }
    } else {
      await run(HELPER);
      let most = LONGEST;
      for (let next = 0; next < most;) {
        const at = await run(`kudzuPicture.go(${next})`) as { y: number; across: number; width: number; view: number; height: number }, strip = await shot(), size = strip.getSize(), scale = size.width / at.across;
        most = Math.min(most, at.height + 2 * at.view); // a page that grows as it is scrolled has to end somewhere
        png ??= new Png(Math.min(size.width, Math.round(at.width * scale)));
        const first = png.height - Math.round(at.y * scale), last = Math.min(size.height, Math.round(at.view * scale));
        if (first < 0 || first >= last || size.width < png.width) break; // it would not scroll on, or changed its shape
        await png.add(strip.toBitmap(), last - first, size.width, first);
        if (at.y + at.view >= at.height - 1) break;
        next = at.y + at.view;
      }
    }
    if (!png?.height) throw new Error('the page is empty');
    return await png.end();
  } finally {
    if (!wc.isDestroyed()) {
      if (scripts) await run('globalThis.kudzuPicture?.end()').catch(() => {}); else await ask('Emulation.clearDeviceMetricsOverride').catch(() => {});
      if (mine && wc.debugger.isAttached()) wc.debugger.detach();
    }
  }
}
