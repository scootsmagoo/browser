import { WebContentsView, session, type Session } from 'electron';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { gunzip, zstdDecompress } from 'node:zlib';

const unzip = promisify(gunzip), unzstd = promisify(zstdDecompress), sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
/** The translator behind Firefox: Bergamot, MPL-2.0. Fetched when it is first wanted, and only this very build of it is run. */
const ENGINE = {
  glue: { path: 'mozilla-firefox/firefox/48d55cf7ec80093903e2ef7f58b61a84a22ef716/toolkit/components/translations/bergamot-translator/bergamot-translator.js', hash: 'faff1ef6285b0d26f01787776fd49299dfb756ecb9688aa990c250e66797b47d' },
  wasm: { path: 'wasm/bergamot-translator.wasm.zst', hash: '327fcfc7b7e9d95f6fa0844ebf899cfc05469872ef02d3aef5783182839a6255' },
};
/** There is a model for each of these to English, and one from English. Between two others it goes through English. */
export const LANGUAGES = 'af ar be bg bn bs ca cs da de el es et eu fa fi fr gl gu he hi hr hu id is it ja kn ko lt lv ml mr ms nb nl pl pt ro ru sk sl sq sr sv ta te th tl tr ug uk ur vi zh-Hans zh-Hant'.split(' ');
export const known = (code: string) => code === 'en' || LANGUAGES.includes(code);
const KINDS = ['model', 'lex', 'vocab', 'srcvocab', 'trgvocab'];
/** The list Mozilla keeps of its models, and what its names for the files are here. */
interface Listed { architecture: string; releaseStatus: string | null; files: Record<string, { path: string; uncompressedHash?: string } | undefined> }
const KIND: Record<string, string> = { model: 'model', lexicalShortlist: 'lex', vocab: 'vocab', srcVocab: 'srcvocab', trgVocab: 'trgvocab' };
const theirs = (code: string) => ({ 'zh-Hans': 'zh', 'zh-Hant': 'zh_hant' })[code] ?? code;

export class Translator {
  dir: string;
  /** Where things are fetched from; the tests have a place of their own. */
  from = { files: 'https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/', glue: 'https://raw.githubusercontent.com/' };
  /** What a private window fetched: held here, and never on the disk. */
  #held = new Map<string, Map<string, Buffer>>();
  #session: Session | null = null; #engine: Promise<WebContentsView> | null = null; #idle: NodeJS.Timeout | null = null; #turn: Promise<unknown> = Promise.resolve();
  constructor(profile: string) { this.dir = join(profile, 'translate'); }

