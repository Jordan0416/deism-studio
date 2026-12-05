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
const A = hex('#8fa8ff');
const B = hex('#3fd6b0');
const BG = hex('#161b26');

function sdRoundRect(px, py, x0, y0, x1, y1, r) {
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  const bx = (x1 - x0) / 2, by = (y1 - y0) / 2;
  const qx = Math.abs(px - cx) - bx + r, qy = Math.abs(py - cy) - by + r;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

function render(S) {
  const s = S / 32; // design units are a 32x32 grid (matches the in-app SVG mark)
  const px = new Float64Array(S * S * 4);
  const over = (i, rgb, a) => {
    const da = px[i + 3];
    const oa = a + da * (1 - a);
    for (let k = 0; k < 3; k++) px[i + k] = oa ? (rgb[k] * a + px[i + k] * da * (1 - a)) / oa : 0;
    px[i + 3] = oa;
  };
  const grad = (x, y) => {
    const t = Math.min(1, Math.max(0, (x + y) / (2 * S)));
    return A.map((v, k) => v + (B[k] - v) * t);
  };
  const shapes = [
    { rect: [0.25, 0.25, 31.75, 31.75, 8.75], fill: 'grad' },
    { rect: [1.75, 1.75, 30.25, 30.25, 7.25], fill: BG },
    { rect: [7, 14, 10, 25, 1.5], fill: 'grad' },
    { rect: [12.5, 8, 15.5, 25, 1.5], fill: 'grad' },
    { rect: [18, 11, 21, 25, 1.5], fill: 'grad' },
    { rect: [23.5, 17, 26.5, 25, 1.5], fill: 'grad' },
  ];
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const i = (y * S + x) * 4;
      for (const sh of shapes) {
        const [x0, y0, x1, y1, r] = sh.rect.map((v) => v * s);
        const d = sdRoundRect(x + 0.5, y + 0.5, x0, y0, x1, y1, r);
        const cov = Math.min(1, Math.max(0, 0.5 - d));
        if (cov > 0) over(i, sh.fill === 'grad' ? grad(x, y) : sh.fill, cov);
      }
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
