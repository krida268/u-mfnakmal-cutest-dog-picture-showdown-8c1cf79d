// Cutest Dog Picture Showdown — a code-drawn puppy portrait.
//
// Renders a 640x640 PNG with a small SDF rasterizer and a hand-rolled PNG
// encoder (Node stdlib only). No external assets, no network, no randomness:
// the same bytes come out of every run. The picture is a golden puppy
// sitting front-on: big head, floppy ears, bright eyes, pink tongue and a
// red bandana, on a warm cream background with two small hearts.
import { mkdirSync, writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { join } from "node:path";

const W = 640;
const H = 640;
const SS = 2; // supersampling factor for anti-aliasing

type RGB = [number, number, number];
type V = [number, number];

const clamp = (x: number, lo: number, hi: number): number =>
  Math.min(hi, Math.max(lo, x));
const sstep = (e0: number, e1: number, x: number): number => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const mix3 = (a: RGB, b: RGB, t: number): RGB => [
  lerp(a[0], b[0], t),
  lerp(a[1], b[1], t),
  lerp(a[2], b[2], t),
];
const sub = (a: V, b: V): V => [a[0] - b[0], a[1] - b[1]];
const dot = (a: V, b: V): number => a[0] * b[0] + a[1] * b[1];
const len = (a: V): number => Math.hypot(a[0], a[1]);
const rot = (p: V, c: V, ang: number): V => {
  const co = Math.cos(ang);
  const si = Math.sin(ang);
  const d = sub(p, c);
  return [c[0] + d[0] * co - d[1] * si, c[1] + d[0] * si + d[1] * co];
};

// ---- signed distance helpers (negative inside) ----
function sdCircle(p: V, c: V, r: number): number {
  return len(sub(p, c)) - r;
}
function sdEllipse(p: V, c: V, r: V): number {
  const q: V = [(p[0] - c[0]) / r[0], (p[1] - c[1]) / r[1]];
  const k0 = len(q);
  const k1 = len([q[0] / r[0], q[1] / r[1]]);
  return (k0 * (k0 - 1)) / k1;
}
function sdSegment(p: V, a: V, b: V): number {
  const pa = sub(p, a);
  const ba = sub(b, a);
  const h = clamp(dot(pa, ba) / dot(ba, ba), 0, 1);
  return len([pa[0] - ba[0] * h, pa[1] - ba[1] * h]);
}
function sdRoundBox(p: V, c: V, half: V, r: number): number {
  const q: V = [Math.abs(p[0] - c[0]) - half[0] + r, Math.abs(p[1] - c[1]) - half[1] + r];
  const ox = Math.max(q[0], 0);
  const oy = Math.max(q[1], 0);
  return Math.hypot(ox, oy) + Math.min(Math.max(q[0], q[1]), 0) - r;
}
function cross2(a: V, b: V): number {
  return a[0] * b[1] - a[1] * b[0];
}
function sdTriangle(p: V, a: V, b: V, c: V): number {
  const d = Math.min(sdSegment(p, a, b), sdSegment(p, b, c), sdSegment(p, c, a));
  const s1 = cross2(sub(b, a), sub(p, a));
  const s2 = cross2(sub(c, b), sub(p, b));
  const s3 = cross2(sub(a, c), sub(p, c));
  const inside =
    (s1 >= 0 && s2 >= 0 && s3 >= 0) || (s1 <= 0 && s2 <= 0 && s3 <= 0);
  return inside ? -d : d;
}
function smin(a: number, b: number, k: number): number {
  const h = clamp(0.5 + (0.5 * (b - a)) / k, 0, 1);
  return lerp(b, a, h) - k * h * (1 - h);
}
function sdHeart(p: V, c: V, s: number): number {
  const left = sdCircle(p, [c[0] - 0.26 * s, c[1] - 0.12 * s], 0.3 * s);
  const right = sdCircle(p, [c[0] + 0.26 * s, c[1] - 0.12 * s], 0.3 * s);
  const tri = sdTriangle(
    p,
    [c[0] - 0.52 * s, c[1] + 0.02 * s],
    [c[0] + 0.52 * s, c[1] + 0.02 * s],
    [c[0], c[1] + 0.62 * s],
  );
  return smin(smin(left, right, 0.1 * s), tri, 0.1 * s);
}

// ---- palette ----
const FUR: RGB = [232, 169, 79];
const FUR_LIGHT: RGB = [242, 192, 120];
const FUR_DARK: RGB = [185, 122, 46];
const FUR_DEEP: RGB = [150, 95, 35];
const CREAM: RGB = [251, 238, 211];
const DARK: RGB = [58, 42, 34];
const EYE: RGB = [42, 30, 24];
const PINK: RGB = [242, 138, 158];
const BLUSH: RGB = [244, 150, 150];
const RED: RGB = [217, 79, 79];
const WHITE: RGB = [255, 255, 255];
const HEART: RGB = [240, 120, 130];

// Paint one shape over the current colour. `d` is the signed distance in
// supersampled pixels; the edge is anti-aliased over ~2 px.
function paint(px: RGB, d: number, color: RGB, alpha = 1): RGB {
  const a = clamp(0.5 - d / 2, 0, 1) * alpha;
  if (a <= 0) return px;
  if (a >= 1) return color;
  return mix3(px, color, a);
}

function renderPixel(x: number, y: number): RGB {
  const p: V = [x, y];
  // Background: warm vertical gradient + soft glow behind the puppy.
  const t = y / (H * SS);
  let px: RGB = mix3([253, 243, 227], [245, 217, 168], t);
  const glowD = len(sub(p, [320 * SS, 300 * SS]));
  px = mix3(px, [255, 248, 232], (1 - sstep(80 * SS, 380 * SS, glowD)) * 0.5);

  // Ground shadow.
  px = paint(px, sdEllipse(p, [320 * SS, 606 * SS], [175 * SS, 20 * SS]), [190, 150, 100], 0.35);

  // Sitting body + light chest.
  px = paint(px, sdEllipse(p, [320 * SS, 512 * SS], [152 * SS, 108 * SS]), FUR);
  px = paint(px, sdEllipse(p, [320 * SS, 545 * SS], [95 * SS, 70 * SS]), CREAM, 0.9);

  // Floppy ears (behind the head), with darker inner ears.
  const earL = rot(p, [192 * SS, 305 * SS], 0.22);
  const earR = rot(p, [448 * SS, 305 * SS], -0.22);
  px = paint(px, sdEllipse(earL, [192 * SS, 305 * SS], [54 * SS, 98 * SS]), FUR_DARK);
  px = paint(px, sdEllipse(earR, [448 * SS, 305 * SS], [54 * SS, 98 * SS]), FUR_DARK);
  const inL = rot(p, [202 * SS, 318 * SS], 0.22);
  const inR = rot(p, [438 * SS, 318 * SS], -0.22);
  px = paint(px, sdEllipse(inL, [202 * SS, 318 * SS], [30 * SS, 58 * SS]), FUR_DEEP, 0.8);
  px = paint(px, sdEllipse(inR, [438 * SS, 318 * SS], [30 * SS, 58 * SS]), FUR_DEEP, 0.8);

  // Big round head + lighter forehead patch.
  px = paint(px, sdCircle(p, [320 * SS, 292 * SS], 146 * SS), FUR);
  px = paint(px, sdEllipse(p, [320 * SS, 215 * SS], [82 * SS, 48 * SS]), FUR_LIGHT, 0.55);

  // Blush cheeks.
  px = paint(px, sdEllipse(p, [218 * SS, 352 * SS], [24 * SS, 15 * SS]), BLUSH, 0.45);
  px = paint(px, sdEllipse(p, [422 * SS, 352 * SS], [24 * SS, 15 * SS]), BLUSH, 0.45);

  // Muzzle, nose, tongue, mouth.
  px = paint(px, sdEllipse(p, [320 * SS, 368 * SS], [74 * SS, 46 * SS]), CREAM);
  px = paint(px, sdEllipse(p, [320 * SS, 402 * SS], [23 * SS, 30 * SS]), PINK);
  px = paint(px, sdSegment(p, [320 * SS, 384 * SS], [320 * SS, 424 * SS]), DARK, 0.6);
  px = paint(px, sdEllipse(p, [320 * SS, 346 * SS], [30 * SS, 21 * SS]), DARK);
  px = paint(px, sdEllipse(p, [312 * SS, 339 * SS], [8 * SS, 5 * SS]), WHITE, 0.7);
  px = paint(px, sdSegment(p, [320 * SS, 366 * SS], [292 * SS, 388 * SS]), DARK, 0.9);
  px = paint(px, sdSegment(p, [320 * SS, 366 * SS], [348 * SS, 388 * SS]), DARK, 0.9);

  // Big bright eyes with highlights.
  px = paint(px, sdCircle(p, [268 * SS, 280 * SS], 25 * SS), EYE);
  px = paint(px, sdCircle(p, [372 * SS, 280 * SS], 25 * SS), EYE);
  px = paint(px, sdCircle(p, [276 * SS, 271 * SS], 9 * SS), WHITE);
  px = paint(px, sdCircle(p, [380 * SS, 271 * SS], 9 * SS), WHITE);
  px = paint(px, sdCircle(p, [262 * SS, 288 * SS], 3.5 * SS), WHITE, 0.8);
  px = paint(px, sdCircle(p, [366 * SS, 288 * SS], 3.5 * SS), WHITE, 0.8);

  // Red bandana: collar band with white dots + knot triangle.
  px = paint(px, sdRoundBox(p, [320 * SS, 460 * SS], [105 * SS, 18 * SS], 12 * SS), RED);
  for (const dx of [250, 300, 350, 400]) {
    px = paint(px, sdCircle(p, [dx * SS, 460 * SS], 5 * SS), WHITE, 0.9);
  }
  px = paint(
    px,
    sdTriangle(p, [320 * SS, 470 * SS], [292 * SS, 528 * SS], [348 * SS, 528 * SS]),
    RED,
  );
  px = paint(px, sdCircle(p, [320 * SS, 492 * SS], 4 * SS), WHITE, 0.9);

  // Front paws with toe lines.
  px = paint(px, sdEllipse(p, [252 * SS, 566 * SS], [50 * SS, 27 * SS]), FUR_LIGHT);
  px = paint(px, sdEllipse(p, [388 * SS, 566 * SS], [50 * SS, 27 * SS]), FUR_LIGHT);
  for (const [ax, bx] of [
    [240, 240],
    [264, 264],
    [376, 376],
    [400, 400],
  ] as const) {
    px = paint(px, sdSegment(p, [ax * SS, 556 * SS], [bx * SS, 578 * SS]), DARK, 0.5);
  }

  // Two small floating hearts.
  px = paint(px, sdHeart(p, [118 * SS, 128 * SS], 26 * SS), HEART, 0.9);
  px = paint(px, sdHeart(p, [522 * SS, 108 * SS], 20 * SS), HEART, 0.9);

  // Gentle vignette so the puppy stays the clear centre.
  const vd = len(sub(p, [320 * SS, 320 * SS]));
  const vig = 1 - 0.08 * sstep(280 * SS, 450 * SS, vd);
  return [px[0] * vig, px[1] * vig, px[2] * vig];
}

// ---- minimal PNG encoder (RGB, 8-bit, filter 0) ----
const CRC_TABLE: number[] = (() => {
  const table: number[] = [];
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();
function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "ascii");
  data.copy(out, 8);
  out.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, "ascii"), data])), 8 + data.length);
  return out;
}
function encodePng(rgb: Buffer, w: number, h: number): Buffer {
  const raw = Buffer.alloc(h * (1 + w * 3));
  for (let y = 0; y < h; y++) {
    raw[y * (1 + w * 3)] = 0;
    rgb.copy(raw, y * (1 + w * 3) + 1, y * w * 3, (y + 1) * w * 3);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type RGB
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([
    sig,
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function main(): void {
  const outDir = process.env.MAKEFUN_OUTPUT_DIR ?? "/output";
  mkdirSync(outDir, { recursive: true });
  const rgb = Buffer.alloc(W * H * 3);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const c = renderPixel(x * SS + sx, y * SS + sy);
          r += c[0];
          g += c[1];
          b += c[2];
        }
      }
      const n = SS * SS;
      const i = (y * W + x) * 3;
      rgb[i] = Math.round(clamp(r / n, 0, 255));
      rgb[i + 1] = Math.round(clamp(g / n, 0, 255));
      rgb[i + 2] = Math.round(clamp(b / n, 0, 255));
    }
  }
  const png = encodePng(rgb, W, H);
  writeFileSync(join(outDir, "entry.png"), png);
  console.log(`wrote entry.png (${png.length} bytes, ${W}x${H})`);
  // Local gate check (mirrors RULES.txt): PNG, at most 1 MiB, at most
  // 1024x1024. Fails loudly instead of shipping an invalid entry.
  if (png.length > 1048576 || W > 1024 || H > 1024) {
    console.error("gate FAILED: entry.png exceeds the size/dimension caps");
    process.exit(1);
  }
}

main();
