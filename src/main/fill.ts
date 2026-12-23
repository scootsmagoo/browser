import { WebContentsView, ipcMain, type Input, type WebFrameMain } from 'electron';
import { dirname, join } from 'node:path';
import { strongPassword, type Kudzu } from './kudzu.ts';
import type { Tab } from './tab.ts';
import type { Win } from './window.ts';
import { cardEnd, cardLabel, luhn, type Asked, type Purpose, type Rect, type Values } from '../shared/forms.ts';
import { countryCode } from '../shared/places.ts';
import { LOCAL, hostName, isWeb, siteOf } from '../shared/site.ts';
import type { Address, ListRow, ListState } from '../shared/types.ts';

type Row = ListRow & { pick(): unknown };
interface Open { win: Win; tab: Tab; frame: WebFrameMain; origin: string; asked: Asked; rows: Row[]; heads: ListState['heads']; at: number; selected: number; spot: string }
/** What was typed and sent, until it shows whether the site took it. */
interface Sent { origin: string; username: string; password: string; old?: string; fresh: boolean; id?: number; frame: number; at: number; moved: boolean; gone: number; offer?: Tab['offer']; values?: Values }
export interface Offer { origin: string; username: string; password: string; update: boolean; via: string | null; what: 'login' | 'card' | 'address'; label: string; id?: number; values?: Values; /** The sites it may stay up on. */ sites: string[] }

const EARLY = 500; // a press this soon was meant for what was there before the list
const ROW = 44, FOOT = 34, HEAD = 26, PAD = 8, EDGE = { x: 8, near: 2, far: 10 };
const PURPOSES: readonly Purpose[] = ['name', 'given-name', 'family-name', 'organization', 'street-address', 'address-line1', 'address-line2', 'address-level2', 'address-level1', 'postal-code', 'country', 'tel', 'email', 'cc-name', 'cc-number', 'cc-exp', 'cc-exp-month', 'cc-exp-year'];
const SAID: Partial<Record<Purpose, string>> = { name: 'name', 'given-name': 'name', 'family-name': 'name', organization: 'company', 'street-address': 'street', 'address-line1': 'street', 'address-line2': 'street', 'address-level2': 'city', 'address-level1': 'state', 'postal-code': 'postcode', country: 'country', tel: 'phone', email: 'email', 'cc-name': 'name', 'cc-number': 'number', 'cc-exp': 'end date', 'cc-exp-month': 'end date', 'cc-exp-year': 'end date' };
const text = (v: unknown, max: number) => typeof v === 'string' ? v.slice(0, max) : '';
const rectOf = (v: any): Rect | null => v && [v.x, v.y, v.width, v.height].every(n => Number.isFinite(n) && Math.abs(n) < 1e5) ? { x: v.x, y: v.y, width: v.width, height: v.height } : null;
/** A page's word for it, cut down to what it may say. */
function clean(a: any): Asked | null {
  const rect = rectOf(a?.rect);
  if (!rect || !Number.isInteger(a.id) || !['user', 'pass', 'new', 'card', 'address'].includes(a.kind)) return null;
  return { id: a.id, rect, kind: a.kind, typed: text(a.typed, 200), name: text(a.name, 300), has: { user: a.has?.user === true, pass: a.has?.pass === true }, max: Number.isFinite(a.max) ? Math.max(0, Math.min(99, a.max)) : 99, sure: a.sure === true, passkey: a.passkey === true,
    purposes: Array.isArray(a.purposes) ? a.purposes.slice(0, 30).filter((p: any) => PURPOSES.includes(p)) : [] };
}
const valuesOf = (v: any): Values => Object.fromEntries(PURPOSES.flatMap(p => typeof v?.[p] === 'string' && v[p].trim() ? [[p, v[p].trim().slice(0, 300)]] : []));
/** Where a password may be typed and kept: over https, or on this computer and the network it is on. */
const trusted = (origin: string) => origin.startsWith('https://') || isWeb(origin) && LOCAL.test(new URL(origin).hostname);
/** Card numbers go only where nobody on the way can read them. */
const secret = (origin: string) => /^(https:\/\/|http:\/\/([^/]*\.)?localhost(:\d+)?$)/.test(origin);
const alive = (f: WebFrameMain) => { try { return !f.isDestroyed() && !f.detached; } catch { return false; } };

