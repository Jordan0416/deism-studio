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
// Palette: cyan -> violet for the mark and edge, mint -> cyan for the wave, deep navy tile.
const C1 = hex('#4fd8ff');
const C2 = hex('#9a7dff');
const W1 = hex('#3fe0b0');
const W2 = hex('#4fd8ff');
const BG1 = hex('#0b1020');
const BG2 = hex('#18213a');

function sdRoundRect(px, py, x0, y0, x1, y1, r) {
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  const bx = (x1 - x0) / 2, by = (y1 - y0) / 2;
  const qx = Math.abs(px - cx) - bx + r, qy = Math.abs(py - cy) - by + r;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}
function sdSegment(px, py, ax, ay, bx, by) {
  const pax = px - ax, pay = py - ay, bax = bx - ax, bay = by - ay;
  const h = Math.max(0, Math.min(1, (pax * bax + pay * bay) / (bax * bax + bay * bay)));
  return Math.hypot(pax - bax * h, pay - bay * h);
}
/** Right half of a circle outline (the bowl of the D). */
function sdHalfRing(px, py, cx, cy, r) {
  if (px >= cx) return Math.abs(Math.hypot(px - cx, py - cy) - r);
  return Math.min(Math.hypot(px - cx, py - (cy - r)), Math.hypot(px - cx, py - (cy + r)));
}
const mix = (a, b, t) => a.map((v, k) => v + (b[k] - v) * Math.max(0, Math.min(1, t)));

// Geometry on the 32x32 grid (matches the in-app SVG mark).
const D_STROKE = 1.55; // half width
const dDist = (x, y) => Math.min(
  sdSegment(x, y, 10, 8, 10, 24),
  sdSegment(x, y, 10, 8, 14.5, 8),
  sdSegment(x, y, 10, 24, 14.5, 24),
  sdHalfRing(x, y, 14.5, 16, 8),
);
const WAVE = Array.from({ length: 25 }, (_, i) => {
  const x = 13 + (7.2 * i) / 24;
  return [x, 16 - 2.4 * Math.sin((Math.PI * (x - 13)) / 3.6)];
});
const waveDist = (x, y) => {
  let d = Infinity;
  for (let i = 1; i < WAVE.length; i++) d = Math.min(d, sdSegment(x, y, WAVE[i - 1][0], WAVE[i - 1][1], WAVE[i][0], WAVE[i][1]));
  return d;
};

function render(S) {
  const s = S / 32;
  const px = new Float64Array(S * S * 4);
  const over = (i, rgb, a) => {
    const da = px[i + 3];
    const oa = a + da * (1 - a);
    for (let k = 0; k < 3; k++) px[i + k] = oa ? (rgb[k] * a + px[i + k] * da * (1 - a)) / oa : 0;
    px[i + 3] = oa;
  };
  // Supersample 3x3 per pixel for clean edges at small sizes.
  const N = S <= 48 ? 4 : 3;
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const i = (y * S + x) * 4;
      let tile = 0, edge = 0, mark = 0, wave = 0, glow = 0;
      for (let sy = 0; sy < N; sy++) {
        for (let sx = 0; sx < N; sx++) {
          const gx = (x + (sx + 0.5) / N) / s, gy = (y + (sy + 0.5) / N) / s;
          const outer = sdRoundRect(gx, gy, 0.5, 0.5, 31.5, 31.5, 9);
          const inner = sdRoundRect(gx, gy, 1.8, 1.8, 30.2, 30.2, 7.8);
          if (outer <= 0) tile++;
          if (outer <= 0 && inner > 0) edge++;
          const dd = dDist(gx, gy);
          if (dd <= D_STROKE) mark++;
          if (waveDist(gx, gy) <= 1.05) wave++;
          if (outer <= 0) glow += Math.exp(-Math.max(0, dd - D_STROKE) / 2.2);
        }
      }
      const n = N * N;
      const t = (x + y) / (2 * S);
      if (tile) over(i, mix(BG1, BG2, 1 - t), tile / n);
      if (tile) over(i, mix(C1, C2, t), (glow / n) * 0.22);
      if (edge) over(i, mix(C1, C2, t), (edge / n) * 0.95);
      if (mark) over(i, mix(C1, C2, (y / S - 0.2) * 1.4), mark / n);
      if (wave) over(i, mix(W1, W2, (x / S - 0.38) * 4), wave / n);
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
