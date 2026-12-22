import { createHash, createPublicKey, verify } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, sep } from 'node:path';
import { crc32, inflateRawSync } from 'node:zlib';

// The key the Chrome Web Store signs every package with, as Chromium pins it (components/crx_file/crx_verifier.cc).
const STORE_KEY = '61f7f2a6bfcf74cd0bc1fe2497cc9b04254c658f79f2145392867ea8366367cf';
const MAX_BYTES = 512 << 20, MAX_FILES = 20_000;

const letters = (hex: string) => hex.replace(/./g, c => String.fromCharCode(97 + parseInt(c, 16)));
export const idOfKey = (key: Uint8Array) => letters(createHash('sha256').update(key).digest('hex').slice(0, 32));

/** The few protobuf fields a CRX header has: every one is a length-delimited blob. */
function fields(buf: Buffer) {
  const out: [number, Buffer][] = [];
  let at = 0;
  const varint = () => {
    let n = 0, by = 1;
    for (;;) { if (at >= buf.length || by > 2 ** 35) throw new Error('The package header is damaged'); const b = buf[at++]; n += (b & 127) * by; if (b < 128) return n; by *= 128; }
  };
  while (at < buf.length) {
    const tag = varint();
    if (tag % 8 !== 2) throw new Error('The package header is damaged');
    const size = varint();
    if (at + size > buf.length) throw new Error('The package header is damaged');
    out.push([Math.floor(tag / 8), buf.subarray(at, at += size)]);
  }
  return out;
}

/** Checks a CRX3 as Chrome does: every signature, the id they belong to, and that the Web Store itself signed it. */
export function openCrx(crx: Buffer, id: string) {
  if (crx.toString('latin1', 0, 4) !== 'Cr24' || crx.readUInt32LE(4) !== 3) throw new Error('This is not a Chrome extension package');
  const start = 12 + crx.readUInt32LE(8);
  if (start > crx.length) throw new Error('The package is cut short');
  const header = fields(crx.subarray(12, start)), zip = crx.subarray(start);
  const signed = header.find(([n]) => n === 10000)?.[1] ?? Buffer.alloc(0);
  const size = Buffer.alloc(4); size.writeUInt32LE(signed.length);
  const payload = Buffer.concat([Buffer.from('CRX3 SignedData\0', 'latin1'), size, signed, zip]);
  const keys = header.filter(([n]) => n === 2 || n === 3).map(([, proof]) => {
    const part = new Map(fields(proof)), key = part.get(1), signature = part.get(2);
    if (!key || !signature || !verify('sha256', payload, createPublicKey({ key, format: 'der', type: 'spki' }), signature)) throw new Error('The package has a bad signature');
    return key;
  });
  const claimed = letters(new Map(fields(signed)).get(1)?.toString('hex') ?? '');
  const key = keys.find(k => idOfKey(k) === claimed);
  if (claimed !== id || !key) throw new Error('The package is signed for another extension');
  if (!keys.some(k => createHash('sha256').update(k).digest('hex') === STORE_KEY)) throw new Error('The package is not signed by the Chrome Web Store');
  return { key: key.toString('base64'), zip };
}

/** Unpack into a new, empty folder. Only plain files come out: no links, no modes, nothing outside `into`. */
export async function unzip(zip: Buffer, into: string) {
  const broken = () => new Error('The package archive is damaged');
  let end = zip.length - 22;
  while (end >= 0 && zip.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0) throw broken();
  const count = zip.readUInt16LE(end + 10);
  if (count > MAX_FILES) throw new Error('The package has too many files');
  let at = zip.readUInt32LE(end + 16), total = 0;
  const seen = new Set<string>();
  for (let i = 0; i < count; i++) {
    if (at + 46 > zip.length || zip.readUInt32LE(at) !== 0x02014b50) throw broken();
    const method = zip.readUInt16LE(at + 10), crc = zip.readUInt32LE(at + 16), packed = zip.readUInt32LE(at + 20), size = zip.readUInt32LE(at + 24);
    const nameLength = zip.readUInt16LE(at + 28), local = zip.readUInt32LE(at + 42);
    const name = zip.toString('utf8', at + 46, at + 46 + nameLength);
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
    if (name.endsWith('/')) continue;
    const to = join(into, name);
    if (!to.startsWith(into + sep) || /[\\\0]/.test(name) || seen.has(to)) throw broken();
    seen.add(to);
    // Chrome's own bookkeeping. An unpacked extension may not bring it.
    if (name.startsWith('_metadata/')) continue;
    if ((total += size) > MAX_BYTES) throw new Error('The package is too large');
    if (local + 30 > zip.length || zip.readUInt32LE(local) !== 0x04034b50) throw broken();
    const from = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28), raw = zip.subarray(from, from + packed);
    const data = method === 0 ? raw : method === 8 ? inflateRawSync(raw, { maxOutputLength: Math.max(size, 1) }) : null;
    if (!data || data.length !== size || crc32(data) !== crc) throw broken();
    await mkdir(dirname(to), { recursive: true });
    await writeFile(to, data);
  }
}
