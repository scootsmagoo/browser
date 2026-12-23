import { ipcMain, type WebContents, type WebFrameMain } from 'electron';
import type { Kudzu } from './kudzu.ts';
import type { Tab } from './tab.ts';
import { hostName, isWeb, siteOf } from '../shared/site.ts';
import type { PasskeyInfo, PasskeyRequest } from '../shared/types.ts';

type Answer = 'native' | 'no' | 'go' | 'have';
interface Loan { tab: Tab; wc: WebContents; frame: number; n: number; rp: string; what: 'create' | 'get'; authenticator: string; attached: boolean; timer: NodeJS.Timeout; saved: Promise<boolean> | null; heard: (e: unknown, method: string, p: any) => void; left: (d: any) => void }
interface Waiting { tab: Tab; frame: WebFrameMain; n: number; rp: string; ids: string[]; answer(v: Answer): void }
const LOCALHOST = /^([^.]+\.)*localhost$/, LONGEST = 120_000;
const standard = (id: string) => Buffer.from(id, 'base64url').toString('base64');

/**
 * Passkeys kept in the vault. Chromium checks who asks and makes the signature, as with any security key: the key is one of its virtual
 * authenticators, plugged into the tab after you said yes, holding the one passkey you chose, and pulled out as soon as the answer is there.
 * In between there is none, and security keys work as ever.
 */
