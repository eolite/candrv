import * as fs from 'fs';
import * as path from 'path';
import { app } from 'electron';
import koffi from 'koffi';

// ── types (self-contained, no shared imports) ──

export interface CanChannelInfo {
  name: string;
  type: 'physical' | 'virtual';
  description: string;
}

export interface CanMessage {
  type: 'can';
  id: number;
  data: number[];
  isExtended: boolean;
  timestamp: number;
}

export interface OpenResult {
  success: boolean;
  error?: string;
  [key: string]: unknown;
}

export interface TransportCallbacks {
  onData: (data: CanMessage) => void;
  onError: (error: string) => void;
  onStatus: (status: { connected: boolean; error?: string }) => void;
}

// ── XL API constants ──

const XL_BUS_TYPE_CAN = 1;
const XL_CAN_EXT_MSG_ID = 0x80000000;
const XL_SUCCESS = 0;
const XL_INTERFACE_VERSION_V3 = 3;
const XL_ACTIVATE_RESET_CLOCK = 0;
const XL_RECEIVE_MSG = 1;
const XLEVENT_SIZE = 48;
const XLEVENT_TAG = 0;
const XLEVENT_MSG_ID = 16;
const XLEVENT_MSG_DLC = 22;
const XLEVENT_MSG_DATA = 32;
const XL_TRANSMIT_MSG = 0x000A;

interface XlHandle {
  portHandle: number;
  xl: any;
  channelMask: number;
  channelName: string;
  funcs: Record<string, any>;
}

export class CanTransport {
  private channel: XlHandle | null = null;
  private connected = false;
  private cb: Partial<TransportCallbacks> = {};
  private receiveInterval: NodeJS.Timeout | null = null;

  setCallbacks(cb: Partial<TransportCallbacks>): void {
    this.cb = cb;
  }

  isConnected(): boolean {
    return this.connected;
  }

  async list(): Promise<CanChannelInfo[]> {
    const channels: CanChannelInfo[] = [];
    if (process.platform === 'win32') {
      const xlPath = this.findXlLibrary();
      if (xlPath) {
        channels.push({ name: 'VN1610_CH1', type: 'physical', description: 'VN1610 CH1' });
        channels.push({ name: 'VN1610_CH2', type: 'physical', description: 'VN1610 CH2' });
      } else {
        channels.push({ name: 'VN1610_Channel1', type: 'physical', description: 'VN1610 CH1 (offline)' });
        channels.push({ name: 'VN1610_Channel2', type: 'physical', description: 'VN1610 CH2 (offline)' });
      }
    } else if (process.platform === 'linux') {
      const dir = '/sys/class/net';
      if (fs.existsSync(dir)) {
        for (const file of fs.readdirSync(dir)) {
          if (file.startsWith('can') || file.startsWith('vcan')) {
            channels.push({ name: file, type: file.startsWith('vcan') ? 'virtual' : 'physical', description: `${file} CAN interface` });
          }
        }
      }
    }
    return channels;
  }

  async open(channelName: string, baudRate = 500000): Promise<OpenResult> {
    if (this.connected) await this.close();
    if (channelName.startsWith('VN')) {
      return this.openXlApi(channelName, baudRate);
    }
    return this.openSimulation(channelName, baudRate);
  }

  private findXlLibrary(): string | null {
    const bundled = app?.isPackaged
      ? path.join(process.resourcesPath, 'drivers', 'vxlapi64.dll')
      : path.join(__dirname, '..', '..', 'src', 'drivers', 'vxlapi64.dll');
    const paths = [
      bundled,
      'C:\\Windows\\System32\\vxlapi64.dll',
      'C:\\Program Files\\Vector CANoe 12.0\\Exec64\\vxlapi64.dll',
      'C:\\Program Files (x86)\\Vector License Client\\vxlapi64.dll',
      'C:\\Program Files (x86)\\Vector License Client\\vxlapi.dll',
    ];
    for (const p of paths) {
      if (fs.existsSync(p)) return p;
    }
    return null;
  }