export const addressLine = (a: Address) => [a.street.split('\n')[0], a.city, [a.state, a.postal].filter(Boolean).join(' ')].filter(Boolean).join(', ');
export function addressValues(a: Address): Values {
  const [line1 = '', ...rest] = a.street.split('\n'), names = a.name.trim().split(/\s+/), family = names.length > 1 ? names.pop()! : '';
  return { name: a.name, 'given-name': names.join(' '), 'family-name': family, organization: a.organization, 'street-address': a.street, 'address-line1': line1, 'address-line2': rest.join(', '), 'address-level2': a.city, 'address-level1': a.state, 'postal-code': a.postal, country: a.country, tel: a.phone, email: a.email };
}

/** Filling in: the list under a field, what is put into the page when a row of it is chosen, and the offer to save what was typed. */
export class Filler {
  k: Kudzu;
  /** The part of the passwords page to open next. */
  wanted: string | null = null;
  #open: Open | null = null; #turn = 0;
  #views = new Map<Win, { view: WebContentsView; ready: Promise<void>; idle: NodeJS.Timeout | null }>();
  #questions = new Map<number, { frame: number; done(v: any): void }>(); #asked = 0;
  #half = new WeakMap<Tab, { site: string; username: string; at: number }>();
  #made = new WeakMap<Tab, { origin: string; password: string; id: number | null }>();
  #sent = new Map<Tab, Sent>(); #watch: NodeJS.Timeout | null = null;

