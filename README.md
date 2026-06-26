# CAN Driver

A lightweight desktop CAN bus analyzer for raw CAN message send/receive operations. Built with Electron and designed for the **Vector VN1610** interface, with fallback support for **Linux SocketCAN** and a built-in **simulation mode**.

![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20Linux-blue)
![Electron](https://img.shields.io/badge/electron-33-47848F?logo=electron&logoColor=white)
![License](https://img.shields.io/badge/license-MIT-green)

## Features

- **Real-time monitoring** — receive and display CAN frames with timestamps, direction, ID, DLC, and data
- **Send frames** — transmit raw CAN messages with standard (11-bit) or extended (29-bit) IDs
- **Cyclic transmission** — repeat messages at configurable intervals (min 10 ms)
- **Quick send templates** — save and recall frequently used messages
- **Filtering** — filter the message log by CAN ID or direction (RX / TX)
- **Statistics** — live message rate, RX/TX counters, error count, and bus load percentage
- **CSV export** — export captured messages to CSV (Excel-compatible BOM encoding)
- **Hardware abstraction** — Vector VN1610 (Windows), SocketCAN (Linux), or simulation mode when no hardware is available

## Screenshots

![CAN Bus Analyzer](utilities/image.png)

## Prerequisites

- [Node.js](https://nodejs.org/) >= 18
- [npm](https://www.npmjs.com/) >= 9
- (Optional) Vector XL Driver Library with `vxlapi64.dll` installed for VN1610 hardware support

## Installation

```bash
git clone https://github.com/eolite/candrv.git
cd candrv
npm install
```

## Usage

### Development

```bash
# Build and launch the app
npm start
```

### Build Only

```bash
# Compile TypeScript and copy assets
npm run build
```

### Package for Distribution

```bash
# Create a Windows NSIS installer (output in release/)
npm run dist
```

The installer will be generated at `release/CANDriver_Setup_<version>.exe`.

## Project Structure

```
candrv/
├── src/
│   ├── main/
│   │   ├── main.ts             # Electron main process & IPC handlers
│   │   ├── preload.ts          # Context bridge (secure API exposure)
│   │   └── can-transport.ts    # CAN hardware abstraction layer
│   └── renderer/
│       ├── index.html          # UI layout and styles
│       └── app.ts              # UI logic & real-time rendering
├── scripts/
│   └── copy-assets.mjs         # Build helper
├── package.json
├── tsconfig.main.json          # TS config — main process
└── tsconfig.renderer.json      # TS config — renderer process
```

## Architecture

```
┌─────────────────────────────────────────────────────┐
│  Renderer Process (Chromium)                        │
│  ┌───────────────┐  ┌────────────┐  ┌───────────┐  │
│  │ Message Log   │  │ Send Panel │  │ Statistics │  │
│  └───────┬───────┘  └─────┬──────┘  └─────┬─────┘  │
│          │                │               │         │
│          └────────────────┼───────────────┘         │
│                           │ IPC (contextBridge)     │
├───────────────────────────┼─────────────────────────┤
│  Main Process (Node.js)   │                         │
│  ┌────────────────────────▼──────────────────────┐  │
│  │            CAN Transport Layer                │  │
│  │  ┌──────────┐  ┌───────────┐  ┌───────────┐  │  │
│  │  │ Vector   │  │ SocketCAN │  │ Simulator │  │  │
│  │  │ VN1610   │  │ (Linux)   │  │           │  │  │
│  │  └──────────┘  └───────────┘  └───────────┘  │  │
│  └───────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────┘
```

The renderer runs in a **sandboxed** environment with `contextIsolation` enabled. All hardware access goes through the preload bridge and main process — no Node.js APIs are exposed to the renderer.

Incoming CAN frames are batched in 20 ms windows (max 128 frames per batch) to minimize IPC overhead, and the UI renders at ~30 fps using `requestAnimationFrame`.

## Supported Hardware

| Interface | Platform | Driver |
|-----------|----------|--------|
| Vector VN1610 | Windows | `vxlapi64.dll` (Vector XL Driver Library) |
| SocketCAN | Linux | Kernel built-in |
| Simulation | Any | No hardware required |

The app automatically falls back to simulation mode when no supported hardware is detected.

## npm Scripts

| Script | Description |
|--------|-------------|
| `npm start` | Build and launch the app |
| `npm run build` | Compile all TypeScript and copy assets |
| `npm run build:main` | Compile main process only |
| `npm run build:renderer` | Compile renderer process only |
| `npm run build:assets` | Copy static assets to `dist/` |
| `npm run dist` | Build and package as Windows installer |

## Configuration

### Baud Rate

Selectable from the UI at connection time. Common rates: 125 kbps, 250 kbps, 500 kbps, 1 Mbps.

### Message Buffer

The message log retains the most recent **5,000 frames** in a FIFO ring buffer.

## Contributing

1. Fork the repository
2. Create your feature branch (`git checkout -b feature/my-feature`)
3. Commit your changes (`git commit -m 'Add my feature'`)
4. Push to the branch (`git push origin feature/my-feature`)
5. Open a Pull Request

## License

This project is licensed under the [MIT License](LICENSE).
