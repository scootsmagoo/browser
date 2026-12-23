import type { Rectangle, WebContentsView } from 'electron';
import type { Win } from './window.ts';

export const PANEL_HEAD = 38;
const EDGE = 5; // where the mouse takes hold of it to make it wider

/** An extension's side panel, at the right of the page for as long as you leave it there. Its head is drawn by the interface. */
export class SidePanel {
  win: Win; id: string; title: string; url: string; view: WebContentsView;
  constructor(win: Win, o: { id: string; title: string; url: string }, make: (onClose: () => void) => WebContentsView) {
    this.win = win; this.id = o.id; this.title = o.title; this.url = o.url;
    this.view = make(() => { if (win.beside === this) this.close(); });
    win.beside?.close();
    win.beside = this;
    this.view.webContents.on('before-input-event', (e, i) => { if (win.shortcut(i)) e.preventDefault(); });
    win.root.addChildView(this.view);
    win.layout(); win.push();
    this.view.webContents.focus();
  }
  /** How wide it is, with its edge, in the interface's own pixels. A page needs some room too. */
  get width() { return Math.min(this.win.k.store.settings.panel, Math.max(0, this.win.base.getContentBounds().width / this.win.scale - this.win.side - 320)); }
  /** At the right edge of `area`; under the interface while that covers the pages, else over it. */
  place(area: Rectangle, set: (view: WebContentsView, r: Rectangle) => void, covered: boolean, bare: boolean) {
    const { root, ui } = this.win, w = this.width, at = (v: WebContentsView) => root.children.indexOf(v);
    this.view.setVisible(!bare && w > EDGE);
    set(this.view, { x: area.x - w + EDGE, y: area.y + PANEL_HEAD, width: Math.max(0, w - EDGE), height: Math.max(0, area.height - PANEL_HEAD) });
    if (covered ? at(this.view) > at(ui) : at(this.view) < at(ui)) root.addChildView(covered ? ui : this.view);
  }
  go(url: string) { if (url !== this.url) { this.url = url; void this.view.webContents.loadURL(url).catch(() => {}); } }
  close() {
    const { win, view } = this;
    if (win.beside === this) win.beside = null;
    if (!win.base.isDestroyed()) win.root.removeChildView(view);
    if (!view.webContents.isDestroyed()) view.webContents.close();
    if (!win.closing) { win.layout(); win.focus(); win.push(); }
  }
}
