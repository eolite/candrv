import { contextBridge, ipcRenderer, IpcRendererEvent } from 'electron';

const CH = {
  list: 'candrv:list',
  open: 'candrv:open',
  close: 'candrv:close',
  send: 'candrv:send',
};

const EV = {
  frames: 'evt:candrvFrames',
  status: 'evt:candrvStatus',
  error: 'evt:candrvError',
};

function subscribe<T>(channel: string, cb: (payload: T) => void): () => void {
  const listener = (_e: IpcRendererEvent, payload: T): void => cb(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

export interface CandrvApi {
  list(): Promise<any[]>;
  open(channel: string, baudRate: number): Promise<any>;
  close(): Promise<any>;
  send(id: number, data: number[], isExtended: boolean): Promise<any>;
  onFrames(cb: (frames: any[]) => void): () => void;
  onStatus(cb: (status: any) => void): () => void;
  onError(cb: (message: string) => void): () => void;
}

const api: CandrvApi = {
  list: () => ipcRenderer.invoke(CH.list),
  open: (channel, baudRate) => ipcRenderer.invoke(CH.open, channel, baudRate),
  close: () => ipcRenderer.invoke(CH.close),
  send: (id, data, isExtended) => ipcRenderer.invoke(CH.send, id, data, isExtended),
  onFrames: (cb) => subscribe(EV.frames, cb),
  onStatus: (cb) => subscribe(EV.status, cb),
  onError: (cb) => subscribe(EV.error, cb),
};

contextBridge.exposeInMainWorld('candrv', api);

contextBridge.exposeInMainWorld('winCtrl', {
  minimize: () => ipcRenderer.invoke('win:minimize'),
  close: () => ipcRenderer.invoke('win:close'),
});
