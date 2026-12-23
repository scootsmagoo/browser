// The list under a field: it shows what it is given, and says which row was pressed. Nothing of a page gets here but the names in the vault.
import { contextBridge, ipcRenderer } from 'electron';
contextBridge.exposeInMainWorld('kudzu', {}); // dom.ts looks for it
contextBridge.exposeInMainWorld('list', {
  onShow: (fn: (s: unknown) => void) => ipcRenderer.on('list', (_e, s) => fn(s)),
  pick: (i: number) => ipcRenderer.send('list-pick', i),
  hover: (i: number) => ipcRenderer.send('list-hover', i),
});