  private loadXlLibrary(xlPath: string): { xl: any; funcs: Record<string, any> } | null {
    try {
      const xl = koffi.load(xlPath);
      const funcs: Record<string, any> = {
        xlOpenDriver: xl.func('int xlOpenDriver()'),
        xlCloseDriver: xl.func('int xlCloseDriver()'),
        xlOpenPort: xl.func('int xlOpenPort(int* pPortHandle, const char* userName, uint64_t accessMask, uint64_t* pPermissionMask, unsigned int rxQueueSize, unsigned int xlInterfaceVersion, unsigned int busType)'),
        xlClosePort: xl.func('int xlClosePort(int portHandle)'),
        xlActivateChannel: xl.func('int xlActivateChannel(int portHandle, uint64_t accessMask, unsigned int busType, unsigned int flags)'),
        xlReceive: xl.func('int xlReceive(int portHandle, unsigned int* pEventCount, void* pEvent)'),
        xlCanTransmit: xl.func('int xlCanTransmit(int portHandle, uint64_t accessMask, unsigned int* pMsgCount, void* pSource)'),
      };
      try { funcs.xlCanSetChannelBitrate = xl.func('int xlCanSetChannelBitrate(int portHandle, uint64_t accessMask, unsigned long bitrate)'); } catch {}
      return { xl, funcs };
    } catch (err) {
      console.error('Failed to load XL library:', err);
      return null;
    }
  }

  private async openXlApi(channelName: string, baudRate: number): Promise<OpenResult> {
    const xlPath = this.findXlLibrary();
    if (!xlPath) return this.openSimulation(channelName, baudRate);
    const lib = this.loadXlLibrary(xlPath);
    if (!lib) return this.openSimulation(channelName, baudRate);
    const { xl, funcs } = lib;

    try {
      const openDriverResult = funcs.xlOpenDriver();
      if (openDriverResult !== XL_SUCCESS) throw new Error(`xlOpenDriver failed: ${openDriverResult}`);

      const match = channelName.match(/CH(\d+)/);
      const channelIndex = match ? parseInt(match[1], 10) - 1 : 0;
      const channelMask = 1 << channelIndex;

      const portHandle = koffi.alloc('int', 4);
      const permissionMask = koffi.alloc('uint64_t', 8);

      const openPortResult = funcs.xlOpenPort(portHandle, 'candrv', channelMask, permissionMask, 4096, XL_INTERFACE_VERSION_V3, XL_BUS_TYPE_CAN);
      if (openPortResult !== XL_SUCCESS) {
        funcs.xlCloseDriver();
        throw new Error(`xlOpenPort failed: ${openPortResult}`);
      }

      const portHandleVal = koffi.decode(portHandle, 'int');

      try {
        if (funcs.xlCanSetChannelBitrate) {
          funcs.xlCanSetChannelBitrate(portHandleVal, channelMask, baudRate);
        }
      } catch {}

      const activateResult = funcs.xlActivateChannel(portHandleVal, channelMask, XL_BUS_TYPE_CAN, XL_ACTIVATE_RESET_CLOCK);
      if (activateResult !== XL_SUCCESS) {
        funcs.xlClosePort(portHandleVal);
        funcs.xlCloseDriver();
        throw new Error(`xlActivateChannel failed: ${activateResult}`);
      }

      this.channel = { portHandle: portHandleVal, xl, channelMask, channelName, funcs };
      this.connected = true;
      this.cb.onStatus?.({ connected: true });
      this.startReceiveLoop(portHandleVal, funcs);
      return { success: true, channel: channelName, baudRate };
    } catch (err) {
      console.error('Failed to open VN1610:', err);
      return this.openSimulation(channelName, baudRate);
    }
  }