  /** The models a translation goes through. */
  static way(from: string, to: string) { return from === to ? [] : from === 'en' || to === 'en' ? [`${from}_${to}`] : [`${from}_en`, `en_${to}`]; }
  has(name: string) { return this.#held.has(name) || existsSync(join(this.dir, name)); }
  missing(from: string, to: string) { return ['engine', ...Translator.way(from, to)].filter(n => !this.has(n)); }
  /** What is on the disk, for the settings. */
  list() {
    if (!existsSync(this.dir)) return [];
    return readdirSync(this.dir).filter(n => /^[a-zA-Z-]+_[a-zA-Z-]+$/.test(n)).map(name => { const [from, to] = name.split('_'); return { name, from, to }; });
  }
  async remove(name: string) { if (this.list().some(m => m.name === name)) { await rm(join(this.dir, name), { recursive: true, force: true }); this.stop(); } }

  async #open(url: string, signal: AbortSignal) {
    const res = await this.#quiet().fetch(url, { signal, credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer' });
    if (!res.ok || !res.body) throw new Error(`${new URL(url).host} answered ${res.status}`);
    return res;
  }
  async #read(res: Response, got: (n: number) => void) {
    const parts: Uint8Array[] = [];
    let size = 0;
    for await (const part of res.body as unknown as AsyncIterable<Uint8Array>) { size += part.length; if (size > 120e6) throw new Error('more came than there should be'); parts.push(part); got(part.length); }
    return Buffer.concat(parts);
  }
  /** `tell` hears how much has come, from 0 to 1. `keep`: on the disk, for next time. */
  async fetch(names: string[], keep: boolean, tell: (part: number) => void, signal: AbortSignal) {
    const want: { name: string; kind: string; url: string; right: (b: Buffer) => boolean | Promise<boolean> }[] = [];
    if (names.includes('engine')) for (const kind of ['glue', 'wasm'] as const) want.push({ name: 'engine', kind, url: (kind === 'glue' ? this.from.glue : this.from.files) + ENGINE[kind].path, right: b => sha(b) === ENGINE[kind].hash });
    if (names.some(n => n !== 'engine')) {
      const { models } = JSON.parse((await this.#read(await this.#open(this.from.files + 'db/models.json', signal), () => {})).toString()) as { models: Record<string, Listed[]> };
      for (const name of names.filter(n => n !== 'engine')) {
        const [from, to] = name.split('_').map(theirs), ready = (pair: string) => (models[pair] ?? []).filter(m => m.releaseStatus === 'Release' || m.releaseStatus === 'Release Desktop');
        const all = [...ready(`${from}-${to}`), ...(/^(hr|bs|sr)$/.test(from) ? ready(`hbs-${to}`) : [])], best = all.find(m => m.architecture !== 'tiny') ?? all[0];
        if (!best) throw new Error('Mozilla has no model for this language now');
        for (const [theirKind, f] of Object.entries(best.files)) if (f && Object.hasOwn(KIND, theirKind) && /^models\/[\w./-]+\.gz$/.test(f.path) && !f.path.includes('..')) want.push({ name, kind: KIND[theirKind], url: this.from.files + f.path, right: async b => !f.uncompressedHash || sha(await unzip(b)) === f.uncompressedHash });
      }
    }
    const open = await Promise.all(want.map(async f => ({ ...f, res: await this.#open(f.url, signal) }))), all = open.reduce((n, f) => n + (+f.res.headers.get('content-length')! || 1e6), 0);
    let got = 0;
    const came = await Promise.all(open.map(async f => {
      const data = await this.#read(f.res, n => { got += n; tell(Math.min(1, got / all)); }), md5 = /md5=([\w+/=]+)/.exec(f.res.headers.get('x-goog-hash') ?? '')?.[1]; // the list has the sum of the model only; the store has one of each file
      if (md5 && createHash('md5').update(data).digest('base64') !== md5 || !await f.right(data)) throw new Error('what came is not what was asked for, so it was thrown away');
      return { ...f, data };
    }));
    for (const name of new Set(want.map(f => f.name))) {
      const files = new Map(came.filter(f => f.name === name).map(f => [f.kind, f.data]));
      if (!keep) { this.#held.set(name, files); continue; }
      // Whole or not at all: a folder that is there is one that can be used.
      const to = join(this.dir, name), half = `${to}.half`;
      await rm(half, { recursive: true, force: true }); await mkdir(half, { recursive: true });
      for (const [kind, data] of files) await writeFile(join(half, kind), data);
      await rm(to, { recursive: true, force: true }); await rename(half, to);
    }
  }
  /** The last private window has closed. */
  forgetHeld() { if (this.#held.size) { this.#held.clear(); this.stop(); } }

  // The engine -------------------------------------------------------------------------------------------------------------
  #files(name: string) { return this.#held.has(name) ? [...this.#held.get(name)!.keys()] : readdirSync(join(this.dir, name)).filter(f => KINDS.includes(f)); }
  #file(name: string, kind: string) { return this.#held.get(name)?.get(kind) ?? readFile(join(this.dir, name, kind)); }
  #quiet() { return this.#net ??= session.fromPartition('translate-fetch'); }
  #net: Session | null = null;
  async #part(kind: 'glue' | 'wasm') { // it is run: what lies on the disk is looked at again each time
    const data = await this.#file('engine', kind);
    if (sha(data) !== ENGINE[kind].hash) { await rm(join(this.dir, 'engine'), { recursive: true, force: true }); throw new Error('the translator’s files were damaged; try again to fetch them'); }
    return data;
  }
  async #serve(url: string) {
    const [, name, kind] = new URL(url).pathname.split('/'), ok = (body: BodyInit, type = 'application/octet-stream') => new Response(body, { headers: { 'content-type': type, 'content-security-policy': "default-src 'none'; connect-src 'self'; script-src 'wasm-unsafe-eval'" } });
    if (!name) return ok('<!doctype html><title>Translator</title>', 'text/html');
    if (name === 'engine') return ok(new Uint8Array(await unzstd(await this.#part('wasm'))));
    if (!/^[a-zA-Z-]+_[a-zA-Z-]+$/.test(name) || !KINDS.includes(kind) || !this.has(name)) return new Response(null, { status: 404 });
    return ok(new Uint8Array(await unzip(await this.#file(name, kind))));
  }
  async #start() {
    if (!this.#session) {
      const s = this.#session = session.fromPartition('translate'), HOME = 'https://translate.invalid/';
      s.protocol.handle('https', r => r.url.startsWith(HOME) ? this.#serve(r.url).catch(e => { console.error('translate:', e.message); return new Response(null, { status: 500 }); }) : new Response(null, { status: 403 }));
      s.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !d.url.startsWith(HOME) && !d.url.startsWith('devtools:') }));
      s.setPermissionRequestHandler((_wc, _p, cb) => cb(false)); s.setPermissionCheckHandler(() => false);
    }
    const view = new WebContentsView({ webPreferences: { session: this.#session, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } }), wc = view.webContents;
    wc.setWindowOpenHandler(() => ({ action: 'deny' })); wc.on('will-navigate', e => e.preventDefault());
    wc.on('render-process-gone', () => { this.#engine = null; });
    try {
      const glue = (await this.#part('glue')).toString();
      await wc.loadURL('https://translate.invalid/');
      await wc.executeJavaScript(`${glue}\n;(() => { ${readFileSync(join(import.meta.dirname, 'engine.js'), 'utf8')} })(); 0`);
      return view;
    } catch (e) { wc.close(); throw e; }
  }
  stop() {
    if (this.#idle) clearTimeout(this.#idle);
    void this.#engine?.then(v => { if (!v.webContents.isDestroyed()) v.webContents.close(); }, () => {});
    this.#engine = null;
  }
  /** One batch after another. Null where a text could not be translated. */
  translate(from: string, to: string, texts: { text: string; marked: boolean }[]): Promise<(string | null)[]> {
    const next = this.#turn.then(() => this.run(from, to, texts));
    this.#turn = next.catch(() => {});
    return next;
  }
  async run(from: string, to: string, texts: { text: string; marked: boolean }[]) {
    if (this.#idle) clearTimeout(this.#idle);
    const engine = this.#engine ??= this.#start();
    try {
      const wc = (await engine).webContents, pairs = Translator.way(from, to).map(name => ({ name, files: this.#files(name) }));
      let late: NodeJS.Timeout, gone = () => {};
      return await Promise.race([
        wc.executeJavaScript(`translate(${JSON.stringify(pairs)}, ${JSON.stringify(texts)})`) as Promise<(string | null)[]>,
        new Promise<never>((_, fail) => { gone = () => fail(new Error('the translator stopped')); late = setTimeout(gone, 60_000); wc.once('render-process-gone', gone); }),
      ]).finally(() => { clearTimeout(late); if (!wc.isDestroyed()) wc.off('render-process-gone', gone); });
    } catch (e) { if (this.#engine === engine) this.stop(); throw e; } finally { this.#idle = setTimeout(() => this.stop(), 3 * 60_000); }
  }
}
