/**
 * Writes the Mapora app-icon source PNG.
 *
 * A script rather than a committed binary: the mark is three branches off a
 * root, which is the thing the app draws, and generating it keeps the icon
 * reproducible instead of being a blob nobody can edit.
 */
import { deflateSync } from 'node:zlib';
import { writeFileSync } from 'node:fs';

const SIZE = 1024;
const SS = 2; // supersampling factor, for tolerable edges

const BG = [31, 92, 67]; // deep green
const FG = [245, 250, 247];

const roundedRect = (x, y, w, h, r) => {
  const dx = Math.max(Math.abs(x - w / 2) - (w / 2 - r), 0);
  const dy = Math.max(Math.abs(y - h / 2) - (h / 2 - r), 0);
  return Math.hypot(dx, dy) - r;
};

const circle = (x, y, cx, cy, r) => Math.hypot(x - cx, y - cy) - r;

/** Distance from a point to a segment, for stroked branches. */
function segment(px, py, ax, ay, bx, by, width) {
  const vx = bx - ax;
  const vy = by - ay;
  const wx = px - ax;
  const wy = py - ay;
  const t = Math.max(0, Math.min(1, (wx * vx + wy * vy) / (vx * vx + vy * vy)));
  return Math.hypot(px - (ax + t * vx), py - (ay + t * vy)) - width / 2;
}

const ROOT = [340, 512, 86];
const NODES = [
  [726, 266, 60],
  [726, 512, 60],
  [726, 758, 60],
];

function sample(x, y) {
  // Outside the rounded square: transparent.
  if (roundedRect(x, y, SIZE, SIZE, 232) > 0) return null;
  let mark = circle(x, y, ROOT[0], ROOT[1], ROOT[2]);
  for (const [cx, cy, r] of NODES) {
    mark = Math.min(mark, circle(x, y, cx, cy, r));
    mark = Math.min(mark, segment(x, y, ROOT[0], ROOT[1], cx, cy, 34));
  }
  return mark <= 0 ? FG : BG;
}

const pixels = Buffer.alloc(SIZE * SIZE * 4);
for (let y = 0; y < SIZE; y++) {
  for (let x = 0; x < SIZE; x++) {
    let r = 0,
      g = 0,
      b = 0,
      a = 0;
    for (let sy = 0; sy < SS; sy++) {
      for (let sx = 0; sx < SS; sx++) {
        const got = sample(x + (sx + 0.5) / SS, y + (sy + 0.5) / SS);
        if (got !== null) {
          r += got[0];
          g += got[1];
          b += got[2];
          a += 255;
        }
      }
    }
    const n = SS * SS;
    const i = (y * SIZE + x) * 4;
    // Premultiplied average, then un-premultiply so edges keep their colour.
    pixels[i] = a === 0 ? 0 : Math.round(r / (a / 255));
    pixels[i + 1] = a === 0 ? 0 : Math.round(g / (a / 255));
    pixels[i + 2] = a === 0 ? 0 : Math.round(b / (a / 255));
    pixels[i + 3] = Math.round(a / n);
  }
}

// ---- minimal PNG encoder ----
const CRC = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return (buf) => {
    let c = -1;
    for (const byte of buf) c = table[(c ^ byte) & 0xff] ^ (c >>> 8);
    return (c ^ -1) >>> 0;
  };
})();

function chunk(type, data) {
  const head = Buffer.alloc(4);
  head.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(CRC(body));
  return Buffer.concat([head, body, crc]);
}

const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(SIZE, 0);
ihdr.writeUInt32BE(SIZE, 4);
ihdr[8] = 8; // bit depth
ihdr[9] = 6; // RGBA
const raw = Buffer.alloc(SIZE * (SIZE * 4 + 1));
for (let y = 0; y < SIZE; y++) {
  raw[y * (SIZE * 4 + 1)] = 0; // filter: none
  pixels.copy(raw, y * (SIZE * 4 + 1) + 1, y * SIZE * 4, (y + 1) * SIZE * 4);
}

const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr),
  chunk('IDAT', deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
]);

const out = process.argv[2];
writeFileSync(out, png);
console.log(`wrote ${out} (${SIZE}x${SIZE}, ${png.length} bytes)`);
