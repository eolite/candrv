interface CandrvApi {
  list(): Promise<{ name: string; type: string; description: string }[]>;
  open(channel: string, baudRate: number): Promise<{ success: boolean; error?: string; note?: string }>;
  close(): Promise<{ success: boolean; error?: string }>;
  send(id: number, data: number[], isExtended: boolean): Promise<{ success: boolean; error?: string }>;
  onFrames(cb: (frames: CandrvFrame[]) => void): () => void;
  onStatus(cb: (status: { connected: boolean; channel?: string; error?: string }) => void): () => void;
  onError(cb: (message: string) => void): () => void;
}

interface CandrvFrame {
  type: 'can';
  id: number;
  data: number[];
  isExtended: boolean;
  timestamp: number;
  direction: 'rx' | 'tx';
}

interface WinCtrl {
  minimize(): void;
  close(): void;
}

declare global {
  interface Window { candrv: CandrvApi; winCtrl: WinCtrl; }
}

const api = window.candrv;
const $ = (id: string): HTMLElement => document.getElementById(id)!;

// ── state ──
let connected = false;
let rxCount = 0;
let txCount = 0;
let errCount = 0;
let seqNo = 0;
let cycleTimer: ReturnType<typeof setInterval> | null = null;

interface MsgEntry {
  no: number; time: string; ts: number; dir: 'rx' | 'tx';
  id: number; idHex: string; dlc: number; dataHex: string;
  data: number[]; isExt: boolean;
}

const MSG_MAX = 5000;
let messages: MsgEntry[] = [];
let filterIdVal = '';
let filterDir: 'all' | 'rx' | 'tx' = 'all';
let tableDirty = false;

interface RateEntry { ts: number; bits: number; }
let rateWindow: RateEntry[] = [];
const RATE_WINDOW_MS = 2000;
let currentBaud = 500000;

// CAN frame bit count (including worst-case bit stuffing ~20%)
// Standard: SOF(1)+ID(11)+RTR(1)+IDE(1)+r0(1)+DLC(4)+DATA(8*dlc)+CRC(15)+DEL(1)+ACK(2)+EOF(7)+IFS(3) = 47+8*dlc
// Extended: +18 bits (29-bit ID, SRR, IDE, r1)
function frameBits(dlc: number, ext: boolean): number {
  const raw = (ext ? 67 : 47) + 8 * Math.min(dlc, 8);
  return Math.ceil(raw * 1.2); // ~20% bit stuffing overhead
}

// ── quick send ──
interface QuickItem { id: number; data: number[]; isExt: boolean; label: string; }
let quickItems: QuickItem[] = [];

// ── helpers ──
function hexId(id: number, ext: boolean): string {
  return '0x' + id.toString(16).toUpperCase().padStart(ext ? 8 : 3, '0');
}
function hexData(data: number[]): string {
  return data.map(b => b.toString(16).toUpperCase().padStart(2, '0')).join(' ');
}
function timeStr(ts: number): string {
  const d = new Date(ts);
  return d.toLocaleTimeString() + '.' + String(d.getMilliseconds()).padStart(3, '0');
}
function parseHexId(s: string): number {
  s = s.trim().toLowerCase();
  if (s.startsWith('0x')) s = s.slice(2);
  return parseInt(s, 16);
}
function parseHexData(s: string): number[] {
  s = s.trim();
  if (!s) return [];
  return s.split(/[\s,]+/).map(h => parseInt(h, 16)).filter(n => !isNaN(n));
}

// ── banner ──
let bannerTimeout: ReturnType<typeof setTimeout> | null = null;
function showBanner(msg: string, kind: 'ok' | 'warn' | 'info'): void {
  const el = $('banner');
  el.textContent = msg;
  el.className = 'banner ' + kind;
  if (bannerTimeout) clearTimeout(bannerTimeout);
  bannerTimeout = setTimeout(() => { el.className = 'banner'; }, 4000);
}

// ── connection log ──
function connLog(msg: string, kind: 'ok' | 'warn' | 'info' = 'info'): void {
  const el = $('connLog');
  const t = new Date().toLocaleTimeString();
  const line = document.createElement('div');
  line.className = 'log-' + kind;
  line.textContent = '[' + t + '] ' + msg;
  el.appendChild(line);
  el.scrollTop = el.scrollHeight;
}

