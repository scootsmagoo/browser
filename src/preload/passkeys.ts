// Passkeys: when a page asks for one, the browser is asked first. If the vault is to answer, Chromium's own code still does the work, with a key
// lent to it for that one moment; if not, the request goes on as if this were not here.
import { contextBridge, ipcRenderer } from 'electron';
import type { PasskeyRequest } from '../shared/types.ts';

contextBridge.executeInMainWorld({
  func: (ask: (n: number, r: PasskeyRequest) => Promise<'native' | 'no' | 'go' | 'have'>, over: (n: number, made: boolean) => Promise<boolean>, can: () => Promise<boolean>) => {
    const Key = window.PublicKeyCredential, Box = window.CredentialsContainer?.prototype;
    if (!Key || !Box) return;
    const { create, get } = Box, own = Key.isUserVerifyingPlatformAuthenticatorAvailable, caps = (Key as any).getClientCapabilities as (() => Promise<Record<string, boolean>>) | undefined;
    const url = (b: BufferSource) => { let s = ''; for (const c of b instanceof ArrayBuffer ? new Uint8Array(b) : new Uint8Array(b.buffer, b.byteOffset, b.byteLength)) s += String.fromCharCode(c); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
    const ids = (list?: PublicKeyCredentialDescriptor[]) => [...list ?? []].slice(0, 64).map(c => url(c.id));
    const { apply } = Reflect, run = (fn: Function, box: CredentialsContainer, options: any): Promise<Credential | null> => apply(fn, box, [options]); // not through what a page can put in the place of `call`
    const refused = () => new DOMException('The operation either timed out or was not allowed.', 'NotAllowedError');
    let count = 0;
    const through = async (box: CredentialsContainer, native: typeof create | typeof get, options: any, describe: () => PasskeyRequest) => {
      let request: PasskeyRequest;
      try { request = describe(); } catch { return run(native, box, options); } // malformed: Chromium says what is wrong with it
      const n = ++count, { signal } = options, stop = () => void over(n, false);
      if (signal?.aborted) return run(native, box, options);
      signal?.addEventListener('abort', stop, { once: true });
      const answer = await ask(n, request);
      signal?.removeEventListener('abort', stop);
      if (answer === 'native' || signal?.aborted) return run(native, box, options);
      if (answer === 'have') throw new DOMException('There is a passkey for this account already.', 'InvalidStateError');
      if (answer !== 'go') throw refused();
      let made: Credential | null = null;
      // Not before it is kept does the site hear of a new key.
      try { made = await run(native, box, { ...options, mediation: undefined }); } finally { if (!await over(n, !!made) && made) throw refused(); }
      return made;
    };
    const mine = {
      create(this: CredentialsContainer, options?: any): Promise<Credential | null> {
        const o = options?.publicKey, algs = o?.pubKeyCredParams;
        if (!o || options.mediation === 'conditional' || o.authenticatorSelection?.authenticatorAttachment === 'cross-platform' || algs?.length && ![...algs].some((a: any) => a?.alg === -7)) return run(create, this, options);
        return through(this, create, options, () => ({ what: 'create', rp: String(o.rp.id ?? location.hostname), user: String(o.user.name ?? ''), ids: ids(o.excludeCredentials) }));
      },
      get(this: CredentialsContainer, options?: any): Promise<Credential | null> {
        const o = options?.publicKey;
        if (!o || options.mediation === 'silent') return run(get, this, options);
        return through(this, get, options, () => ({ what: options.mediation === 'conditional' ? 'wait' : 'get', rp: String(o.rpId ?? location.hostname), user: '', ids: ids(o.allowCredentials) }));
      },
    };
    const put = (on: object, name: string, value: unknown) => Object.defineProperty(on, name, { value, writable: true, configurable: true, enumerable: true });
    put(Box, 'create', mine.create); put(Box, 'get', mine.get);
    put(Key, 'isUserVerifyingPlatformAuthenticatorAvailable', { async isUserVerifyingPlatformAuthenticatorAvailable() { return await can() || own.call(Key); } }.isUserVerifyingPlatformAuthenticatorAvailable);
    if (caps) put(Key, 'getClientCapabilities', { async getClientCapabilities() { const all = await caps.call(Key); return await can() ? { ...all, userVerifyingPlatformAuthenticator: true, passkeyPlatformAuthenticator: true } : all; } }.getClientCapabilities);
  },
  args: [(n: number, r: PasskeyRequest) => ipcRenderer.invoke('passkey-ask', n, r), (n: number, made: boolean) => ipcRenderer.invoke('passkey-over', n, made), () => ipcRenderer.invoke('passkey-can')],
});
