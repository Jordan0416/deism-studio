// Generates the original Deism Studio icon (build/icon.png + build/icon.ico)
// with a tiny anti-aliased rasterizer - no external assets or tools.
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'build');
mkdirSync(out, { recursive: true });

const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
// Flat, typographic mark: a solid "D" with a counter, plus an accent dot ("D."),
// on a plain dark tile. No gradients or glow. Geometry is shared with the
// in-app SVG (src/renderer/index.html) and the intro animation (fx.ts).
const TILE = hex('#121519');
const RIM = hex('#262b33');
const INK = hex('#f3f4f6');
const DOT = hex('#3ec6e0');

// 32x32 design grid.
export const GEO = { stemX0: 7, stemX1: 11.5, y0: 8, y1: 24, cx: 15, r: 8, inR: 3.6, inY0: 11.9, inY1: 20.1, dotX: 25.6, dotY: 22.3, dotR: 1.75 };
const inRect = (x, y, x0, y0, x1, y1) => x >= x0 && x <= x1 && y >= y0 && y <= y1;
const inRightDisc = (x, y, cx, cy, r) => x >= cx && (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
function inD(x, y) {
  const g = GEO;
  const outer = inRect(x, y, g.stemX0, g.y0, g.cx, g.y1) || inRightDisc(x, y, g.cx, 16, g.r);
  const counter = inRect(x, y, g.stemX1, g.inY0, g.cx, g.inY1) || inRightDisc(x, y, g.cx, 16, g.inR + (g.inY1 - g.inY0) / 2 - g.inR);
  return outer && !counter;
}
const inDot = (x, y) => (x - GEO.dotX) ** 2 + (y - GEO.dotY) ** 2 <= GEO.dotR ** 2;

function sdRoundRect(px, py, x0, y0, x1, y1, r) {
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  const bx = (x1 - x0) / 2, by = (y1 - y0) / 2;
  const qx = Math.abs(px - cx) - bx + r, qy = Math.abs(py - cy) - by + r;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

function render(S) {
  const s = S / 32;
  const px = new Float64Array(S * S * 4);
  const over = (i, rgb, a) => {
    const da = px[i + 3];
    const oa = a + da * (1 - a);
    for (let k = 0; k < 3; k++) px[i + k] = oa ? (rgb[k] * a + px[i + k] * da * (1 - a)) / oa : 0;
    px[i + 3] = oa;
  };
  const N = S <= 48 ? 5 : 3; // supersampling for crisp small sizes
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const i = (y * S + x) * 4;
      let tile = 0, rim = 0, mark = 0, dot = 0;
      for (let sy = 0; sy < N; sy++) {
        for (let sx = 0; sx < N; sx++) {
          const gx = (x + (sx + 0.5) / N) / s, gy = (y + (sy + 0.5) / N) / s;
          const o = sdRoundRect(gx, gy, 0.5, 0.5, 31.5, 31.5, 7);
          if (o <= 0) {
            tile++;
            if (o > -0.9) rim++;
            if (inD(gx, gy)) mark++;
            else if (inDot(gx, gy)) dot++;
          }
        }
      }
      const n = N * N;
      if (tile) over(i, TILE, tile / n);
      if (rim) over(i, RIM, rim / n);
      if (mark) over(i, INK, mark / n);
      if (dot) over(i, DOT, dot / n);
    }
  }
  const bytes = Buffer.alloc(S * S * 4);
  for (let i = 0; i < px.length; i += 4) {
    bytes[i] = Math.round(px[i]);
    bytes[i + 1] = Math.round(px[i + 1]);
    bytes[i + 2] = Math.round(px[i + 2]);
    bytes[i + 3] = Math.round(px[i + 3] * 255);
  }
  return bytes;
}
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(S) {
  const rgba = render(S);
  const raw = Buffer.alloc((S * 4 + 1) * S);
  for (let y = 0; y < S; y++) rgba.copy(raw, y * (S * 4 + 1) + 1, y * S * 4, (y + 1) * S * 4);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(S, 0);
  ihdr.writeUInt32BE(S, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const sizes = [16, 24, 32, 48, 64, 128, 256];
const pngs = sizes.map(png);
writeFileSync(join(out, 'icon.png'), pngs[sizes.indexOf(256)]);

const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(sizes.length, 4);
let offset = 6 + 16 * sizes.length;
const entries = sizes.map((S, i) => {
  const e = Buffer.alloc(16);
  e[0] = S >= 256 ? 0 : S;
  e[1] = S >= 256 ? 0 : S;
  e.writeUInt16LE(1, 4);
  e.writeUInt16LE(32, 6);
  e.writeUInt32LE(pngs[i].length, 8);
  e.writeUInt32LE(offset, 12);
  offset += pngs[i].length;
  return e;
});
writeFileSync(join(out, 'icon.ico'), Buffer.concat([header, ...entries, ...pngs]));
console.log('wrote build/icon.png and build/icon.ico');