// ── connection ──
async function loadChannels(): Promise<void> {
  try {
    const channels = await api.list();
    const sel = $('canChannel') as HTMLSelectElement;
    sel.innerHTML = '<option value="">Select...</option>';
    channels.forEach(c => {
      const o = document.createElement('option');
      o.value = c.name;
      o.textContent = c.description || c.name;
      sel.appendChild(o);
    });
  } catch (err) {
    showBanner('Failed to list CAN channels: ' + (err as Error).message, 'warn');
  }
}

function setConnected(state: boolean, channel?: string): void {
  connected = state;
  const btn = $('connBtn');
  const status = $('connStatus');
  btn.textContent = state ? 'Disconnect' : 'Connect';
  btn.className = 'conn-btn ' + (state ? 'disconnect' : 'connect');
  status.className = 'conn-status ' + (state ? 'connected' : 'disconnected');
  status.innerHTML = state
    ? `<span class="status-dot"></span><span>Connected: ${channel}</span>`
    : '<span class="status-dot"></span><span>Disconnected</span>';
  ($('sendBtn') as HTMLButtonElement).disabled = !state;
  ($('addQuickBtn') as HTMLButtonElement).disabled = !state;
  ($('cycleCheck') as HTMLInputElement).disabled = !state;
  ($('cyclePeriod') as HTMLInputElement).disabled = !state;
  if (!state) stopCycle();
}

$('connBtn').addEventListener('click', async () => {
  ($('connBtn') as HTMLButtonElement).disabled = true;
  if (!connected) {
    const channel = ($('canChannel') as HTMLSelectElement).value;
    const baud = parseInt(($('canBaud') as HTMLSelectElement).value, 10);
    if (!channel) {
      connLog('Please select a CAN channel', 'warn');
      ($('connBtn') as HTMLButtonElement).disabled = false;
      return;
    }
    try {
      const res = await api.open(channel, baud);
      if (res.success) {
        currentBaud = baud;
        setConnected(true, channel);
        const note = res.note ? '  ' + res.note : '';
        connLog('Connected to ' + channel + ' @ ' + (baud / 1000) + ' kbps' + note, 'ok');
      } else {
        connLog('Connection failed: ' + (res.error ?? 'unknown'), 'warn');
      }
    } catch (err) {
      connLog('Connection failed: ' + (err as Error).message, 'warn');
    }
  } else {
    try {
      await api.close();
      setConnected(false);
      connLog('Disconnected', 'info');
    } catch (err) {
      connLog('Disconnect failed: ' + (err as Error).message, 'warn');
    }
  }
  ($('connBtn') as HTMLButtonElement).disabled = false;
});

$('refreshBtn').addEventListener('click', () => loadChannels());

// ── send ──
async function doSend(): Promise<void> {
  const idStr = ($('sendId') as HTMLInputElement).value;
  const dataStr = ($('sendData') as HTMLInputElement).value;
  const ext = ($('sendExt') as HTMLInputElement).checked;
  const id = parseHexId(idStr);
  if (isNaN(id) || id < 0) { showBanner('Invalid CAN ID', 'warn'); return; }
  if (!ext && id > 0x7FF) { showBanner('Standard ID max 0x7FF. Enable Extended for larger IDs.', 'warn'); return; }
  if (ext && id > 0x1FFFFFFF) { showBanner('Extended ID max 0x1FFFFFFF', 'warn'); return; }
  const data = parseHexData(dataStr);
  if (data.length > 8) { showBanner('Max 8 data bytes for classic CAN', 'warn'); return; }
  if (data.some(b => b < 0 || b > 255)) { showBanner('Data bytes must be 0x00-0xFF', 'warn'); return; }
  try {
    const res = await api.send(id, data, ext);
    if (!res.success) showBanner('Send failed: ' + (res.error ?? 'unknown'), 'warn');
  } catch (err) {
    showBanner('Send error: ' + (err as Error).message, 'warn');
  }
}

$('sendBtn').addEventListener('click', doSend);

