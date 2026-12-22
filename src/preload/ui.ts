import { contextBridge, ipcRenderer } from 'electron';
contextBridge.exposeInMainWorld('kudzu', {
  act: (name: string, ...args: unknown[]) => ipcRenderer.invoke('act', name, ...args),
  onState: (fn: (s: unknown) => void) => ipcRenderer.on('state', (_e, s) => fn(s)),
  onTell: (fn: (what: string, arg: unknown) => void) => ipcRenderer.on('tell', (_e, what, arg) => fn(what, arg)),
});
