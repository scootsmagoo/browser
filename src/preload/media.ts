import { ipcRenderer } from 'electron';

/** Pausing from the tab list, and going on with the very same things. */
let held: HTMLMediaElement[] = [];
ipcRenderer.on('media', (_e, what: 'pause' | 'play') => {
  if (what === 'pause') { held = [...document.querySelectorAll<HTMLMediaElement>('video,audio')].filter(m => !m.paused); for (const m of held) m.pause(); }
  else for (const m of held.splice(0)) m.play().catch(() => { /* the page thinks otherwise */ });
});
