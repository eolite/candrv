import * as path from 'path';
import { app, BrowserWindow, ipcMain, Menu } from 'electron';
import { CanTransport, CanMessage } from './can-transport';

app.disableHardwareAcceleration();

// ── CAN driver state ──

let transport: CanTransport | null = null;
let win: BrowserWindow | null = null;
let connected = false;

interface CandrvFrame extends CanMessage { direction: 'rx' | 'tx'; }

const BATCH_MS = 20;
const BATCH_MAX = 128;
let pending: CandrvFrame[] = [];
let batchTimer: NodeJS.Timeout | null = null;

function send(channel: string, payload: unknown): void {
  win?.webContents.send(channel, payload);
}

function flush(): void {
  if (batchTimer) { clearTimeout(batchTimer); batchTimer = null; }
  if (!pending.length) return;
  const batch = pending;
  pending = [];
  send('evt:candrvFrames', batch);
}

function enqueue(frame: CandrvFrame): void {
  pending.push(frame);
  if (pending.length >= BATCH_MAX) { flush(); return; }
  if (!batchTimer) batchTimer = setTimeout(flush, BATCH_MS);
}

// ── IPC handlers ──

ipcMain.handle('candrv:list', async () => {
  const t = new CanTransport();
  return t.list();
});

ipcMain.handle('candrv:open', async (_e, channelName: string, baudRate: number) => {
  if (transport) {
    flush();
    await transport.close();
    transport = null;
    connected = false;
  }
  pending = [];
  const t = new CanTransport();
  t.setCallbacks({
    onData: (data) => enqueue({ ...data, direction: 'rx' }),
    onError: (msg) => send('evt:candrvError', msg),
    onStatus: (status) => send('evt:candrvStatus', {
      connected: status.connected, channel: channelName, baudRate, error: status.error,
    }),
  });
  const result = await t.open(channelName, baudRate);
  if (result.success) {
    transport = t;
    connected = true;
  }
  return result;
});

ipcMain.handle('candrv:close', async () => {
  flush();
  if (batchTimer) { clearTimeout(batchTimer); batchTimer = null; }
  if (!transport) return { success: true };
  const r = await transport.close();
  transport = null;
  connected = false;
  return r;
});

ipcMain.handle('candrv:send', async (_e, id: number, data: number[], isExtended: boolean) => {
  if (!transport || !connected) return { success: false, error: 'Not connected' };
  const result = await transport.send(id, data, isExtended);
  if (result.success) {
    enqueue({ type: 'can', id, data, isExtended, timestamp: Date.now(), direction: 'tx' });
  }
  return result;
});

ipcMain.handle('win:minimize', () => win?.minimize());
ipcMain.handle('win:close', () => win?.close());

// ── window ──

function createWindow(): void {
  win = new BrowserWindow({
    width: 1120,
    height: 800,
    resizable: false,
    maximizable: false,
    frame: false,
    transparent: true,
    icon: path.join(__dirname, '..', 'renderer', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      devTools: !app.isPackaged,
    },
  });
  Menu.setApplicationMenu(null);
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  win.on('closed', () => { win = null; });

  if (app.isPackaged) {
    win.webContents.on('before-input-event', (e, input) => {
      const k = (input.key || '').toLowerCase();
      if (k === 'f12') e.preventDefault();
      if (input.control && input.shift && (k === 'i' || k === 'j' || k === 'c')) e.preventDefault();
    });
  }
}

app.whenReady().then(createWindow);

let quitting = false;
app.on('before-quit', (e) => {
  if (quitting || !transport) return;
  e.preventDefault();
  quitting = true;
  flush();
  transport.close().finally(() => { transport = null; app.quit(); });
});

app.on('window-all-closed', () => app.quit());
