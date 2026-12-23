import { spawn } from 'node:child_process';
import { constants, existsSync } from 'node:fs';
import { access, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';

/** A program on this computer that extensions may talk to, as it registered itself for browsers of Chrome's kind. */
export interface NativeHost { name: string; description: string; path: string }
const FROM_HOST = 1024 * 1024, TO_HOST = 64 * 1024 * 1024; // Chrome's own limits

const config = process.env.XDG_CONFIG_HOME || join(homedir(), '.config');
/** Kudzu's own folder first, then where other browsers look. */
export const hostFolders = (own: string) => process.env.KUDZU_TEST ? [own] : [own, ...(process.platform === 'darwin'
  ? ['Google/Chrome', 'Chromium', 'BraveSoftware/Brave-Browser', 'Microsoft Edge'].map(b => join(homedir(), 'Library/Application Support', b, 'NativeMessagingHosts')).concat('/Library/Google/Chrome/NativeMessagingHosts')
  : ['google-chrome', 'chromium', 'BraveSoftware/Brave-Browser', 'microsoft-edge', 'vivaldi'].map(b => join(config, b, 'NativeMessagingHosts')).concat('/etc/opt/chrome/native-messaging-hosts', '/etc/chromium/native-messaging-hosts', '/etc/opt/edge/native-messaging-hosts'))];

/** Find a host by its name, and make sure it wants to hear from this extension. */
export async function findHost(name: string, extension: string, folders: string[]): Promise<NativeHost> {
  if (typeof name !== 'string' || name.length > 200 || !/^[a-z0-9_]+(\.[a-z0-9_]+)*$/.test(name)) throw new Error('Invalid native messaging host name specified.');
  const file = folders.map(f => join(f, `${name}.json`)).find(f => existsSync(f));
  if (!file) throw new Error('Specified native messaging host not found.');
  const m = await readFile(file, 'utf8').then(JSON.parse).catch(() => null);
  if (m?.name !== name || m.type !== 'stdio' || typeof m.path !== 'string' || !isAbsolute(m.path) || !Array.isArray(m.allowed_origins)) throw new Error('Specified native messaging host not found.');
  if (!m.allowed_origins.includes(`chrome-extension://${extension}/`)) throw new Error('Access to the specified native messaging host is forbidden.');
  await access(m.path, constants.X_OK).catch(() => { throw new Error('Failed to start native messaging host.'); });
  return { name, description: String(m.description ?? '').slice(0, 300), path: m.path };
}

/** Start it, without a shell. Messages are JSON with their length before them; anything else ends it. */
export function talk(host: NativeHost, extension: string, hear: (message: unknown) => void, ended: (error: string) => void) {
  const child = spawn(host.path, [`chrome-extension://${extension}/`], { cwd: dirname(host.path), shell: false, stdio: ['pipe', 'pipe', 'ignore'] });
  let held: Buffer[] = [], size = 0, over = false;
  const end = (error: string) => {
    if (over) return;
    over = true; held = [];
    child.stdin.end();
    const late = setTimeout(() => child.kill('SIGKILL'), 3000); late.unref(); child.once('exit', () => clearTimeout(late)); // closing its input tells it to go
    ended(error);
  };
  child.on('error', () => end('Failed to start native messaging host.'));
  child.on('exit', () => setImmediate(() => end('Native host has exited.')));
  child.stdin.on('error', () => {}); // it went first
  child.stdout.on('data', (part: Buffer) => {
    if (over) return;
    held.push(part); size += part.length;
    while (size >= 4 && !over) {
      if (held[0]!.length < 4) held = [Buffer.concat(held)];
      const length = held[0]!.readUInt32LE(0);
      if (length > FROM_HOST) return end('Error when communicating with the native messaging host.');
      if (size < 4 + length) return;
      const all = held.length > 1 ? Buffer.concat(held) : held[0]!, text = all.toString('utf8', 4, 4 + length), rest = all.subarray(4 + length);
      held = rest.length ? [rest] : []; size = rest.length;
      let message: unknown; try { message = JSON.parse(text); } catch { return end('Error when communicating with the native messaging host.'); }
      hear(message);
    }
  });
  return {
    post(message: unknown) {
      const body = Buffer.from(JSON.stringify(message ?? null)), head = Buffer.alloc(4);
      if (body.length > TO_HOST) return end('Error when communicating with the native messaging host.');
      head.writeUInt32LE(body.length);
      if (!over) child.stdin.write(Buffer.concat([head, body]));
    },
    close: () => end(''),
  };
}
