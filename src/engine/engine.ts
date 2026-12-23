// Runs in a page of its own that no one sees, in a sandboxed process without a network, after Mozilla's glue code for the
// translator (bergamot-translator.js) in the same scope. What to translate comes from web pages, and stays in here with it.
type Any = any;
declare function loadBergamot(o: Record<string, unknown>): Any;
export interface Pair { name: string; files: string[] }

const from = async (path: string) => new Uint8Array(await (await fetch(path)).arrayBuffer());
const engine: Promise<Any> = from('/engine').then(wasmBinary => new Promise((ready, fail) => {
  const b: Any = loadBergamot({ wasmBinary, INITIAL_MEMORY: 41_943_040, print: () => {}, onAbort: () => fail(new Error('the translator could not start')), onRuntimeInitialized: () => queueMicrotask(() => ready(b)) });
}));
const CONFIG = ['beam-size: 1', 'normalize: 1.0', 'word-penalty: 0', 'max-length-break: 128', 'mini-batch-words: 1024', 'workspace: 128', 'max-length-factor: 2.0', 'skip-cost: true', 'cpu-threads: 0', 'quiet: true', 'quiet-translation: true', 'gemm-precision: int8shiftAlphaAll', 'alignment: soft', ''].join('\n');
const models = new Map<string, Any>();
let service: Any;

async function model({ name, files }: Pair) {
  const had = models.get(name);
  if (had) return had;
  const b = await engine, memory: Record<string, Any> = {};
  for (const f of files) {
    const data = await from(`/${name}/${f}`), at = new b.AlignedMemory(data.length, f === 'model' ? 256 : 64);
    at.getByteArrayView().set(data); memory[f] = at;
  }
  const words = new b.AlignedMemoryList();
  for (const v of memory.vocab ? ['vocab'] : ['srcvocab', 'trgvocab']) words.push_back(memory[v]);
  const [source, target] = name.split('_'), made = new b.TranslationModel(source, target, CONFIG, memory.model, memory.lex ?? null, words, null);
  models.set(name, made);
  return made;
}
/** Null for what could not be done. `marked`: the text has elements in it, which keep their places. */
async function translate(pairs: Pair[], texts: { text: string; marked: boolean }[]): Promise<(string | null)[]> {
  const b = await engine, used: Any[] = [];
  for (const p of pairs) used.push(await model(p));
  for (const [name, m] of models) if (models.size > 3 && !used.includes(m)) { m.delete(); models.delete(name); }
  service ??= new b.BlockingService({ cacheSize: 0 });
  const run = (some: typeof texts): string[] => {
    const messages = new b.VectorString(), options = new b.VectorResponseOptions();
    let out: Any;
    try {
      for (const t of some) { messages.push_back(t.text); options.push_back({ qualityScores: false, alignment: t.marked, html: t.marked }); }
      out = used.length > 1 ? service.translateViaPivoting(used[0], used[1], messages, options) : service.translate(used[0], messages, options);
      return some.map((_, i) => out.get(i).getTranslatedText());
    } finally { messages.delete(); options.delete(); out?.delete(); }
  };
  try { return run(texts); } catch { return texts.map(t => { try { return run([t])[0]; } catch { return null; } }); }
}
Object.assign(globalThis, { translate });
