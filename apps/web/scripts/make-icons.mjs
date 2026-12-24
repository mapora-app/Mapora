/**
 * Draws the app's icons and writes them as PNG, with nothing but node:zlib.
 *
 * An installable web app needs 192px and 512px PNG icons, and this repo has
 * no image tooling - nor should it need any for three files. The glyph is a
 * tiny mind map: a root with branches. Run `pnpm --filter @mapora/web
 * icons` to regenerate; the output is committed.
 */
import { writeFileSync } from 'node:fs';
import { deflateSync, crc32 } from 'node:zlib';

const GREEN = [0x2f, 0x6f, 0x4f];
const WHITE = [0xff, 0xff, 0xff];

/** Distance from point p to segment ab. */
function toSegment(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const t = Math.max(
    0,
    Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)),
  );
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

const ROOT = [0.42, 0.5];
const LEAVES = [
  [0.76, 0.28],
  [0.8, 0.5],
  [0.76, 0.72],
  [0.17, 0.5],
];

/** Is (x, y), in 0..1 units, part of the white glyph? */
function glyph(x, y) {
  // The root: a capsule.
  if (toSegment(x, y, ROOT[0] - 0.06, ROOT[1], ROOT[0] + 0.06, ROOT[1]) < 0.075)
    return true;
  for (const [lx, ly] of LEAVES) {
    if (toSegment(x, y, ROOT[0], ROOT[1], lx, ly) < 0.018) return true; // branch
    if (Math.hypot(x - lx, y - ly) < 0.05) return true; // leaf
  }
  return false;
}

/** Inside a square with rounded corners of radius r (0..1 units)? */
function inRoundedSquare(x, y, r) {
  const cx = Math.min(Math.max(x, r), 1 - r);
  const cy = Math.min(Math.max(y, r), 1 - r);
  return Math.hypot(x - cx, y - cy) <= r;
}

/** RGBA pixels, 4x4 supersampled so the edges are smooth. */
function draw(size, { fullBleed }) {
  const pixels = Buffer.alloc(size * size * 4);
  const samples = 4;
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let inside = 0;
      let white = 0;
      for (let sy = 0; sy < samples; sy++) {
        for (let sx = 0; sx < samples; sx++) {
          const x = (px + (sx + 0.5) / samples) / size;
          const y = (py + (sy + 0.5) / samples) / size;
          // A maskable icon must fill the square: the platform cuts the shape.
          // Its glyph is shrunk into the central safe zone.
          const covered = fullBleed || inRoundedSquare(x, y, 0.22);
          if (!covered) continue;
          inside++;
          const gx = fullBleed ? 0.5 + (x - 0.5) / 0.8 : x;
          const gy = fullBleed ? 0.5 + (y - 0.5) / 0.8 : y;
          if (glyph(gx, gy)) white++;
        }
      }
      const total = samples * samples;
      const i = (py * size + px) * 4;
      const w = inside === 0 ? 0 : white / inside;
      for (let c = 0; c < 3; c++)
        pixels[i + c] = Math.round(GREEN[c] * (1 - w) + WHITE[c] * w);
      pixels[i + 3] = Math.round((inside / total) * 255);
    }
  }
  return pixels;
}

function chunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])) >>> 0, 0);
  return Buffer.concat([head, data, crc]);
}

function png(size, pixels) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8; // bit depth
  header[9] = 6; // RGBA
  // Each scanline starts with filter byte 0 (none).
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    pixels.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const out = new URL('../public/icons/', import.meta.url);
for (const [name, size, fullBleed] of [
  ['icon-192.png', 192, false],
  ['icon-512.png', 512, false],
  ['icon-maskable-512.png', 512, true],
]) {
  writeFileSync(new URL(name, out), png(size, draw(size, { fullBleed })));
  console.log(`wrote ${name}`);
}
