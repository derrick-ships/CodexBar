/**
 * Generates the PNG app icons for the UsageBox 3x3 grid mark.
 * Run: node scripts/generate-icons.mjs
 * Pure Node (zlib only), 4x supersampling for clean edges.
 */
import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const outDir = resolve(here, '..', 'public', 'icons');
mkdirSync(outDir, { recursive: true });

const WHITE = [255, 255, 255];
const FOREST = [37, 84, 41]; // #255429
const LIME = [168, 242, 64]; // #A8F240
const SAGE = [200, 211, 188]; // #C8D3BC
const SS = 4;

// 3x3 grid, matching public/icons/icon.svg exactly.
// Row 1: forest, forest, sage
// Row 2: forest, lime, sage
// Row 3: sage, sage, lime
const cells = [
  [FOREST, FOREST, SAGE],
  [FOREST, LIME, SAGE],
  [SAGE, SAGE, LIME],
];

const origin = 96;
const size = 92;
const gap = 22;
const radius = 24;
const bgRadius = 112;

const inRoundedRect = (px, py, x, y, w, h, r) => {
  if (px < x || py < y || px > x + w || py > y + h) return false;
  const cx = Math.min(Math.max(px, x + r), x + w - r);
  const cy = Math.min(Math.max(py, y + r), y + h - r);
  const dx = px - cx;
  const dy = py - cy;
  return dx * dx + dy * dy <= r * r;
};

function colorAt(px, py, { maskable }) {
  const scale = maskable ? 0.72 : 1;
  const offset = (1 - scale) / 2;
  const ux = (px / 512 - offset) / scale;
  const uy = (py / 512 - offset) / scale;
  for (let row = 0; row < 3; row += 1) {
    for (let col = 0; col < 3; col += 1) {
      const x = (origin + col * (size + gap)) / 512;
      const y = (origin + row * (size + gap)) / 512;
      const w = size / 512;
      const h = size / 512;
      const r = (radius / 512) * scale;
      if (inRoundedRect(ux, uy, x, y, w, h, r)) return cells[row][col];
    }
  }
  return null;
}

function render(pixelSize, { maskable = false } = {}) {
  const scale = 512 / pixelSize;
  const buffer = Buffer.alloc(pixelSize * pixelSize * 4);

  for (let y = 0; y < pixelSize; y += 1) {
    for (let x = 0; x < pixelSize; x += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let sy = 0; sy < SS; sy += 1) {
        for (let sx = 0; sx < SS; sx += 1) {
          const px = (x + (sx + 0.5) / SS) * scale;
          const py = (y + (sy + 0.5) / SS) * scale;
          let color = WHITE;
          let alpha = 1;
          if (!maskable && !inRoundedRect(px, py, 0, 0, 512, 512, bgRadius)) {
            color = [0, 0, 0];
            alpha = 0;
          } else {
            color = colorAt(px, py, { maskable }) ?? WHITE;
          }
          r += color[0] * alpha;
          g += color[1] * alpha;
          b += color[2] * alpha;
          a += alpha;
        }
      }
      const samples = SS * SS;
      const idx = (y * pixelSize + x) * 4;
      const alpha = a / samples;
      buffer[idx] = alpha === 0 ? 0 : Math.round(r / Math.max(a, 1));
      buffer[idx + 1] = alpha === 0 ? 0 : Math.round(g / Math.max(a, 1));
      buffer[idx + 2] = alpha === 0 ? 0 : Math.round(b / Math.max(a, 1));
      buffer[idx + 3] = Math.round(alpha * 255);
    }
  }
  return encodePng(buffer, pixelSize, pixelSize);
}

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buffer) {
  let c = 0xffffffff;
  for (const byte of buffer) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([length, body, crc]);
}

function encodePng(rgba, width, height) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (width * 4 + 1);
    raw[rowStart] = 0;
    rgba.copy(raw, rowStart + 1, y * width * 4, (y + 1) * width * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const targets = [
  ['icon-192.png', 192, {}],
  ['icon-512.png', 512, {}],
  ['icon-maskable-512.png', 512, { maskable: true }],
  ['apple-touch-icon.png', 180, {}],
];

for (const [name, pixelSize, options] of targets) {
  writeFileSync(resolve(outDir, name), render(pixelSize, options));
  process.stdout.write(`wrote ${name}\n`);
}
