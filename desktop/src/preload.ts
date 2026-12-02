import { contextBridge, ipcRenderer, clipboard, webFrame } from 'electron';

/** The only API the page gets: no Node, no fs, just these messages. */
contextBridge.exposeInMainWorld('ccp', {
  init: () => ipcRenderer.invoke('init'),
  onState: (cb: (s: unknown) => void) => ipcRenderer.on('state', (_e, s) => cb(s)),
  onData: (cb: (id: string, data: string) => void) => ipcRenderer.on('pty-data', (_e, id, data) => cb(id, data)),
  input: (id: string, data: string) => ipcRenderer.send('pty-input', id, data),
  resize: (id: string, cols: number, rows: number) => ipcRenderer.send('pty-resize', id, cols, rows),
  setActive: (id: string) => ipcRenderer.send('set-active', id),
  openExisting: (sessionId: string, profile?: string) => ipcRenderer.send('open-existing', sessionId, profile),
  newSession: (cwd: string, prompt?: string, profile?: string) => ipcRenderer.send('new-session', cwd, prompt, profile),
  closeTab: (id: string) => ipcRenderer.send('close-tab', id),
  setGroup: (g: 'state' | 'project') => ipcRenderer.send('set-group', g),
  openExternal: (url: string) => ipcRenderer.send('open-external', url),
  readClipboard: () => clipboard.readText(),
  deleteSession: (o: { tabId?: string; sessionId?: string; cwd?: string }) => ipcRenderer.invoke('delete-session', o),
  pickFolder: () => ipcRenderer.invoke('pick-folder'),
  runnerTargets: (root: string, refresh?: boolean) => ipcRenderer.invoke('runner-targets', root, refresh),
  runStart: (root: string, id: string) => ipcRenderer.send('run-start', root, id),
  runStop: (id: string) => ipcRenderer.send('run-stop', id),
  runRemove: (id: string) => ipcRenderer.send('run-remove', id),
  runLog: (id: string, n?: number) => ipcRenderer.invoke('run-log', id, n),
  runTerminal: (id: string) => ipcRenderer.send('run-terminal', id),
  toolDetail: (tabId: string, toolId: string) => ipcRenderer.invoke('tool-detail', tabId, toolId),
  writeClipboard: (t: string) => clipboard.writeText(t),
  setZoom: (factor: number) => webFrame.setZoomFactor(factor),
});
