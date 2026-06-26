import { writeFileSync, mkdirSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import zlib from 'zlib';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const buildDir = join(root, 'build');
mkdirSync(buildDir, { recursive: true });

// ── CRC-32 (PNG needs it) ──

const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
  crcTable[n] = c;
}
function crc32(buf) {
  let crc = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) crc = crcTable[(crc ^ buf[i]) & 0xFF] ^ (crc >>> 8);
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

// ── SDF helpers ──

function roundedRectSDF(px, py, cx, cy, hw, hh, r) {
  const dx = Math.max(Math.abs(px - cx) - hw + r, 0);
  const dy = Math.max(Math.abs(py - cy) - hh + r, 0);
  return Math.sqrt(dx * dx + dy * dy) - r;
}

function capsuleSDF(px, py, ax, ay, bx, by, r) {
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  const nx = ax + t * dx, ny = ay + t * dy;
  return Math.sqrt((px - nx) ** 2 + (py - ny) ** 2) - r;
}

function clamp01(v) { return Math.max(0, Math.min(1, v)); }
function lerp(a, b, t) { return a + (b - a) * t; }

// ── Render icon at given size ──

function render(size) {
  const pixels = Buffer.alloc(size * size * 4);
  const pixelSize = 256 / size;

  function blend(x, y, r, g, b, a) {
    if (x < 0 || x >= size || y < 0 || y >= size) return;
    const i = (y * size + x) * 4;
    const srcA = a / 255;
    const dstR = pixels[i], dstG = pixels[i + 1], dstB = pixels[i + 2], dstA = pixels[i + 3] / 255;
    const outA = srcA + dstA * (1 - srcA);
    if (outA > 0) {
      pixels[i]     = Math.round((r * srcA + dstR * dstA * (1 - srcA)) / outA);
      pixels[i + 1] = Math.round((g * srcA + dstG * dstA * (1 - srcA)) / outA);
      pixels[i + 2] = Math.round((b * srcA + dstB * dstA * (1 - srcA)) / outA);
      pixels[i + 3] = Math.round(outA * 255);
    }
  }

  // Anti-alias width in normalized (256-space) units
  const aa = pixelSize * 0.8;

  // Waveform line radius — ensure at least ~2px in output space
  const lineR = Math.max(5, pixelSize * 2);

  // Waveform segments (in 256-space coordinates)
  const yHi = 92, yLo = 164;
  const segments = [
    [40, yLo, 40, yHi],
    [40, yHi, 84, yHi],
    [84, yHi, 84, yLo],
    [84, yLo, 128, yLo],
    [128, yLo, 128, yHi],
    [128, yHi, 176, yHi],
    [176, yHi, 176, yLo],
    [176, yLo, 216, yLo],
  ];

  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      // Map to 256-space
      const nx = (px + 0.5) * pixelSize;
      const ny = (py + 0.5) * pixelSize;

      // ── Background rounded rect ──
      const bgDist = roundedRectSDF(nx, ny, 128, 128, 108, 108, 30);
      if (bgDist < aa) {
        const alpha = clamp01((aa - bgDist) / aa);
        // Gradient: #0062E0 top-left → #007AFF bottom-right (Apple blue)
        const gt = clamp01((nx + ny) / 512);
        const cr = Math.round(lerp(0, 0, gt));
        const cg = Math.round(lerp(98, 122, gt));
        const cb = Math.round(lerp(224, 255, gt));
        blend(px, py, cr, cg, cb, Math.round(alpha * 255));
      }

      // ── Waveform ──
      let minDist = Infinity;
      for (const [ax, ay, bx, by] of segments) {
        minDist = Math.min(minDist, capsuleSDF(nx, ny, ax, ay, bx, by, lineR));
      }
      if (minDist < aa) {
        const alpha = clamp01((aa - minDist) / aa);
        blend(px, py, 255, 255, 255, Math.round(alpha * 255));
      }
    }
  }

  return pixels;
}

// ── PNG encoder ──

function encodePNG(pixels, w, h) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  function chunk(type, data) {
    const t = Buffer.from(type);
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const body = Buffer.concat([t, data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 6; // 8-bit RGBA

  const stride = 1 + w * 4;
  const raw = Buffer.alloc(h * stride);
  for (let y = 0; y < h; y++) {
    raw[y * stride] = 0; // filter: none
    pixels.copy(raw, y * stride + 1, y * w * 4, (y + 1) * w * 4);
  }

  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

// ── ICO encoder ──

function encodeICO(images) {
  const count = images.length;
  const hdrSize = 6 + count * 16;
  const hdr = Buffer.alloc(6);
  hdr.writeUInt16LE(1, 2); // type = ICO
  hdr.writeUInt16LE(count, 4);

  const entries = [];
  let offset = hdrSize;
  for (const img of images) {
    const e = Buffer.alloc(16);
    e[0] = img.w >= 256 ? 0 : img.w;
    e[1] = img.h >= 256 ? 0 : img.h;
    e.writeUInt16LE(1, 4);  // planes
    e.writeUInt16LE(32, 6); // bpp
    e.writeUInt32LE(img.png.length, 8);
    e.writeUInt32LE(offset, 12);
    entries.push(e);
    offset += img.png.length;
  }

  return Buffer.concat([hdr, ...entries, ...images.map(i => i.png)]);
}

// ── Generate ──

const sizes = [256, 48, 32, 16];
const images = sizes.map(s => {
  const px = render(s);
  const png = encodePNG(px, s, s);
  return { w: s, h: s, png };
});

writeFileSync(join(buildDir, 'icon.ico'), encodeICO(images));
writeFileSync(join(buildDir, 'icon.png'), images[0].png); // 256x256

console.log('Generated build/icon.ico and build/icon.png');
