import { deflateSync } from 'node:zlib';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const SIZE = 1024;
const BG = [0x0d, 0x0d, 0x0d];
const FG = [0xf0, 0xad, 0x1f];
const S = (SIZE * 0.8) / 24;
const O = SIZE * 0.1;
const DISC = { x: 16.5, y: 7.5, r: 3.6 };
const LINES = [
  [12.5, 11.5, 4, 20],
  [15, 14.5, 10.5, 19],
  [9.5, 9, 5, 13.5],
];

function segDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const t = Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function inside(gx, gy) {
  if (Math.hypot(gx - DISC.x, gy - DISC.y) - DISC.r <= 0) return true;
  return LINES.some(([ax, ay, bx, by]) => segDist(gx, gy, ax, ay, bx, by) - 1 <= 0);
}

const N = 4;
function coverage(x, y) {
  let hit = 0;
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      const px = x + (i + 0.5) / N, py = y + (j + 0.5) / N;
      if (inside((px - O) / S, (py - O) / S)) hit++;
    }
  }
  return hit / (N * N);
}

const raw = Buffer.alloc((SIZE * 3 + 1) * SIZE);
for (let y = 0; y < SIZE; y++) {
  const row = y * (SIZE * 3 + 1);
  raw[row] = 0;
  for (let x = 0; x < SIZE; x++) {
    const a = coverage(x, y);
    for (let k = 0; k < 3; k++) raw[row + 1 + x * 3 + k] = Math.round(BG[k] + (FG[k] - BG[k]) * a);
  }
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(SIZE, 0);
ihdr.writeUInt32BE(SIZE, 4);
ihdr[8] = 8;
ihdr[9] = 2;

const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr),
  chunk('IDAT', deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
]);

const out = fileURLToPath(new URL('../Shell/Shell/Assets.xcassets/AppIcon.appiconset/icon.png', import.meta.url));
writeFileSync(out, png);
console.log(`${out} ${png.length} bytes`);
