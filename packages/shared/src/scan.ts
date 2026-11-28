// Camera scan: which LEDs light in each frame, and how to turn captured frames back into
// LED positions. Pure functions; runs in the browser and in tests.
//
// Each pass lights only LEDs with index % passes == pass, so lit LEDs are always separated by
// dark ones. Within a pass, LED k = floor(index / passes) is identified by its Gray code, one
// frame per bit plus its inverse, plus one even-parity bit. The decoder only looks at
// differences between frames, never at absolute brightness, so phone auto-exposure is harmless.

import type { MapPoint } from './types.ts';

export interface ScanPlan {
  ledCount: number;
  passes: number;
  /** Gray-code bits per LED (without parity). */
  bits: number;
  /** Bits including parity. */
  totalBits: number;
  frames: ScanFrame[];
}

export type ScanFrame =
  | { pass: number; kind: 'off' }
  | { pass: number; kind: 'on' }
  | { pass: number; kind: 'bit'; bit: number; inverse: boolean };

export const gray = (n: number) => n ^ (n >>> 1);
export function ungray(g: number): number {
  let n = g;
  for (let s = g >>> 1; s; s >>>= 1) n ^= s;
  return n;
}
const popcount = (n: number) => {
  let c = 0;
  for (let x = n; x; x &= x - 1) c++;
  return c;
};

/** Code word for slot k: Gray code with an even-parity bit as the top bit. */
export function codeWord(k: number, bits: number): number {
  const g = gray(k);
  return g | ((popcount(g) & 1) << bits);
}

export function makeScanPlan(ledCount: number, passes = 4): ScanPlan {
  const perPass = Math.ceil(ledCount / passes);
  const bits = Math.max(1, Math.ceil(Math.log2(Math.max(2, perPass))));
  const totalBits = bits + 1;
  const frames: ScanFrame[] = [];
  for (let pass = 0; pass < passes; pass++) {
    frames.push({ pass, kind: 'off' }, { pass, kind: 'on' });
    for (let bit = 0; bit < totalBits; bit++) {
      frames.push({ pass, kind: 'bit', bit, inverse: false }, { pass, kind: 'bit', bit, inverse: true });
    }
  }
  return { ledCount, passes, bits, totalBits, frames };
}

/** Is LED `index` lit in `frame`? */
export function ledLit(plan: ScanPlan, frame: ScanFrame, index: number): boolean {
  if (frame.kind === 'off') return false;
  if (index % plan.passes !== frame.pass) return false;
  if (frame.kind === 'on') return true;
  const k = Math.floor(index / plan.passes);
  const on = ((codeWord(k, plan.bits) >>> frame.bit) & 1) === 1;
  return frame.inverse ? !on : on;
}

/** RGB bytes for a frame, `level` (0..255) white for lit LEDs. */
export function frameRGB(plan: ScanPlan, frame: ScanFrame, level: number): Uint8Array {
  const out = new Uint8Array(plan.ledCount * 3);
  for (let i = 0; i < plan.ledCount; i++) {
    if (ledLit(plan, frame, i)) {
      out[i * 3] = level;
      out[i * 3 + 1] = level;
      out[i * 3 + 2] = level;
    }
  }
  return out;
}

// ---------- decoding ----------

export interface GrayImage {
  width: number;
  height: number;
  /** Luma, row-major, any scale. */
  data: Float32Array;
}

/** Frames captured for one pass, in plan order: off, on, then (pos, neg) per bit. */
export interface PassFrames {
  pass: number;
  off: GrayImage;
  on: GrayImage;
  bits: Array<{ pos: GrayImage; neg: GrayImage }>;
}

export interface Blob {
  x: number;
  y: number;
  area: number;
  strength: number;
  pixels: Int32Array;
}

export interface DecodeOptions {
  /** Fraction of the brightest difference used as the lit threshold. */
  thresholdFraction?: number;
  /** Absolute floor for the lit threshold, in image units. */
  thresholdFloor?: number;
  minArea?: number;
  /** Bits whose (pos - neg) margin is below this fraction of the blob's strength count as unreadable. */
  minBitConfidence?: number;
}