export class Passkeys {
  k: Kudzu;
  #loans = new Map<WebContents, Loan>(); #waiting = new Set<Waiting>(); #refused = new WeakMap<Tab, number>(); #asking = new Set<Tab>();
  constructor(k: Kudzu) {
    this.k = k;
    const from = (e: Electron.IpcMainInvokeEvent) => { const tab = k.byContents.get(e.sender.id), frame = e.senderFrame; return tab && !tab.copy && frame && isWeb(frame.origin) ? { tab, frame } : null; };
    ipcMain.handle('passkey-can', e => { const f = from(e); return !!f && !f.tab.win.private && k.store.settings.passkeys && !k.vault.locked(); });
    ipcMain.handle('passkey-ask', async (e, n, r) => {
      const f = from(e);
      if (!f || !Number.isInteger(n) || !['create', 'get', 'wait'].includes(r?.what) || typeof r.rp !== 'string' || !Array.isArray(r.ids)) return 'native';
      try { return await this.#ask(f.tab, f.frame, n, { what: r.what, rp: r.rp.toLowerCase().slice(0, 253), user: String(r.user ?? '').slice(0, 100), ids: r.ids.slice(0, 64).map((id: unknown) => standard(String(id).slice(0, 1500))) }); }
      catch (err) { console.error('a passkey:', (err as Error).message); return 'no'; }
    });
    ipcMain.handle('passkey-over', async (e, n) => {
      const loan = this.#loans.get(e.sender), frame = e.senderFrame?.frameTreeNodeId;
      for (const w of this.#waiting) if (w.n === n && w.frame.frameTreeNodeId === frame) { this.#waiting.delete(w); w.answer('no'); }
      return loan && loan.n === n && loan.frame === frame ? this.#end(loan) : false;
    });
  }
  /** Whether a frame may speak for this name: its own host, or one above it in the same site. */
  #mayUse(frame: WebFrameMain, rp: string) {
    const { protocol, hostname } = new URL(frame.origin);
    if (protocol !== 'https:' && !LOCALHOST.test(hostname)) return false;
    return hostname === rp || hostname.endsWith('.' + rp) && siteOf(`https://${rp}`) === siteOf(frame.origin);
  }
  async #ask(tab: Tab, frame: WebFrameMain, n: number, r: PasskeyRequest): Promise<Answer> {
    const { vault, store, filler } = this.k;
    await vault.ready;
    if (!store.settings.passkeys || vault.locked() || !this.#mayUse(frame, r.rp) || r.what === 'create' && tab.win.private) return 'native';
    const have = vault.passkeys(r.rp), fit = r.what === 'create' ? [] : have.filter(p => !r.ids.length || r.ids.includes(p.credential));
    if (r.what !== 'create' && !fit.length) return 'native';
    if (r.what === 'wait') return new Promise(done => { // it is offered in the list under the name's field
      for (const w of this.#waiting) if (w.tab === tab) { this.#waiting.delete(w); w.answer('no'); }
      this.#waiting.add({ tab, frame, n, rp: r.rp, ids: r.ids, answer: done });
    });
    if (this.#loans.has(tab.wc!) || this.#asking.has(tab)) return 'no';
    // After a no, a page has to wait for another press before it may ask again.
    const no = this.#refused.get(tab);
    if (no && !tab.hadGesture(Date.now() - no - 700)) return 'no';
    const where = frame.origin === tab.wc?.mainFrame.origin ? '' : ` The request comes from ${hostName(frame.origin)}, inside ${tab.site}.`, twin = r.what === 'create' && have.find(p => p.user === r.user);
    this.#asking.add(tab);
    const v = await tab.inFront(r.what === 'create'
      ? { title: `Make a passkey for ${r.rp}?`, text: `It signs you in${r.user ? ` as ${r.user}` : ''} without a password. It is kept in Kudzu’s vault on this computer, and nowhere else.${twin ? ' It may take the place of the one you have for that name.' : ''}${where}`, ok: 'Make it', fields: [], slow: true, other: 'Use a security key' }
      : { title: `Sign in to ${r.rp}`, text: `With a passkey from Kudzu’s vault.${where}`, ok: '', fields: [], slow: true, choices: fit.map(p => p.user || p.display || 'Unnamed account'), other: 'Use a security key' }).finally(() => this.#asking.delete(tab));
    if (v?.other) return 'native';
    const chosen = v && r.what === 'get' ? fit[+v.choice] : undefined;
    if (!v || r.what === 'get' && !chosen || !await filler.unlocked(tab.win)) { this.#refused.set(tab, Date.now()); return 'no'; }
    if (r.what === 'create' && have.some(p => r.ids.includes(p.credential))) return 'have'; // the site knows it already, and is told no more than that
    return await this.#lend(tab, frame, n, r.rp, r.what, chosen ? [chosen] : []) ? 'go' : 'no';
  }

  /** Passkeys a page is waiting for, for the list under its field. */
  offered(tab: Tab, frame: WebFrameMain): { key: PasskeyInfo; pick(): Promise<void> }[] {
    const w = [...this.#waiting].find(w => w.tab === tab && w.frame.frameTreeNodeId === frame.frameTreeNodeId);
    if (!w || !this.#mayUse(frame, w.rp)) return [];
    return this.k.vault.passkeys(w.rp).filter(p => !w.ids.length || w.ids.includes(p.credential)).map(key => ({ key, pick: async () => {
      if (!await this.k.filler.unlocked(tab.win) || !this.#waiting.delete(w)) return;
      w.answer(await this.#lend(tab, frame, w.n, w.rp, 'get', [key]).catch(() => false) ? 'go' : 'no');
    } }));
  }
  /** The one passkey that was plugged in is the one that was chosen. */
  chosen(wc: WebContents | null | undefined) { return !!wc && this.#loans.has(wc); }

  async #lend(tab: Tab, frame: WebFrameMain, n: number, rp: string, what: 'create' | 'get', keys: PasskeyInfo[]): Promise<boolean> {
    const { wc } = tab, { vault } = this.k, id = frame.frameTreeNodeId;
    if (!wc || frame.isDestroyed() || frame.detached || this.#loans.has(wc) || !this.#mayUse(frame, rp)) return false;
    const { debugger: d } = wc, attached = !d.isAttached(), full = await Promise.all(keys.map(k => vault.passkey(k.id)));
    const loan: Loan = { tab, wc, frame: id, n, rp, what, attached, authenticator: '', saved: null, timer: setTimeout(() => void this.#end(loan), LONGEST),
      heard: (_e, method, p) => { if (p?.authenticatorId === loan.authenticator && (method === 'WebAuthn.credentialAdded' || method === 'WebAuthn.credentialAsserted')) { this.#heard(loan, method, p.credential); void this.#pull(loan); } }, // one yes, one signature
      left: details => { if (!details.isSameDocument && (details.isMainFrame || details.frame?.frameTreeNodeId === id)) void this.#end(loan); } };
    this.#loans.set(wc, loan);
    try {
      if (attached) d.attach('1.3');
      d.on('message', loan.heard); wc.on('did-start-navigation', loan.left);
      await d.sendCommand('WebAuthn.enable', { enableUI: false });
      loan.authenticator = (await d.sendCommand('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', ctap2Version: 'ctap2_1', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true, defaultBackupEligibility: false, defaultBackupState: false } })).authenticatorId;
      for (const p of full) if (p) await d.sendCommand('WebAuthn.addCredential', { authenticatorId: loan.authenticator, credential: { credentialId: p.credential, isResidentCredential: true, rpId: p.rp, privateKey: p.key, userHandle: p.handle, signCount: p.count, userName: p.user, userDisplayName: p.display, backupEligibility: false, backupState: false } });
      tab.win.focus(); // Chromium answers only a page that has the keyboard
      return this.#loans.get(wc) === loan;
    } catch (e) { console.error('a passkey:', (e as Error).message); await this.#end(loan); return false; }
  }
  #heard(loan: Loan, method: string, c: any) {
    const { vault, sites } = this.k, secret = loan.tab.win.private;
    if (c?.rpId !== loan.rp) { loan.saved = Promise.resolve(false); return; } // somebody else in the tab
    if (method === 'WebAuthn.credentialAsserted') { vault.passkeyUsed(c.credentialId, c.signCount, secret ? null : Date.now()); loan.saved = Promise.resolve(true); return; }
    if (loan.what !== 'create') return;
    loan.saved = vault.addPasskey({ credential: c.credentialId, rp: c.rpId, user: String(c.userName ?? '').slice(0, 300), display: String(c.userDisplayName ?? '').slice(0, 300), handle: c.userHandle ?? '', key: c.privateKey, count: c.signCount })
      .then(() => { sites.keep(siteOf(`https://${c.rpId}`), true); this.k.pushAll(); return true; }, e => { console.error('a passkey could not be kept:', e.message); return false; });
  }
  async #pull(loan: Loan) { const id = loan.authenticator; loan.authenticator = ''; if (id && !loan.wc.isDestroyed()) await loan.wc.debugger.sendCommand('WebAuthn.removeVirtualAuthenticator', { authenticatorId: id }).catch(() => {}); }
  /** Pull the key out. True when what it was for was done, and kept. */
  async #end(loan: Loan): Promise<boolean> {
    if (this.#loans.get(loan.wc) !== loan) return false;
    clearTimeout(loan.timer);
    const { wc } = loan;
    if (!wc.isDestroyed()) {
      const d = wc.debugger;
      await this.#pull(loan);
      await d.sendCommand('WebAuthn.disable').catch(() => {});
      d.off('message', loan.heard);
      if (!wc.isDestroyed()) wc.off('did-start-navigation', loan.left);
      if (loan.attached && !wc.isDestroyed() && d.isAttached()) d.detach();
    }
    this.#loans.delete(wc);
    return await loan.saved ?? false;
  }
}
