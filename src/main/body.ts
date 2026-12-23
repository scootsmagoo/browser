/** What a server answers, up to a limit, however long it goes on: null when there is more. */
export async function bodyOf(res: Response, most: number): Promise<Buffer | null> {
  const got: Uint8Array[] = []; let size = 0;
  if (+(res.headers.get('content-length') ?? 0) > most || !res.body) { void res.body?.cancel().catch(() => {}); return null; }
  for (const reader = res.body.getReader(); ;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(got);
    size += value.length;
    if (size > most) { void reader.cancel().catch(() => {}); return null; }
    got.push(value);
  }
}
/** The size of a PNG or JPEG by its own first words, before anyone makes room for all its pixels. */
export function pixels(b: Buffer): number {
  if (b.length > 24 && b.readUInt32BE(0) === 0x89504e47) return b.readUInt32BE(16) * b.readUInt32BE(20);
  if (b.length > 4 && b.readUInt16BE(0) === 0xffd8) for (let i = 2; i + 9 < b.length && b[i] === 0xff; i += 2 + b.readUInt16BE(i + 2)) if (b[i + 1]! >= 0xc0 && b[i + 1]! <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(b[i + 1]!)) return b.readUInt16BE(i + 5) * b.readUInt16BE(i + 7);
  return Infinity;
}