/** Lit blobs of one pass: (on - off) thresholded, 8-connected components, weighted centroids. */
export function findBlobs(on: GrayImage, off: GrayImage, opts: DecodeOptions = {}): Blob[] {
  const { width: w, height: h } = on;
  const n = w * h;
  const diff = new Float32Array(n);
  let max = 0;
  for (let i = 0; i < n; i++) {
    const d = on.data[i] - off.data[i];
    diff[i] = d > 0 ? d : 0;
    if (diff[i] > max) max = diff[i];
  }
  const thr = Math.max(opts.thresholdFloor ?? 8, (opts.thresholdFraction ?? 0.25) * max);
  const label = new Int32Array(n).fill(-1);
  const blobs: Blob[] = [];
  const stack: number[] = [];
  const minArea = opts.minArea ?? 2;
  for (let start = 0; start < n; start++) {
    if (label[start] !== -1 || diff[start] < thr) continue;
    const id = blobs.length;
    const px: number[] = [];
    let sw = 0;
    let sx = 0;
    let sy = 0;
    stack.push(start);
    label[start] = id;
    while (stack.length) {
      const p = stack.pop()!;
      px.push(p);
      const x = p % w;
      const y = (p - x) / w;
      const v = diff[p];
      sw += v;
      sx += v * x;
      sy += v * y;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= w || (dx === 0 && dy === 0)) continue;
          const q = yy * w + xx;
          if (label[q] === -1 && diff[q] >= thr) {
            label[q] = id;
            stack.push(q);
          }
        }
      }
    }
    blobs.push({ x: sx / sw, y: sy / sw, area: px.length, strength: sw, pixels: Int32Array.from(px) });
  }
  return blobs.filter((b) => b.area >= minArea);
}

export interface DecodedLed {
  index: number;
  x: number;
  y: number;
  strength: number;
  confidence: number;
}

export function decodePass(plan: ScanPlan, frames: PassFrames, opts: DecodeOptions = {}): { leds: DecodedLed[]; rejected: number } {
  const blobs = findBlobs(frames.on, frames.off, opts);
  const minConf = opts.minBitConfidence ?? 0.08;
  const byIndex = new Map<number, DecodedLed>();
  let rejected = 0;
  for (const b of blobs) {
    let word = 0;
    let minMargin = Infinity;
    let base = 0;
    for (const p of b.pixels) base += Math.max(0, frames.on.data[p] - frames.off.data[p]);
    for (let bit = 0; bit < plan.totalBits; bit++) {
      const { pos, neg } = frames.bits[bit];
      let s = 0;
      for (const p of b.pixels) s += pos.data[p] - neg.data[p];
      if (s > 0) word |= 1 << bit;
      minMargin = Math.min(minMargin, Math.abs(s) / Math.max(1e-6, base));
    }
    const g = word & ((1 << plan.bits) - 1);
    const parity = (word >>> plan.bits) & 1;
    if ((popcount(g) & 1) !== parity || minMargin < minConf) {
      rejected++;
      continue;
    }
    const index = ungray(g) * plan.passes + frames.pass;
    if (index >= plan.ledCount) {
      rejected++;
      continue;
    }
    const led: DecodedLed = { index, x: b.x, y: b.y, strength: b.strength, confidence: minMargin };
    const prev = byIndex.get(index);
    if (!prev || prev.strength < led.strength) byIndex.set(index, led);
    if (prev) rejected++;
  }
  return { leds: [...byIndex.values()], rejected };
}

export interface StripRange {
  /** First LED (inclusive) */
  start: number;
  count: number;
}

export interface ScanResult {
  points: MapPoint[];
  seen: number;
  estimated: number[];
  outliers: number[];
  rejectedBlobs: number;
}

/**
 * Combine decoded passes into one map. Coordinates are normalised to the frame (0..1).
 * Outliers (a point far from both its strip neighbours) are dropped and re-estimated.
 * Unseen LEDs are interpolated along each strip between seen neighbours.
 */