// ── cycle send ──
function stopCycle(): void {
  if (cycleTimer) { clearInterval(cycleTimer); cycleTimer = null; }
  ($('cycleCheck') as HTMLInputElement).checked = false;
}

$('cycleCheck').addEventListener('change', () => {
  if (($('cycleCheck') as HTMLInputElement).checked) {
    const ms = parseInt(($('cyclePeriod') as HTMLInputElement).value, 10);
    if (isNaN(ms) || ms < 10) { showBanner('Cycle period must be >= 10 ms', 'warn'); stopCycle(); return; }
    cycleTimer = setInterval(doSend, ms);
  } else {
    stopCycle();
  }
});

// ── quick send ──
function renderQuickList(): void {
  const wrap = $('quickList');
  const empty = $('quickEmpty');
  wrap.querySelectorAll('.quick-item').forEach(el => el.remove());
  if (!quickItems.length) { empty.style.display = 'block'; return; }
  empty.style.display = 'none';
  quickItems.forEach((qi, idx) => {
    const div = document.createElement('div');
    div.className = 'quick-item';
    div.innerHTML =
      `<span class="qi-label">${qi.label}</span>` +
      `<button class="btn" data-qi="${idx}">Send</button>` +
      `<button class="btn" data-qr="${idx}" style="color:var(--danger);padding:3px 8px">&times;</button>`;
    wrap.appendChild(div);
  });
  wrap.querySelectorAll('button[data-qi]').forEach(btn => {
    btn.addEventListener('click', () => {
      const qi = quickItems[parseInt((btn as HTMLElement).dataset.qi!, 10)];
      if (!qi || !connected) return;
      api.send(qi.id, qi.data, qi.isExt).then(res => {
        if (!res.success) showBanner('Quick send failed: ' + (res.error ?? ''), 'warn');
      });
    });
  });
  wrap.querySelectorAll('button[data-qr]').forEach(btn => {
    btn.addEventListener('click', () => {
      quickItems.splice(parseInt((btn as HTMLElement).dataset.qr!, 10), 1);
      renderQuickList();
    });
  });
}

$('addQuickBtn').addEventListener('click', () => {
  const id = parseHexId(($('sendId') as HTMLInputElement).value);
  const data = parseHexData(($('sendData') as HTMLInputElement).value);
  const ext = ($('sendExt') as HTMLInputElement).checked;
  if (isNaN(id) || id < 0) { showBanner('Invalid CAN ID', 'warn'); return; }
  if (data.length > 8) { showBanner('Max 8 data bytes', 'warn'); return; }
  quickItems.push({ id, data, isExt: ext, label: hexId(id, ext) + ': ' + (data.length ? hexData(data) : '(empty)') });
  renderQuickList();
  showBanner('Added to quick send list', 'ok');
});

// ── receive ──
function addFrames(frames: CandrvFrame[]): void {
  for (const f of frames) {
    seqNo++;
    if (f.direction === 'rx') rxCount++; else txCount++;
    rateWindow.push({ ts: f.timestamp, bits: frameBits(f.data.length, f.isExtended) });
    messages.push({
      no: seqNo, time: timeStr(f.timestamp), ts: f.timestamp,
      dir: f.direction, id: f.id, idHex: hexId(f.id, f.isExtended),
      dlc: f.data.length, dataHex: hexData(f.data), data: f.data, isExt: f.isExtended,
    });
  }
  if (messages.length > MSG_MAX) messages.splice(0, messages.length - MSG_MAX);
  tableDirty = true;
}

// ── table ──
function matchesFilter(m: MsgEntry): boolean {
  if (filterDir !== 'all' && m.dir !== filterDir) return false;
  if (filterIdVal) {
    const fid = parseHexId(filterIdVal);
    if (!isNaN(fid) && m.id !== fid) return false;
  }
  return true;
}

