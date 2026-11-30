/**
 * Generates the PNG app icons from the same geometry as icons/icon.svg.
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

const BG = [8, 10, 13];
const ACCENT = [120, 172, 255];
const MUTED = [43, 51, 61];
const SS = 4;

// Unit-space geometry (0..1 of the 512 viewBox).
// Order matters: later entries paint on top.
const rects = [
  { x: 120, y: 132, w: 60, h: 268, r: 22, color: MUTED },
  { x: 120, y: 284, w: 60, h: 116, r: 22, color: ACCENT },
  { x: 226, y: 212, w: 60, h: 188, r: 22, color: ACCENT },
  { x: 332, y: 132, w: 60, h: 268, r: 22, color: ACCENT },
];
const bgRadius = 112;

const inRoundedRect = (px, py, x, y, w, h, r) => {
  if (px < x || py < y || px > x + w || py > y + h) return false;
  const cx = Math.min(Math.max(px, x + r), x + w - r);
  const cy = Math.min(Math.max(py, y + r), y + h - r);
  const dx = px - cx;
  const dy = py - cy;
  return dx * dx + dy * dy <= r * r;
};

function render(size, { maskable = false } = {}) {
  const scale = 512 / size;
  const inset = maskable ? 0.72 : 1; // maskable art stays inside the safe zone
  const offset = (1 - inset) / 2;
  const buffer = Buffer.alloc(size * size * 4);

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let sy = 0; sy < SS; sy += 1) {
        for (let sx = 0; sx < SS; sx += 1) {
          const px = (x + (sx + 0.5) / SS) * scale;
          const py = (y + (sy + 0.5) / SS) * scale;
          let color = BG;
          let alpha = 1;
          if (!maskable && !inRoundedRect(px, py, 0, 0, 512, 512, bgRadius)) {
            color = [0, 0, 0];
            alpha = 0;
          } else {
            const ux = (px / 512 - offset) / inset * 512;
            const uy = (py / 512 - offset) / inset * 512;
            for (const rect of rects) {
              const rr = rect.r * inset * 0.85;
              if (
                inRoundedRect(
                  ux,
                  uy,
                  rect.x * inset,
                  rect.y * inset,
                  rect.w * inset,
                  rect.h * inset,
                  Math.max(2, rr),
                )
              ) {
                color = rect.color;
                break;
              }
            }
          }
          r += color[0] * alpha;
          g += color[1] * alpha;
          b += color[2] * alpha;
          a += alpha;
        }
      }
      const samples = SS * SS;
      const idx = (y * size + x) * 4;
      const alpha = a / samples;
      buffer[idx] = alpha === 0 ? 0 : Math.round(r / Math.max(a, 1));
      buffer[idx + 1] = alpha === 0 ? 0 : Math.round(g / Math.max(a, 1));
      buffer[idx + 2] = alpha === 0 ? 0 : Math.round(b / Math.max(a, 1));
      buffer[idx + 3] = Math.round(alpha * 255);
    }
  }
  return encodePng(buffer, size, size);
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

for (const [name, size, options] of targets) {
  writeFileSync(resolve(outDir, name), render(size, options));
  process.stdout.write(`wrote ${name}\n`);
}