export function assembleMap(
  leds: DecodedLed[],
  width: number,
  height: number,
  strips: StripRange[],
  rejectedBlobs = 0,
  outlierFactor = 6,
): ScanResult {
  const found = new Map<number, { x: number; y: number }>();
  for (const l of leds) found.set(l.index, { x: l.x / width, y: l.y / height });

  const outliers: number[] = [];
  for (const s of strips) {
    const idx = [...found.keys()].filter((i) => i >= s.start && i < s.start + s.count).sort((a, b) => a - b);
    if (idx.length < 5) continue;
    const steps: number[] = [];
    for (let k = 1; k < idx.length; k++) {
      const a = found.get(idx[k - 1])!;
      const b = found.get(idx[k])!;
      steps.push(Math.hypot(a.x - b.x, a.y - b.y) / (idx[k] - idx[k - 1]));
    }
    const median = [...steps].sort((a, b) => a - b)[Math.floor(steps.length / 2)] || 1e-3;
    for (let k = 0; k < idx.length; k++) {
      const p = found.get(idx[k])!;
      const near = (j: number) => {
        if (j < 0 || j >= idx.length) return Infinity;
        const q = found.get(idx[j])!;
        return Math.hypot(p.x - q.x, p.y - q.y) / (Math.abs(idx[j] - idx[k]) * median);
      };
      if (Math.min(near(k - 1), near(k + 1)) > outlierFactor) outliers.push(idx[k]);
    }
  }
  for (const o of outliers) found.delete(o);

  const points: MapPoint[] = [];
  const estimated: number[] = [];
  for (const s of strips) {
    const end = s.start + s.count;
    const seenIdx = [...found.keys()].filter((i) => i >= s.start && i < end).sort((a, b) => a - b);
    for (let i = s.start; i < end; i++) {
      const f = found.get(i);
      if (f) {
        points.push({ index: i, x: f.x, y: f.y, estimated: false });
        continue;
      }
      estimated.push(i);
      points.push({ index: i, ...interpolate(i, seenIdx, found, s), estimated: true });
    }
  }
  return { points, seen: points.length - estimated.length, estimated, outliers, rejectedBlobs };
}

function interpolate(i: number, seen: number[], found: Map<number, { x: number; y: number }>, s: StripRange) {
  if (seen.length === 0) {
    // Nothing seen on this strip: lay it out as a straight row so the preview still works.
    const t = s.count > 1 ? (i - s.start) / (s.count - 1) : 0.5;
    return { x: 0.05 + 0.9 * t, y: 0.5 };
  }
  let lo = -1;
  let hi = -1;
  for (const k of seen) {
    if (k < i) lo = k;
    else if (k > i) {
      hi = k;
      break;
    }
  }
  if (lo >= 0 && hi >= 0) {
    const a = found.get(lo)!;
    const b = found.get(hi)!;
    const t = (i - lo) / (hi - lo);
    return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
  }
  // Off one end: extend using the step between the two nearest seen LEDs.
  const [k0, k1] = lo >= 0 ? [seen[seen.length - 1], seen[seen.length - 2]] : [seen[0], seen[1]];
  const a = found.get(k0)!;
  if (k1 === undefined) return { x: a.x, y: a.y };
  const b = found.get(k1)!;
  const step = { x: (a.x - b.x) / (k0 - k1), y: (a.y - b.y) / (k0 - k1) };
  const d = i - k0;
  return { x: clamp01(a.x + step.x * d), y: clamp01(a.y + step.y * d) };
}

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

/** Convert RGBA camera pixels to luma, optionally downscaled by an integer factor. */
export function rgbaToGray(rgba: Uint8ClampedArray, width: number, height: number, scale = 1): GrayImage {
  const w = Math.floor(width / scale);
  const h = Math.floor(height / scale);
  const data = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let dy = 0; dy < scale; dy++) {
        for (let dx = 0; dx < scale; dx++) {
          const p = ((y * scale + dy) * width + (x * scale + dx)) * 4;
          s += 0.2126 * rgba[p] + 0.7152 * rgba[p + 1] + 0.0722 * rgba[p + 2];
        }
      }
      data[y * w + x] = s / (scale * scale);
    }
  }
  return { width: w, height: h, data };
}

/** Average several captures of the same pattern to reduce sensor noise. */
export function averageImages(images: GrayImage[]): GrayImage {
  const { width, height } = images[0];
  const data = new Float32Array(width * height);
  for (const im of images) for (let i = 0; i < data.length; i++) data[i] += im.data[i];
  for (let i = 0; i < data.length; i++) data[i] /= images.length;
  return { width, height, data };
}