  constructor(k: Kudzu) {
    this.k = k;
    const from = (e: Electron.IpcMainEvent) => {
      const tab = k.byContents.get(e.sender.id), frame = e.senderFrame;
      return tab && !tab.copy && !tab.inner && frame && isWeb(frame.origin) ? { tab, frame } : null;
    };
    ipcMain.on('forms-ask', (e, a) => { const f = from(e), asked = clean(a); if (f && asked) void this.#ask(f.tab, f.frame, asked).catch(err => console.error('filling in:', err.message)); });
    ipcMain.on('forms-moved', (e, id, r) => { const o = this.#open, rect = rectOf(r); if (o && rect && o.asked.id === id && e.senderFrame?.frameTreeNodeId === o.frame.frameTreeNodeId) { o.asked.rect = rect; void this.#place(o); } });
    ipcMain.on('forms-shut', (e, id) => { const o = this.#open; if (o && o.asked.id === id && e.senderFrame?.frameTreeNodeId === o.frame.frameTreeNodeId) this.hide(o.win, false); });
    ipcMain.on('forms-answer', (e, id, v) => { const q = this.#questions.get(id); if (q && e.senderFrame?.frameTreeNodeId === q.frame) { this.#questions.delete(id); q.done(v); } });
    ipcMain.on('login-used', (e, seen) => {
      const f = from(e);
      if (!f || !trusted(f.frame.origin) || typeof seen?.username !== 'string') return;
      void this.loginUsed(f.tab, f.frame, { username: text(seen.username, 300), password: text(seen.password, 1000), old: text(seen.old, 1000), fresh: seen.fresh === true }).catch(err => console.error('a login:', err.message));
    });
    ipcMain.on('forms-sent', (e, v) => { const f = from(e); if (f && trusted(f.frame.origin)) this.#formSent(f.tab, f.frame, valuesOf(v)); });
    ipcMain.on('forms-again', e => { const f = from(e), s = f && this.#sent.get(f.tab); if (s && !s.moved && !s.offer && !f.tab.loading && s.frame === f.frame.frameTreeNodeId) this.#sent.delete(f.tab); });
  }

  /** Ask a frame's own side something. Null when it does not answer. */
  #question(frame: WebFrameMain, what: string, arg?: unknown): Promise<any> {
    const id = ++this.#asked;
    return new Promise(done => {
      const over = (v: any) => { clearTimeout(timer); this.#questions.delete(id); done(v); }, timer = setTimeout(over, 400, null);
      if (!alive(frame)) return over(null);
      this.#questions.set(id, { frame: frame.frameTreeNodeId, done: over });
      frame.send('forms-question', id, what, arg);
    });
  }
  /** The passphrase, if one is needed. Asked for over the page, in our own dialog. */
  async unlocked(win: Win): Promise<boolean> {
    const { vault } = this.k;
    await vault.ready;
    if (vault.locked()) return false;
    for (let says = 'They lock themselves when they have not been used for a while.'; vault.shut;) {
      const v = await win.askFor({ title: 'Unlock your passwords', text: says, ok: 'Unlock', fields: [{ name: 'word', label: 'Passphrase', value: '', secret: true }] });
      if (!v) return false;
      if (!await vault.unlock(v.word)) says = 'That is not it. Try again.';
    }
    return true;
  }

  // The list ----------------------------------------------------------------------------------------------------------------
  async #ask(tab: Tab, frame: WebFrameMain, asked: Asked) {
    const turn = ++this.#turn, { win } = tab, same = this.#open?.tab === tab && this.#open.asked.id === asked.id - 1 && this.#open.frame.frameTreeNodeId === frame.frameTreeNodeId;
    if (tab !== win.active || win.overlay || win.finding || win.popover || !frame.parent && !tab.hadGesture(1500)) return; // Electron does not tell of the mouse in other sites' frames; there the preload's word has to do
    const { rows, heads } = await this.#rows(tab, frame, asked);
    if (turn !== this.#turn || !alive(frame) || tab !== win.active) return;
    if (!rows.length) return this.hide(win);
    const was = same ? this.#open : null, stays = !!was && was.rows.length === rows.length && was.rows.every((r, i) => r.title === rows[i].title && r.detail === rows[i].detail);
    const o: Open = { win, tab, frame, origin: frame.origin, asked, rows, heads, at: was?.at ?? Date.now(), selected: stays ? was.selected : -1 /* an arrow key can be quicker than the answer to the letter before it */, spot: was?.spot ?? '' };
    if (this.#open && this.#open.win !== win) this.hide(this.#open.win);
    this.#open = o;
    await this.#place(o);
  }
  async #rows(tab: Tab, frame: WebFrameMain, asked: Asked): Promise<{ rows: Row[]; heads: ListState['heads'] }> {
    const { vault, store } = this.k, { origin } = frame, rows: Row[] = [], heads: ListState['heads'] = [], begins = (s: string) => s.toLowerCase().startsWith(asked.typed.trim().toLowerCase());
    await vault.ready;
    const inside = origin !== tab.wc?.mainFrame.origin, open = (page: string, title: string): Row => ({ icon: 'more', title, detail: '', pick: () => { this.wanted = page; this.k.inner(tab.win, 'passwords'); } });
    if (inside) heads.push({ at: 0, text: `Into ${hostName(origin)}, which is inside ${tab.site}` });
    else if (!trusted(origin)) heads.push({ at: 0, text: 'Not encrypted: others on the way can read what you fill in' });
    if (!vault.locked() && (asked.kind === 'user' || asked.kind === 'pass' || asked.kind === 'new' && !asked.sure)) {
      const own = vault.forOrigin(origin), others = vault.forSite(origin), half = this.#half.get(tab)?.username, fits = (l: { username: string }) => asked.kind !== 'user' || begins(l.username);
      if (half) own.sort((a, b) => Number(b.username === half) - Number(a.username === half));
      const row = (l: { id: number; username: string }, detail: string): Row => ({ icon: 'key', title: l.username || 'Saved login', detail, pick: () => this.#fillLogin(l.id) });
      rows.push(...own.filter(fits).map(l => row(l, asked.has.pass ? '••••••••' : 'Fills in the name')));
      const more = others.filter(fits).slice(0, 20);
      if (more.length) { heads.push({ at: rows.length, text: `Saved for other parts of ${siteOf(origin)}` }); rows.push(...more.map(l => row(l, `Saved for ${hostName(l.origin)}`))); }
    }
    if (asked.passkey || asked.kind === 'user' || asked.kind === 'pass') {
      const keys = this.k.passkeys.offered(tab, frame).filter(p => asked.kind === 'pass' || begins(p.key.user));
      for (const h of heads) if (h.at) h.at += keys.length;
      rows.unshift(...keys.map(({ key, pick }): Row => ({ icon: 'passkey', title: key.user || key.display || 'Unnamed account', detail: `Passkey for ${key.rp}`, pick })));
    }
    if (asked.kind === 'new' && !asked.typed && !tab.win.private && !vault.locked() && trusted(origin)) {
      const password = strongPassword(asked.max < 8 ? undefined : asked.max);
      rows.unshift({ icon: 'key', title: 'Use a strong password, and save it', detail: password, code: true, pick: () => this.#fillNew(password) });
      for (const h of heads) if (h.at) h.at++;
    }
    if (rows.length) rows.push(open('logins', 'Passwords…'));
    else if (store.settings.fillForms && asked.purposes.length) {
      const [mine] = asked.purposes, said = [...new Set(asked.purposes.map(p => SAID[p]))].join(', ');
      if (asked.kind === 'card') {
        if (!secret(origin)) return { rows: [], heads };
        const digits = asked.typed.replace(/\D/g, ''), now = new Date();
        for (const c of vault.locked() ? [] : vault.cards()) if (mine !== 'cc-number' || !digits) rows.push({ icon: 'card', title: c.label, detail: new Date(c.year, c.month) <= now ? `Ran out ${c.month}/${c.year}` : `${c.name ? c.name + ', ' : ''}${c.month}/${c.year}`, pick: () => this.#fillCard(c.id) });
        if (rows.length) heads.push({ at: 0, text: `Fills in ${said}` });
      } else if (asked.kind === 'address' || asked.kind === 'user') {
        const seen = new Set<string>();
        for (const a of vault.addresses()) {
          const v = addressValues(a), title = (mine === 'country' ? a.name : v[mine]) ?? '';
          if (!title || !begins(title)) continue;
          const detail = asked.purposes.length > 1 ? [mine === 'name' ? '' : a.name, addressLine(a)].filter(Boolean).join(', ') : '';
          if (!seen.has(title + detail)) { seen.add(title + detail); rows.push({ icon: 'home', title: title.replace(/\n/g, ', '), detail, pick: () => this.#fillAddress(a.id!) }); }
        }
        if (rows.length && asked.purposes.length > 1) heads.push({ at: 0, text: `Fills in ${said}` });
      }
      if (rows.length) { heads.sort((a, b) => a.at - b.at); rows.push(asked.kind === 'card' ? open('cards', 'Cards…') : open('addresses', 'Addresses…')); }
    }
    return { rows, heads };
  }

  /** Where the field is in the window, through all the frames around it. Null when it cannot be seen. */
  async #spot(o: Open): Promise<Rect | null> {
    const view = o.tab.view;
    if (!view) return null;
    let r = { ...o.asked.rect };
    for (let f: WebFrameMain = o.frame; f.parent; f = f.parent) {
      const { parent } = f, n = parent.frames.findIndex(c => c.frameTreeNodeId === f.frameTreeNodeId), at = rectOf(n < 0 ? null : await this.#question(parent, 'where', n));
      if (!at || r.x + r.width / 2 < 0 || r.y + r.height / 2 < 0 || r.x + r.width / 2 > at.width || r.y + r.height / 2 > at.height) return null;
      r = { ...r, x: r.x + at.x, y: r.y + at.y };
    }
    const zoom = o.tab.wc!.getZoomFactor(), b = view.getBounds();
    r = { x: r.x * zoom, y: r.y * zoom, width: r.width * zoom, height: r.height * zoom };
    if (r.x + r.width < 8 || r.y + r.height < 4 || r.x > b.width - 8 || r.y > b.height - 4) return null;
    return { ...r, x: b.x + r.x, y: b.y + r.y };
  }
  async #place(o: Open) {
    const at = await this.#spot(o);
    if (this.#open !== o) return;
    if (!at || !o.tab.view) return this.hide(o.win);
    const page = o.tab.view.getBounds(), want = Math.min(330, PAD + o.heads.length * HEAD + o.rows.reduce((n, r) => n + (r.icon === 'more' ? FOOT : ROW), 0));
    const below = page.y + page.height - at.y - at.height - 4, over = at.y - page.y - 4, above = below < want && over > below, height = Math.min(want, above ? over : below), width = Math.min(Math.max(at.width, 290), 440, page.width - 12);
    if (height < ROW + PAD || width < 160) return this.hide(o.win);
    const x = Math.max(page.x + 6, Math.min(at.x, page.x + page.width - width - 6)), y = above ? at.y - height - 2 : at.y + at.height + 2;
    const spot = [x, y, width, height].map(Math.round).join();
    if (o.spot !== spot) { if (o.spot) o.at = Date.now(); o.spot = spot; } // it has moved under the pointer
    const v = this.#view(o.win);
    await v.ready;
    if (this.#open !== o || v.view.webContents.isDestroyed()) return;
    this.#draw(o, above);
    v.view.setBounds({ x: Math.round(x) - EDGE.x, y: Math.round(y) - (above ? EDGE.far : EDGE.near), width: Math.round(width) + 2 * EDGE.x, height: Math.round(height) + EDGE.near + EDGE.far });
    if (o.win.root.children.at(-1) !== v.view) o.win.root.addChildView(v.view);
  }
  #above = false;
  #draw(o: Open, above = this.#above) {
    this.#above = above;
    this.#views.get(o.win)?.view.webContents.send('list', { heads: o.heads, rows: o.rows.map(({ icon, title, detail, code }) => ({ icon, title, detail, code })), selected: o.selected, private: o.win.private, above });
  }
  #view(win: Win) {
    const had = this.#views.get(win);
    if (had && !had.view.webContents.isDestroyed()) { if (had.idle) clearTimeout(had.idle); had.idle = null; return had; }
    const view = new WebContentsView({ webPreferences: { preload: join(dirname(this.k.uiPreload), 'list.cjs'), sandbox: true } }), wc = view.webContents;
    view.setBackgroundColor('#00000000');
    wc.on('will-navigate', e => e.preventDefault());
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.ipc.on('list-pick', (_e, i) => { const o = this.#open; if (o?.win === win && Date.now() - o.at >= EARLY) this.#pick(o, i); else o?.tab.wc?.focus(); });
    wc.ipc.on('list-hover', (_e, i) => { const o = this.#open; if (o?.win === win && o.rows[i]) { o.selected = i; this.#draw(o); } });
    wc.on('before-input-event', (e, i) => { const o = this.#open; if (o?.win === win && this.key(o.tab, i)) e.preventDefault(); });
    if (!had) { win.base.on('blur', () => this.hide(win)); win.base.once('closed', () => { const v = this.#views.get(win); this.#views.delete(win); if (v?.idle) clearTimeout(v.idle); if (v && !v.view.webContents.isDestroyed()) v.view.webContents.close(); }); }
    const made = { view, ready: wc.loadFile(join(dirname(this.k.uiFile), 'list.html')), idle: null };
    this.#views.set(win, made);
    return made;
  }
  /** Put the list away. The page is told, unless it is the one that said so. */
  hide(win: Win, tell = true) {
    const o = this.#open;
    if (o?.win !== win) return;
    this.#open = null; this.#turn++;
    if (tell && alive(o.frame)) o.frame.send('forms-shut', o.asked.id);
    const v = this.#views.get(win);
    if (!v || v.view.webContents.isDestroyed()) return;
    if (!win.base.isDestroyed()) win.root.removeChildView(v.view);
    v.idle ??= setTimeout(() => { v.idle = null; if (this.#open?.win !== win && !v.view.webContents.isDestroyed()) v.view.webContents.close(); }, 60_000);
  }
  /** A key pressed in the page while the list is up. True when it was for the list. */
  key(tab: Tab, i: Input): boolean {
    const o = this.#open;
    if (!o || o.tab !== tab || i.type !== 'keyDown' || i.control || i.alt || i.meta) return false;
    const n = o.rows.length;
    if (i.key === 'Escape') { this.hide(o.win); return true; }
    if (i.key === 'ArrowDown') o.selected = (o.selected + 1) % n; else if (i.key === 'ArrowUp') o.selected = (o.selected < 0 ? n : o.selected) === 0 ? n - 1 : (o.selected < 0 ? n : o.selected) - 1;
    else if (i.key === 'Enter' && o.selected >= 0) { if (Date.now() - o.at >= EARLY / 2 && !i.isAutoRepeat) this.#pick(o, o.selected); return true; }
    else { if (i.key === 'Tab' || i.key === 'Enter') this.hide(o.win); return false; }
    this.#draw(o);
    return true;
  }
  #picked: Open | null = null;
  #pick(o: Open, i: number) {
    const row = o.rows[i];
    if (!row) return;
    this.#picked = o;
    this.hide(o.win, false);
    void (async () => { try { await row.pick(); } catch (e) { console.error('filling in:', (e as Error).message); } finally { if (alive(o.frame)) o.frame.send('forms-shut', o.asked.id); } })();
  }

  // Filling in ------------------------------------------------------------------------------------------------------------------
  /** Put something into the field that was chosen for: only if the page is still the one that asked, and in front. */
  async #put(o: Open, what: () => Promise<Record<string, unknown> | undefined>) {
    if (!await this.unlocked(o.win)) return false;
    const values = await what();
    if (!values || !alive(o.frame) || o.frame.origin !== o.origin || o.tab !== o.win.active || o.win.overlay || o.tab.inner) return false;
    o.tab.wc?.focus();
    o.frame.send('forms-fill', { id: o.asked.id, origin: o.origin, ...values });
    return true;
  }
  async #fillLogin(id: number) {
    const o = this.#picked!, { vault } = this.k;
    const done = await this.#put(o, async () => {
      const l = await vault.get(id);
      if (!l || l.origin !== o.origin && !vault.forSite(o.origin).some(s => s.id === id)) return;
      this.#half.set(o.tab, { site: siteOf(o.origin), username: l.username, at: Date.now() });
      return { login: { username: l.username, password: o.asked.has.pass ? l.password : '' } }; // where there is no field for it, it stays here
    });
    if (done && !o.win.private) vault.used(id);
  }
  async #fillNew(password: string) {
    const o = this.#picked!, { vault, sites } = this.k, username = o.asked.name;
    if (!await this.#put(o, async () => ({ fresh: password }))) return;
    // Kept from this moment, whatever becomes of the form; but not over a password that still works.
    const id = o.asked.has.pass || vault.forOrigin(o.origin).some(l => l.username === username) ? null : await vault.save(o.origin, username, password);
    this.#made.set(o.tab, { origin: o.origin, password, id });
    if (id !== null) { sites.keep(siteOf(o.origin), true); this.k.pushAll(); }
  }
  async #fillCard(id: number) {
    const o = this.#picked!, { vault } = this.k;
    if (await this.#put(o, async () => {
      const c = await vault.card(id), all: Values | undefined = c && { 'cc-name': c.name, 'cc-number': c.number, 'cc-exp-month': String(c.month), 'cc-exp-year': String(c.year) };
      const end = o.asked.purposes.some(p => p.startsWith('cc-exp'));
      return all && { values: Object.fromEntries(Object.entries(all).filter(([p]) => p.startsWith('cc-exp') ? end : o.asked.purposes.includes(p as Purpose))) };
    }) && !o.win.private) vault.touched('cards', id);
  }
  async #fillAddress(id: number) {
    const o = this.#picked!, { vault } = this.k, a = vault.addresses().find(a => a.id === id);
    if (!a || !alive(o.frame) || o.frame.origin !== o.origin || o.tab !== o.win.active) return;
    o.tab.wc?.focus();
    o.frame.send('forms-fill', { id: o.asked.id, origin: o.origin, values: Object.fromEntries(Object.entries(addressValues(a)).filter(([p]) => o.asked.purposes.includes(p as Purpose))) });
    if (!o.win.private) vault.touched('addresses', id);
  }
  /** From the address bar: into the page itself, and frames of its own origin. */
  async fillFromBar(tab: Tab, id: number) {
    const { vault } = this.k, frame = tab.wc?.mainFrame, row = vault.list().find(l => l.id === id);
    if (!frame || !row || frame.origin !== row.origin || !await this.unlocked(tab.win)) return;
    const l = await vault.get(id);
    if (!l || !alive(frame) || frame.origin !== l.origin || tab !== tab.win.active) return;
    tab.win.focus();
    for (const f of frame.framesInSubtree) if (f.origin === l.origin) f.send('forms-fill', { id: null, origin: l.origin, login: { username: l.username, password: l.password } });
    this.#half.set(tab, { site: siteOf(l.origin), username: l.username, at: Date.now() });
    if (!tab.win.private) vault.used(id);
  }

  // Offering to save ---------------------------------------------------------------------------------------------------------------
  async loginUsed(tab: Tab, frame: WebFrameMain, seen: { username: string; password: string; old: string; fresh: boolean }) {
    const { vault, store } = this.k, { origin, frameTreeNodeId } = frame, site = siteOf(origin), half = this.#half.get(tab);
    if (tab.win.private) return;
    if (!seen.password) { this.#half.set(tab, { site, username: seen.username, at: Date.now() }); return; }
    await vault.ready;
    const username = seen.username || (half?.site === site && Date.now() - half.at < 15 * 60_000 ? half.username : ''), made = this.#made.get(tab), auto = made?.origin === origin && made.password === seen.password ? made : null;
    if (!store.settings.savePasswords && !auto || !auto && vault.never(origin)) return;
    const own = vault.forOrigin(origin);
    let id = own.find(l => l.username === username)?.id;
    if (vault.shut) { if (id !== undefined && !seen.old) return; } // whether it is the same password cannot be told without the passphrase
    else {
      if (id === undefined && (seen.old || !username)) for (const l of own) if ((await vault.get(l.id).catch(() => null))?.password === (seen.old || seen.password)) { id = l.id; break; }
      if (id !== undefined && !auto && (await vault.get(id).catch(() => null))?.password === seen.password) { vault.used(id); this.#sent.delete(tab); return; }
    }
    if (id === undefined && !username && own.length === 1 && (seen.old || seen.fresh)) id = own[0].id;
    if (auto?.id != null) { // kept already: it only lacked its name
      if (username) vault.rename(auto.id, username);
      this.#made.delete(tab); this.k.pushAll();
      return;
    }
    this.#wait(tab, { origin, username: id !== undefined ? own.find(l => l.id === id)!.username : username, password: seen.password, old: seen.old || undefined, fresh: seen.fresh, id, frame: frameTreeNodeId, at: Date.now(), moved: false, gone: 0 });
  }
  #formSent(tab: Tab, frame: WebFrameMain, values: Values) {
    const { vault, store } = this.k, base = { origin: frame.origin, username: '', password: '', fresh: true, frame: frame.frameTreeNodeId, at: Date.now(), moved: false, gone: 0, values };
    if (tab.win.private || !store.settings.fillForms) return;
    const number = (values['cc-number'] ?? '').replace(/\D/g, '');
    if (number) { if (secret(frame.origin) && !vault.locked() && luhn(number) && cardEnd(values) && !vault.cards().some(c => c.label === cardLabel(number))) this.#wait(tab, { ...base, values: { ...values, 'cc-number': number } }); return; }
    const a = addressFrom(values);
    if (a && !vault.addresses().some(b => b.street.toLowerCase() === a.street.toLowerCase() && b.postal === a.postal && b.name.toLowerCase() === a.name.toLowerCase())) this.#wait(tab, base);
  }
  #wait(tab: Tab, s: Sent) { this.#sent.set(tab, s); this.#watch ??= setInterval(() => { for (const t of this.#sent.keys()) void this.#check(t); if (!this.#sent.size) { clearInterval(this.#watch!); this.#watch = null; } }, 350); }
  /** The page, or a frame in it, went somewhere with an answer from the server. */
  arrived(tab: Tab, frame: number | null, code: number) {
    const s = this.#sent.get(tab);
    if (!s || frame !== null && frame !== s.frame) return;
    if ([401, 403, 407, 422, 429].includes(code) || code >= 500) { this.#sent.delete(tab); return; } // refused
    s.moved = true; s.gone = 0;
  }
  settled(tab: Tab) { if (this.#sent.has(tab)) void this.#check(tab); }
  /** Has the site taken it? The form that asked is gone, or the page after it does not ask again. */
  async #check(tab: Tab) {
    const s = this.#sent.get(tab), main = tab.wc?.mainFrame, age = Date.now() - (s?.at ?? 0);
    if (!s) return;
    if (!main || tab.win.closing || s.offer && (age > 12_000 || tab.offer !== s.offer)) { this.#sent.delete(tab); return; }
    if (age > 60_000) { this.#sent.delete(tab); if (this.#made.get(tab)?.password === s.password && s.password) this.#offer(tab, s); return; } // no telling; but a made-up password is known to nobody else
    if (tab.loading && age < 10_000) return;
    const own = s.frame === main.frameTreeNodeId ? null : main.framesInSubtree.find(f => f.frameTreeNodeId === s.frame);
    const says = (await Promise.all([main, ...(own ? [own] : [])].filter(f => !s.moved || f.origin === s.origin).map(f => this.#question(f, 'signin')))).filter(Boolean) as { asks: boolean; filled: boolean; sent: boolean }[];
    if (this.#sent.get(tab) !== s) return;
    const asks = says.some(a => a.asks === true), plain = !s.fresh && !s.old && !s.values; // only at an ordinary sign-in does being asked again mean no
    const still = s.values ? says.some(a => a.sent === true) : plain ? asks : says.some(a => a.filled === true);
    s.gone = still ? 0 : s.gone + 1;
    if (s.offer) { if (still && plain && !s.moved) { this.#sent.delete(tab); tab.offer = null; tab.win.layout(); tab.win.push(); } return; } // it came back: refused after all
    if (s.moved && plain && asks) { this.#sent.delete(tab); return; }
    if (!s.moved && s.gone < 3) return;
    const made = this.#made.get(tab);
    if (made && made.password === s.password && !this.k.vault.shut) { // it was chosen from the list: that was the yes
      this.#made.delete(tab); this.#sent.delete(tab);
      return this.#keepLogin(s);
    }
    this.#offer(tab, s);
  }
  #offer(tab: Tab, s: Sent) {
    const number = s.values?.['cc-number'];
    tab.offer = s.offer = { origin: s.origin, username: s.username, password: s.password, update: s.id !== undefined, via: null, sites: [siteOf(s.origin), tab.site], id: s.id, what: number ? 'card' : s.values ? 'address' : 'login', values: s.values, label: number ? cardLabel(number) : s.values ? addressLine(addressFrom(s.values)!) : '' };
    tab.win.layout(); tab.win.push();
  }
  async #keepLogin(o: { origin: string; username: string; password: string; id?: number }) {
    const { vault } = this.k, had = o.id !== undefined ? await vault.get(o.id) : undefined;
    if (had) await vault.edit(had.id, { ...had, username: o.username || had.username, password: o.password }); else await vault.save(o.origin, o.username, o.password);
  }
  /** The notice was answered. */
  async answer(win: Win, tab: Tab, yes: boolean | 'never' | 'change') {
    const o = tab.offer, { vault, sites } = this.k, done = () => { if (tab.offer === o) tab.offer = null; this.#sent.delete(tab); win.layout(); this.k.pushAll(); };
    if (!o) return;
    if (yes === 'never') { vault.setNever(o.origin, true); return done(); }
    if (!yes) return done();
    if (o.what !== 'login' || o.password) if (o.what !== 'address' && !await this.unlocked(win)) return;
    if (yes === 'change') {
      const v = await win.askFor({ title: `Save the login for ${hostName(o.origin)}`, text: '', ok: 'Save', fields: [{ name: 'username', label: 'Name', value: o.username }, { name: 'password', label: 'Password', value: o.password, secret: true }] }, tab);
      if (!v || !v.password) return;
      if (v.username !== o.username) o.id = vault.forOrigin(o.origin).find(l => l.username === v.username)?.id;
      Object.assign(o, v);
    }
    if (o.what === 'card') { const number = o.values!['cc-number']!; await vault.saveCard({ name: o.values!['cc-name'] ?? '', number, ...cardEnd(o.values!)! }, cardLabel(number)); return done(); }
    if (o.what === 'address') { vault.saveAddress(addressFrom(o.values!)!); return done(); }
    if (o.password) await this.#keepLogin(o);
    for (const site of new Set(o.sites)) if (site) sites.keep(site, true); // the one that asked, and the one it led to
    done();
  }
}
/** An address worth keeping: whose, where and in which town. */
function addressFrom(v: Values): Address | null {
  const name = v.name ?? [v['given-name'], v['family-name']].filter(Boolean).join(' '), street = v['street-address'] ?? [v['address-line1'], v['address-line2']].filter(Boolean).join('\n');
  if (!name || !street || !v['address-level2'] || !v['postal-code']) return null;
  return { name, organization: v.organization ?? '', street, city: v['address-level2'], state: v['address-level1'] ?? '', postal: v['postal-code'], country: countryCode(v.country ?? ''), phone: v.tel ?? '', email: v.email ?? '' };
}
