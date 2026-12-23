// The way between the browser and its own extension (src/guard/guard.ts). Registered for that extension's address alone.
import { ipcRenderer } from 'electron';
import type { GuardBridge } from '../guard/guard.ts';

// Electron gives a background page no world apart from its preloads', so this is simply there; nobody's code but Kudzu's runs in it.
Object.assign(globalThis, { kudzuGuard: { hear: fn => { ipcRenderer.on('guard', (_e, what, value) => fn(what, value)); }, say: (what, value) => ipcRenderer.send('guard', what, value) } satisfies GuardBridge });
