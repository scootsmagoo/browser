import type { Kudzu } from './kudzu.ts';
import type { Tab } from './tab.ts';
import type { Win } from './window.ts';
import type { MediaInfo } from '../shared/types.ts';

const PING = 1500, GAP = 4000; // shorter is a sound, not playing; and between two songs it still plays

/** What plays where you are not looking. */
export class Media {
  k: Kudzu;
  #since = new Map<Tab, number>(); #video = new Set<Tab>();
  /** Paused from the row, which therefore stays, so that it can go on. `muted`: the page could not be paused. */
  #paused: { tab: Tab; muted: boolean } | null = null;
  constructor(k: Kudzu) { this.k = k; }
  heard(tab: Tab) {
    if (tab.audible) {
      if (this.#paused && !this.#paused.muted) this.#paused = null;
      if (!this.#since.has(tab)) { this.#since.set(tab, Date.now()); setTimeout(() => { if (this.#since.has(tab)) void this.#look(tab).then(() => this.k.pushAll()); }, PING + 50); }
    } else setTimeout(() => { if (!tab.audible) { this.#since.delete(tab); this.k.pushAll(); } }, GAP);
  }
  async #ask(tab: Tab, code: string): Promise<boolean> {
    const got = await Promise.all((tab.wc?.mainFrame.framesInSubtree ?? []).slice(0, 40).map(f => f.executeJavaScript(code, true).catch(() => false)));
    return got.includes(true);
  }
  async #look(tab: Tab) { if (await this.#ask(tab, "[...document.querySelectorAll('video')].some(v => v.videoWidth > 0 && !v.paused && !v.disablePictureInPicture)")) this.#video.add(tab); else this.#video.delete(tab); }
  of(win: Win): MediaInfo | null {
    const now = Date.now(), here = (t: Tab) => t.win.private === win.private && t.win.tabs.includes(t) && !win.shows(t);
    const plays = [...this.#since].filter(([t, at]) => here(t) && !t.muted && now - at >= PING).sort((a, b) => b[1] - a[1])[0]?.[0], tab = plays ?? (this.#paused && here(this.#paused.tab) ? this.#paused.tab : null);
    return tab && { id: tab.id, title: tab.label(), icon: tab.icon, playing: tab === plays, video: this.#video.has(tab) };
  }
  async act(id: number, what: 'pause' | 'play' | 'pip' | 'away') {
    const tab = [...this.k.tabs()].find(t => t.id === id), wc = tab?.wc;
    if (!tab || !wc) return;
    if (what === 'away') { this.#paused = null; this.#since.delete(tab); }
    if (what === 'pause') {
      const paused: { tab: Tab; muted: boolean } = { tab, muted: false };
      this.#paused = paused;
      this.#since.delete(tab);
      for (const f of wc.mainFrame.framesInSubtree) f.send('media', 'pause');
      setTimeout(() => { if (tab.audible && this.#paused === paused) { paused.muted = true; tab.mute(true); } }, 900); // sound made without an element: all there is to do is not to hear it
    }
    if (what === 'play') {
      const muted = this.#paused?.tab === tab && this.#paused.muted;
      this.#paused = null; this.#since.set(tab, Date.now() - PING);
      if (muted) tab.mute(false); else for (const f of wc.mainFrame.framesInSubtree) f.send('media', 'play');
      setTimeout(() => { if (!tab.audible) { this.#since.delete(tab); this.k.pushAll(); } }, GAP);
    }
    if (what === 'pip') await this.#ask(tab, "(async () => { if (document.pictureInPictureElement) { await document.exitPictureInPicture(); return true; } const v = [...document.querySelectorAll('video')].filter(v => v.videoWidth && !v.paused).sort((a, b) => b.clientWidth - a.clientWidth)[0]; if (v) await v.requestPictureInPicture(); return !!v; })()");
    this.k.pushAll();
  }
}
