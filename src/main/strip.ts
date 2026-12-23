import { clipboard } from 'electron';
import { readFile } from 'node:fs/promises';
import type { Kudzu } from './kudzu.ts';
import type { Tab } from './tab.ts';
import type { Win } from './window.ts';
import { asUrl } from '../shared/site.ts';
import type { TabCard } from '../shared/types.ts';

/** The tabs being dragged, from whichever window; `whole`: a group, taken by its name. */
let drag: { win: Win; tabs: Tab[]; whole: boolean } | null = null;
/** The page that was in front before the press that began the drag. */
let before: Tab | null = null;

/** What the tab list asks for, beyond showing, closing and moving one tab. */
export async function stripAct(k: Kudzu, win: Win, name: string, a: any[]): Promise<unknown> {
  const find = (id: unknown) => [...k.tabs()].find(t => t.id === id && t.win.private === win.private), mine = (id: unknown) => win.tabs.find(t => t.id === id);
  const others = () => [...k.windows].filter(w => w !== drag?.win && w.private === win.private && !w.popup);
  switch (name) {
    // choosing
    case 'press': { const t = mine(a[0]); before = win.active; if (t && t !== win.active && !win.chosen.has(t)) { win.clearOver(); win.show(t); } return; }
    case 'choose': { const t = mine(a[0]); if (t && ['toggle', 'range', 'more'].includes(a[1])) { win.clearOver(); win.choose(t, a[1]); } return; }
    // dragging
    case 'drag': {
      const g = a[1] ? win.tabs.filter(t => t.group === a[1]) : [], t = mine(a[0]);
      drag = { win, tabs: g.length ? g : win.picked(t ?? null), whole: g.length > 0 };
      win.lift('drag', true);
      for (const w of others()) w.tell('drag', true);
      return;
    }
    case 'over': if (drag && before && drag.tabs.includes(win.active!) && win.tabs.includes(before) && !drag.tabs.includes(before) && drag.win === win) win.show(before); return;
    case 'drop': case 'dropSide': {
      const d = drag;
      if (!d || d.win.private !== win.private || win.popup) return;
      drag = null;
      for (const w of k.windows) { w.lift('drag', false); w.tell('drag', false); } // here, as the window it came from may be about to go
      if (name === 'dropSide') {
        const stay = win.active;
        if (d.win !== win) win.take(d.tabs);
        if (stay && !d.tabs.includes(stay)) win.join(stay, d.tabs[0], a[0] === 'left' ? 'left' : 'right');
        else if (stay && win.pair(stay)) win.join(win.half(stay)!, stay, a[0] === 'left' ? 'left' : 'right');
        win.show(d.tabs[0]);
        return;
      }
      if (d.win !== win) win.take(d.tabs);
      // (tab, whether after it, group, pinned); no tab is the end of the list
      const at = mine(a[0]), after = at && (win.pair(at)?.right ?? at), next = !at ? null : a[1] ? win.tabs[win.tabs.indexOf(after!) + 1] ?? null : at;
      win.move(d.tabs, next, d.whole ? d.tabs[0].group : typeof a[2] === 'number' ? a[2] : null, d.whole ? false : !!a[3]);
      if (d.tabs.length === 1) win.show(d.tabs[0]);
      return;
    }
    case 'dragEnd': {
      const d = drag;
      drag = null;
      for (const w of k.windows) { w.lift('drag', false); w.tell('drag', false); }
      if (d && a[0] === true && !d.win.popup && d.win.tabs.some(t => !d.tabs.includes(t) && d.win.half(t) !== d.tabs[0])) k.openWindow({ private: win.private, empty: true }).take(d.tabs);
      return;
    }
    // side by side
    case 'share': if (typeof a[0] === 'number') win.setShare(a[0]); return;
    case 'turn': { const t = mine(a[0]); if (t && win.shows(t)) { win.turnTo(t); win.focus(); } return; }
    case 'keepPeek': return win.keepPeek();
    case 'splitMenu': return k.menus.split(win);
    // the rest
    case 'lift': win.lift('card', a[0] === true); return;
    case 'edge': return win.edge(a[0] === true);
    case 'out': return win.slide(a[0] === true);
    case 'card': { const t = mine(a[0]); return t ? card(win, t) : null; }
    case 'closed': return win.private ? [] : k.closedTabs.list();
    case 'reopen': win.setOverlay(null); return k.closedTabs.reopen(a[0]);
    case 'media': if (find(a[0])) await k.media.act(a[0], a[1]); return;
    case 'rename': { const g = win.groups.find(g => g.id === a[0]); if (g) { g.name = String(a[1]).trim().slice(0, 60); win.saveSoon(); win.push(); } return; }
    // Chrome on Linux: the middle button opens what is selected, wherever it was selected. Here only when that is an address: nothing is searched for unasked.
    case 'newFromSelection': { const url = asUrl((process.platform === 'linux' ? await clipboard.selection.readText().catch(() => '') : '').trim().slice(0, 2000)); win.clearOver(); win.add(url ? { url } : {}); return; }
  }
}

const pictures = new WeakMap<Tab, { url: string; at: number; data: string }>();
async function card(win: Win, t: Tab): Promise<TabCard> {
  const wc = t.wc, had = pictures.get(t), same = had?.url === t.url;
  let picture = same ? had.data : null, memory: number | null = null, shared = 0;
  if (wc) {
    const pid = wc.getOSProcessId();
    memory = await footprint(pid);
    shared = [...win.k.tabs()].filter(o => o !== t && o.wc?.getOSProcessId() === pid).length;
    if (!win.shows(t) && !t.inner && !t.error && !t.loading && !(same && Date.now() - had.at < 10_000)) {
      const shot = await wc.capturePage(undefined, { stayHidden: true }).catch(() => null);
      if (shot && !shot.isEmpty()) { picture = `data:image/jpeg;base64,${shot.resize({ width: 480, quality: 'good' }).toJPEG(72).toString('base64')}`; pictures.set(t, { url: t.url, at: Date.now(), data: picture }); }
    }
  }
  return { memory, shared, picture: t.inner || t.error || win.shows(t) ? null : picture };
}
/** What the process has for itself, as Chrome counts it. */
async function footprint(pid: number): Promise<number | null> {
  try {
    const text = await readFile(`/proc/${pid}/status`, 'utf8'), kb = (name: string) => Number(new RegExp(`^${name}:\\s+(\\d+)`, 'm').exec(text)?.[1] ?? 0);
    return (kb('RssAnon') + kb('VmSwap')) * 1024 || null;
  } catch { return null; }
}