  private startReceiveLoop(portHandle: number, funcs: Record<string, any>): void {
    const eventCountBuf = Buffer.alloc(4);
    const eventBuffer = Buffer.alloc(XLEVENT_SIZE);

    const receive = (): void => {
      if (!this.connected) return;
      try {
        eventCountBuf.writeUInt32LE(1, 0);
        eventBuffer.fill(0);
        const result = funcs.xlReceive(portHandle, eventCountBuf, eventBuffer);
        if (result === XL_SUCCESS) {
          const count = eventCountBuf.readUInt32LE(0);
          if (count > 0) {
            const tag = eventBuffer.readUInt8(XLEVENT_TAG);
            if (tag === XL_RECEIVE_MSG) {
              const rawId = eventBuffer.readUInt32LE(XLEVENT_MSG_ID);
              const dlc = eventBuffer.readUInt16LE(XLEVENT_MSG_DLC);
              const isExtended = (rawId & XL_CAN_EXT_MSG_ID) !== 0;
              const id = isExtended ? (rawId & 0x1FFFFFFF) : (rawId & 0x7FF);
              const data = Array.from(eventBuffer.slice(XLEVENT_MSG_DATA, XLEVENT_MSG_DATA + Math.min(dlc, 8)));
              this.cb.onData?.({ type: 'can', id, data, isExtended, timestamp: Date.now() });
            }
          }
        }
      } catch {}
      this.receiveInterval = setTimeout(receive, 1);
    };
    receive();
  }

  private async openSimulation(channelName: string, baudRate: number): Promise<OpenResult> {
    this.channel = null;
    this.connected = true;
    this.cb.onStatus?.({ connected: true });
    return { success: true, channel: channelName, baudRate, note: 'Simulation mode — vxlapi64.dll not found' };
  }

  async close(): Promise<{ success: boolean; error?: string }> {
    if (!this.channel && !this.connected) return { success: true };
    if (this.receiveInterval) { clearTimeout(this.receiveInterval); this.receiveInterval = null; }
    try {
      if (this.channel?.funcs) {
        if (this.channel.portHandle >= 0) {
          this.channel.funcs.xlClosePort(this.channel.portHandle);
          this.channel.funcs.xlCloseDriver();
        }
        this.channel = null;
      }
      this.connected = false;
      this.cb.onStatus?.({ connected: false });
      return { success: true };
    } catch (err) {
      const message = (err as Error)?.message;
      this.cb.onError?.(message);
      return { success: false, error: message };
    }
  }

  async send(id: number, data: number[], isExtended: boolean): Promise<{ success: boolean; error?: string }> {
    if (!this.connected) return { success: false, error: 'Not connected' };

    if (this.channel?.funcs && this.channel.portHandle >= 0) {
      try {
        // xlCanTransmit uses XLevent (48 bytes), not XLcanTxEvent (88 bytes)
        // Layout: tag(1)|chanIdx(1)|transId(2)|port(2)|flags(1)|rsv(1)|ts(8)|
        //         msg{id(4)|flags(2)|dlc(2)|res1(8)|data(8)|res2(8)}
        const txBuffer = Buffer.alloc(XLEVENT_SIZE);
        txBuffer.writeUInt8(XL_TRANSMIT_MSG, XLEVENT_TAG);
        txBuffer.writeUInt32LE(isExtended ? (id | XL_CAN_EXT_MSG_ID) : id, XLEVENT_MSG_ID);
        txBuffer.writeUInt16LE(Math.min(data.length, 8), XLEVENT_MSG_DLC);
        Buffer.from(data.slice(0, 8)).copy(txBuffer, XLEVENT_MSG_DATA);

        const msgCount = koffi.alloc('uint32_t', 4);
        koffi.encode(msgCount, 0, 'uint32_t', 1);

        const result = this.channel.funcs.xlCanTransmit(this.channel.portHandle, this.channel.channelMask, msgCount, txBuffer);
        if (result !== XL_SUCCESS) return { success: false, error: `xlCanTransmit error: ${result}` };
      } catch (err) {
        return { success: false, error: (err as Error)?.message };
      }
    }
    return { success: true };
  }
}
