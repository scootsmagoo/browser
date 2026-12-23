/** A QR code (ISO/IEC 18004), bytes only, which is what addresses need. Rows of dark squares, or null when the text is too long for one. */
// For each size, from 1: check bytes in a block, and how many blocks, at level M and at level L.
const M = { check: '10 16 26 18 24 16 18 22 22 26 30 22 22 24 24 28 28 26 26 26 26 28 28 28 28 28 28 28 28 28 28 28 28 28 28 28 28 28 28 28', blocks: '1 1 1 2 2 4 4 4 5 5 5 8 9 9 10 10 11 13 14 16 17 17 18 20 21 23 25 26 28 29 31 33 35 37 38 40 43 45 47 49', bits: 0 };
const L = { check: '7 10 15 20 26 18 20 24 30 18 20 24 26 30 22 24 28 30 28 28 28 28 30 30 26 28 30 30 30 30 30 30 30 30 30 30 30 30 30 30', blocks: '1 1 1 1 1 2 2 2 2 4 4 4 4 4 6 6 6 6 7 8 8 9 9 10 12 12 12 13 14 15 16 17 18 19 19 20 21 22 24 25', bits: 1 };
const EXP = new Uint8Array(510), LOG = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i++) { EXP[i] = EXP[i + 255] = x; LOG[x] = i; x = x << 1 ^ (x > 127 ? 0x11d : 0); }
const times = (a: number, b: number) => a && b ? EXP[LOG[a] + LOG[b]] : 0;

export function checkBytes(data: Uint8Array, n: number) {
  let by = [1];
  for (let i = 0; i < n; i++) { const next = [...by, 0]; by.forEach((c, j) => { next[j + 1] ^= times(c, EXP[i]); }); by = next; }
  const rest = [...data, ...new Array<number>(n).fill(0)];
  for (let i = 0; i < data.length; i++) { const lead = rest[i]; if (lead) for (let j = 1; j <= n; j++) rest[i + j] ^= times(by[j], lead); }
  return rest.slice(data.length);
}
const centres = (v: number) => { if (v === 1) return []; const n = Math.floor(v / 7) + 2, step = v === 32 ? 26 : Math.ceil((v * 4 + 4) / (n * 2 - 2)) * 2; return [6, ...Array.from({ length: n - 1 }, (_, i) => v * 4 + 10 - (n - 2 - i) * step)]; };
/** Squares left for data once the patterns have theirs. */
const room = (v: number) => { let n = (16 * v + 128) * v + 64; if (v > 1) { const a = Math.floor(v / 7) + 2; n -= (25 * a - 10) * a - 55; if (v > 6) n -= 36; } return n; };
const remainder = (value: number, by: number, bits: number) => { let r = value; for (let i = 0; i < bits; i++) r = r << 1 ^ (r >> bits - 1) * by; return value << bits | r; };

const MASKS: ((x: number, y: number) => boolean)[] = [(x, y) => (x + y) % 2 === 0, (_x, y) => y % 2 === 0, x => x % 3 === 0, (x, y) => (x + y) % 3 === 0, (x, y) => (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0,
  (x, y) => x * y % 2 + x * y % 3 === 0, (x, y) => (x * y % 2 + x * y % 3) % 2 === 0, (x, y) => ((x + y) % 2 + x * y % 3) % 2 === 0];
function cost(q: boolean[][]) {
  const n = q.length;
  let sum = 0, dark = 0;
  for (const at of [(a: number, b: number) => q[a][b], (a: number, b: number) => q[b][a]]) for (let a = 0; a < n; a++) {
    let run = 0, line = '';
    for (let b = 0; b < n; b++) { run = b && at(a, b) === at(a, b - 1) ? run + 1 : 1; if (run === 5) sum += 3; else if (run > 5) sum++; line += at(a, b) ? '1' : '0'; }
    for (const eye of ['10111010000', '00001011101']) for (let i = line.indexOf(eye); i >= 0; i = line.indexOf(eye, i + 1)) sum += 40;
  }
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) { if (q[y][x]) dark++; if (x && y && q[y][x] === q[y - 1][x] && q[y][x] === q[y][x - 1] && q[y][x] === q[y - 1][x - 1]) sum += 3; }
  return sum + Math.floor(Math.abs(dark * 20 - n * n * 10) / (n * n)) * 10;
}

