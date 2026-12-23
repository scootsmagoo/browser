import type { Input, MenuItemConstructorOptions } from 'electron';
import type { Kudzu } from './kudzu.ts';
import type { Win } from './window.ts';
import { COMMANDS, comboOf, findCommands, holder, keyOf, mayBind, type Command } from '../shared/commands.ts';
import { isWeb } from '../shared/site.ts';
import type { Found } from '../shared/types.ts';

const KEYS: Record<string, string> = { Plus: '+', Left: 'ArrowLeft', Right: 'ArrowRight', Up: 'ArrowUp', Down: 'ArrowDown', Space: ' ' };
/** The key press that `Win.shortcut` knows a command by. */
const press = (combo: string) => { const parts = combo.split('+'), key = parts.pop()!; return { type: 'keyDown', key: KEYS[key] ?? key, control: parts.includes('Ctrl'), alt: parts.includes('Alt'), shift: parts.includes('Shift'), meta: false } as Input; };

/** What can be done by name, and the keys for it, yours included. */
export class Commands {
  k: Kudzu;
  /** The window where the next key is one to be written down, not acted on. */
  recording: Win | null = null;
  constructor(k: Kudzu) { this.k = k; }
  get #keys() { return this.k.store.settings.keys; }

  /** A key was pressed. `known` does what a key has always done. True when it was Kudzu's. */
  key(win: Win, i: Input, known: (i: Input) => boolean): boolean {
    if (i.type !== 'keyDown') return false;
    if (this.recording === win) { if (win.active?.inner === 'shortcuts' && !win.overlay) return false; this.recording = null; }
    const combo = comboOf({ key: i.key, ctrl: i.control, alt: i.alt, shift: i.shift, meta: i.meta }), c = COMMANDS.find(c => keyOf(c, this.#keys) === combo);
    if (!c) return COMMANDS.some(c => c.key === combo) ? false : known(i); // one that was given another key leaves this one to the page
    if (!c.act) return known(c.key === combo ? i : press(c.key!));
    setImmediate(() => { if (!win.closing) void this.run(win, c); });
    return true;
  }
  run(win: Win, c: Command | undefined) {
    if (!c || !this.#fits(win, c)) return;
    if (c.act) return this.k.act(win, c.act[0], c.act.slice(1));
    win.shortcut(press(keyOf(c, this.#keys) || c.key!), true);
  }
  byId(id: string) { return COMMANDS.find(c => c.id === id); }

  is(win: Win, what: string) {
    const tab = win.active, { store, sites } = this.k;
    switch (what) {
      case 'pinned': return !!tab?.pinned;
      case 'muted': return !!tab?.muted;
      case 'sideHidden': return !win.sideShown;
      case 'reading': return !!tab?.page.reader;
      case 'darkened': return !!tab?.page.dark;
      case 'bookmarked': return !!tab && !!store.one('select 1 from bookmarks where url=?', tab.url);
      case 'kept': return !!tab && store.kept(tab.site);
      case 'shieldOff': return !!tab && !sites.shieldUp(tab.site, win.private);
      case 'bookmarksBar': return store.settings.bookmarksBar;
    }
    return false;
  }
  #fits(win: Win, c: Command) { return !c.needs || !!win.active?.wc && !win.active.inner && isWeb(win.active.url) && !(c.needs === 'open' && win.private); }
  label(win: Win, c: Command) { return c.on && this.is(win, c.on[0]) ? c.on[1] : c.label; }
  /** For the search: what fits here and now, as it would be done now. */
  find(win: Win, text: string, limit: number): Found[] {
    const all = COMMANDS.filter(c => this.#fits(win, c)).map(c => ({ ...c, label: this.label(win, c), words: `${c.words ?? ''} ${c.label} ${c.on?.[1] ?? ''}` }));
    return (text ? findCommands(all, text) : all).slice(0, limit).map(c => ({ kind: 'command', title: c.label, detail: '', typed: c.id, keys: keyOf(c, this.#keys) }));
  }
  /** Give a command a key; whoever had it goes without. '' takes the key away, null gives back the one it came with. */
  bind(id: string, combo: string | null) {
    const c = this.byId(id), keys = { ...this.#keys };
    if (!c || combo && !mayBind(combo)) return;
    const to = combo ?? c.key ?? '', other = to ? holder(to, keys, id) : undefined;
    if (other?.also?.includes(to)) return;
    if (other) keys[other.id] = '';
    if (to === (c.key ?? '')) delete keys[id]; else keys[id] = to;
    this.k.set('keys', keys);
  }
  /** Menus show the keys as they are now. */
  shown(items: MenuItemConstructorOptions[]): MenuItemConstructorOptions[] {
    return items.map(i => {
      const c = i.accelerator && i.registerAccelerator === false ? COMMANDS.find(c => c.key === i.accelerator) : undefined;
      return c || Array.isArray(i.submenu) ? { ...i, ...(c && { accelerator: keyOf(c, this.#keys) || undefined }), ...(Array.isArray(i.submenu) && { submenu: this.shown(i.submenu) }) } : i;
    });
  }
}