function renderTable(): void {
  const body = $('msgBody');
  const visible = messages.filter(matchesFilter);
  const showing = visible.slice(-1000);
  if (!showing.length) {
    body.innerHTML = '<tr><td colspan="6" class="msg-empty">No messages match filters.</td></tr>';
  } else {
    body.innerHTML = showing.map(m =>
      `<tr><td class="col-no">${m.no}</td><td class="col-time">${m.time}</td>` +
      `<td class="col-dir"><span class="dir-${m.dir}">${m.dir.toUpperCase()}</span></td>` +
      `<td class="col-id">${m.idHex}${m.isExt ? ' E' : ''}</td>` +
      `<td class="col-dlc">${m.dlc}</td><td class="col-data">${m.dataHex}</td></tr>`
    ).join('');
  }
  $('msgCount').textContent = visible.length + ' messages' + (visible.length < messages.length ? ' (filtered)' : '');
  if (($('autoScroll') as HTMLInputElement).checked) {
    const scroll = $('msgScroll');
    scroll.scrollTop = scroll.scrollHeight;
  }
}

function updateStats(): void {
  $('statRx').textContent = String(rxCount);
  $('statTx').textContent = String(txCount);
  $('statTotal').textContent = String(rxCount + txCount);
  const now = Date.now();
  while (rateWindow.length && rateWindow[0].ts < now - RATE_WINDOW_MS) rateWindow.shift();
  const rate = rateWindow.length / (RATE_WINDOW_MS / 1000);
  $('statRate').textContent = rate.toFixed(1) + ' msg/s';
  $('statErr').textContent = String(errCount);
  // Bus load = total bits in window / max possible bits in window
  const totalBits = rateWindow.reduce((s, e) => s + e.bits, 0);
  const maxBits = currentBaud * (RATE_WINDOW_MS / 1000);
  const load = maxBits > 0 ? (totalBits / maxBits) * 100 : 0;
  $('statLoad').textContent = load < 0.1 && rateWindow.length === 0 ? '--' : load.toFixed(1) + ' %';
}

// ── filter ──
$('filterId').addEventListener('input', (e) => {
  filterIdVal = (e.target as HTMLInputElement).value.trim();
  tableDirty = true;
});

document.querySelectorAll('.dir-filter .chip').forEach(chip => {
  chip.addEventListener('click', () => {
    document.querySelectorAll('.dir-filter .chip').forEach(c => c.classList.remove('active'));
    chip.classList.add('active');
    filterDir = (chip as HTMLElement).dataset.dir as 'all' | 'rx' | 'tx';
    tableDirty = true;
  });
});

$('clearBtn').addEventListener('click', () => {
  messages = []; seqNo = 0; rxCount = 0; txCount = 0; errCount = 0; rateWindow = [];
  tableDirty = true; updateStats();
});

// ── export ──
$('exportBtn').addEventListener('click', () => {
  const visible = messages.filter(matchesFilter);
  if (!visible.length) { showBanner('No messages to export', 'warn'); return; }
  const lines = visible.map(m =>
    [m.no, m.time, m.dir.toUpperCase(), m.idHex, m.dlc, m.dataHex, m.isExt ? 'Y' : 'N'].join(',')
  );
  const csv = 'No,Timestamp,Direction,ID,DLC,Data,Extended\n' + lines.join('\n');
  const blob = new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'can_log_' + new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19) + '.csv';
  a.click();
  URL.revokeObjectURL(url);
  showBanner('Exported ' + visible.length + ' messages', 'ok');
});

// ── events ──
api.onFrames(addFrames);
api.onStatus((status) => {
  if (!status.connected && connected) {
    setConnected(false);
    connLog('CAN disconnected' + (status.error ? ': ' + status.error : ''), 'warn');
  }
});
api.onError((msg) => { errCount++; connLog('Error: ' + msg, 'warn'); });

// ── flush loop (~30fps) ──
let lastFlushTs = 0;
function flushLoop(ts: number): void {
  requestAnimationFrame(flushLoop);
  if (ts - lastFlushTs < 33) return;
  lastFlushTs = ts;
  if (tableDirty) { tableDirty = false; renderTable(); }
  updateStats();
}
requestAnimationFrame(flushLoop);

// ── window controls ──
$('winClose').addEventListener('click', () => window.winCtrl.close());
$('winMin').addEventListener('click', () => window.winCtrl.minimize());

// ── bootstrap ──
void loadChannels();
renderQuickList();

export {};