export function qr(text: string, mask?: number): boolean[][] | null {
  const bytes = new TextEncoder().encode(text), pick = [M, L].flatMap(level => Array.from({ length: 40 }, (_, i) => { const check = +level.check.split(' ')[i], blocks = +level.blocks.split(' ')[i], all = room(i + 1) >> 3; return { v: i + 1, check, blocks, all, level: level.bits, holds: all - check * blocks - (i < 9 ? 2 : 3) }; }))
    .find(p => p.holds >= bytes.length);
  if (!pick) return null;
  const { v, check, blocks, all } = pick, size = v * 4 + 17, data = new Uint8Array(all - check * blocks);
  // What it says: bytes, how many, and them; then filled up.
  let bit = 0;
  const put = (value: number, n: number) => { for (let i = n - 1; i >= 0; i--, bit++) if (value >> i & 1) data[bit >> 3] |= 128 >> (bit & 7); };
  put(4, 4); put(bytes.length, v < 10 ? 8 : 16); for (const b of bytes) put(b, 8);
  for (let i = Math.ceil((bit + 4) / 8), odd = true; i < data.length; i++, odd = !odd) data[i] = odd ? 0xec : 0x11;
  // In blocks, the last ones a byte longer, and dealt out in turn.
  const short = Math.floor(all / blocks) - check, longer = all % blocks, parts: { data: Uint8Array; check: number[] }[] = [];
  for (let i = 0, at = 0; i < blocks; i++) { const len = short + (i >= blocks - longer ? 1 : 0), part = data.subarray(at, at += len); parts.push({ data: part, check: checkBytes(part, check) }); }
  const out: number[] = [];
  for (let i = 0; i <= short; i++) for (const p of parts) if (i < p.data.length) out.push(p.data[i]);
  for (let i = 0; i < check; i++) for (const p of parts) out.push(p.check[i]);
  // The patterns every code has.
  const q = Array.from({ length: size }, () => new Array<boolean>(size).fill(false)), fixed = q.map(r => [...r]), set = (x: number, y: number, on: boolean) => { if (x >= 0 && y >= 0 && x < size && y < size) { q[y][x] = on; fixed[y][x] = true; } };
  for (let i = 0; i < size; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]]) for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) { const d = Math.max(Math.abs(dx), Math.abs(dy)); set(cx + dx, cy + dy, d !== 2 && d !== 4); }
  const mid = centres(v);
  mid.forEach((cy, i) => mid.forEach((cx, j) => { if (!(i === 0 && (j === 0 || j === mid.length - 1) || i === mid.length - 1 && j === 0)) for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1); }));
  const format = (m: number) => {
    const bits = remainder(pick.level << 3 | m, 0x537, 10) ^ 0x5412, on = (i: number) => (bits >> i & 1) === 1;
    for (let i = 0; i < 8; i++) { set(8, i < 6 ? i : i + 1, on(i)); set(size - 1 - i, 8, on(i)); }
    set(7, 8, on(8)); for (let i = 9; i < 15; i++) set(14 - i, 8, on(i));
    for (let i = 8; i < 15; i++) set(8, size - 15 + i, on(i));
    set(8, size - 8, true);
  };
  format(0);
  if (v > 6) { const bits = remainder(v, 0x1f25, 12); for (let i = 0; i < 18; i++) { const a = size - 11 + i % 3, b = Math.floor(i / 3), on = (bits >> i & 1) === 1; set(a, b, on); set(b, a, on); } }
  // The data goes up and down in double columns from the right.
  let i = 0;
  for (let right = size - 1; right > 0; right -= 2) { if (right === 6) right = 5; for (let n = 0; n < size; n++) for (const x of [right, right - 1]) { const y = (right + 1 & 2) === 0 ? size - 1 - n : n; if (!fixed[y][x] && i < out.length * 8) { q[y][x] = (out[i >> 3] >> 7 - (i & 7) & 1) === 1; i++; } } }
  const masked = (m: number) => { format(m); return q.map((r, y) => r.map((on, x) => fixed[y][x] ? on : on !== MASKS[m](x, y))); };
  if (mask !== undefined) return masked(mask);
  return MASKS.map((_, m) => masked(m)).map(c => ({ c, cost: cost(c) })).reduce((a, b) => b.cost < a.cost ? b : a).c;
}
