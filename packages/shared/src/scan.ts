// Camera scan: which LEDs light in each frame, and how to turn captured frames back into
// LED positions. Pure functions; runs in the browser and in tests.
//
// Each pass lights only LEDs with index % passes == pass, so lit LEDs are always separated by
// dark ones. Within a pass, LED k = floor(index / passes) is identified by its Gray code, one
// frame per bit plus its inverse, plus three check bits. The decoder only looks at differences
// between frames, never at absolute brightness, so phone auto-exposure is harmless.

import type { MapPoint } from './types.ts';

export interface ScanPlan {
  ledCount: number;
  passes: number;
  /** Gray-code bits per LED (without check bits). */
  bits: number;
  /** Bits including the check bits. */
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

/** Check bits above the Gray code. One parity bit lets half of all misreads through; three let one in eight. */
export const CHECK_BITS = 3;

/** Parity of all bits, of the even bits, and of bits 0-1 of every four: any single wrong bit changes the first. */
function checkBits(g: number): number {
  return (popcount(g) & 1) | ((popcount(g & 0x55555555) & 1) << 1) | ((popcount(g & 0x33333333) & 1) << 2);
}

/** Code word for slot k: Gray code with the check bits on top. */
export function codeWord(k: number, bits: number): number {
  const g = gray(k);
  return g | (checkBits(g) << bits);
}

/** The slot a read word stands for, or null if its check bits do not match. */
export function decodeWord(word: number, bits: number): number | null {
  const g = word & ((1 << bits) - 1);
  return word >>> bits === checkBits(g) ? ungray(g) : null;
}

export function makeScanPlan(ledCount: number, passes = 4): ScanPlan {
  const perPass = Math.ceil(ledCount / passes);
  const bits = Math.max(1, Math.ceil(Math.log2(Math.max(2, perPass))));
  const totalBits = bits + CHECK_BITS;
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
  /** Pixels just outside the light, for its local background in each frame. */
  ring: Int32Array;
}

export interface DecodeOptions {
  /** Lit threshold as a multiple of the frame's noise level. */
  noiseFactor?: number;
  /** Lit threshold as a fraction of the brightest difference (a floor for very clean frames). */
  thresholdFraction?: number;
  /** Absolute floor for the lit threshold, in image units. */
  thresholdFloor?: number;
  /** Lit pixels a light needs (within `radius` of its peak). */
  minArea?: number;
  /** Peaks closer than this (pixels) count as one light. */
  minSeparation?: number;
  /** Pixels around a peak that belong to its light. */
  radius?: number;
  /** Bits whose (pos - neg) is below this fraction of the light's (on - off) count as unreadable. */
  minBitConfidence?: number;
  /**
   * A real light is lit in exactly one frame of each pair, so pos + neg should match on + off.
   * Lights whose mean mismatch (as a fraction of on - off) is above this are noise, not lights.
   */
  maxMismatch?: number;
}

/** 3x3 box blur. */
function blur3(src: Float32Array, w: number, h: number): Float32Array {
  const tmp = new Float32Array(src.length);
  const out = new Float32Array(src.length);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const l = x > 0 ? src[row + x - 1] : src[row + x];
      const r = x < w - 1 ? src[row + x + 1] : src[row + x];
      tmp[row + x] = (l + src[row + x] + r) / 3;
    }
  }
  for (let y = 0; y < h; y++) {
    const up = y > 0 ? y - 1 : y;
    const dn = y < h - 1 ? y + 1 : y;
    for (let x = 0; x < w; x++) out[y * w + x] = (tmp[up * w + x] + tmp[y * w + x] + tmp[dn * w + x]) / 3;
  }
  return out;
}

/** Noise level (standard deviation) of a mostly-dark difference image, from its median absolute value. */
export function noiseSigma(diff: Float32Array): number {
  const step = Math.max(1, Math.floor(diff.length / 200_000));
  const sample = new Float32Array(Math.ceil(diff.length / step));
  let n = 0;
  for (let i = 0; i < diff.length; i += step) sample[n++] = Math.abs(diff[i]);
  const s = sample.subarray(0, n).sort();
  return 1.4826 * (s[Math.floor(n / 2)] ?? 0);
}

/**
 * Lit lights of one pass: peaks of the (on - off) difference that stand clear of the noise and of
 * their surroundings. Working from peaks rather than connected regions keeps two blooming lights
 * apart, and the threshold follows the frame's noise, so dim lights far away are found next to
 * bright ones close by.
 */
export function findBlobs(on: GrayImage, off: GrayImage, opts: DecodeOptions = {}): Blob[] {
  const { width: w, height: h } = on;
  const n = w * h;
  const diff = new Float32Array(n);
  for (let i = 0; i < n; i++) diff[i] = on.data[i] - off.data[i];
  const sm = blur3(diff, w, h);
  let max = 0;
  for (let i = 0; i < n; i++) if (sm[i] > max) max = sm[i];
  const thr = Math.max(opts.thresholdFloor ?? 3, (opts.noiseFactor ?? 6) * noiseSigma(sm), (opts.thresholdFraction ?? 0.03) * max);
  const R = opts.radius ?? 2;
  const minSep = opts.minSeparation ?? 2;
  const minArea = opts.minArea ?? 1;
  // Ring of samples 4 px out: a light is a point, a change in exposure or a lit window is not.
  const ring = [
    [4, 0],
    [-4, 0],
    [0, 4],
    [0, -4],
    [3, 3],
    [-3, 3],
    [3, -3],
    [-3, -3],
  ];

  const peaks: number[] = [];
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const v = sm[i];
      if (v < thr) continue;
      let isPeak = true;
      for (let dy = -1; dy <= 1 && isPeak; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const q = i + dy * w + dx;
          // Ties go to the earlier pixel, so a flat top gives one peak.
          if (sm[q] > v || (sm[q] === v && q < i)) {
            isPeak = false;
            break;
          }
        }
      }
      if (!isPeak) continue;
      const around: number[] = [];
      for (const [dx, dy] of ring) {
        const xx = Math.min(w - 1, Math.max(0, x + dx));
        const yy = Math.min(h - 1, Math.max(0, y + dy));
        around.push(sm[yy * w + xx]);
      }
      around.sort((a, b) => a - b);
      const surround = (around[3] + around[4]) / 2;
      if (v - surround < Math.max(thr, 0.35 * v)) continue;
      peaks.push(i);
    }
  }
  peaks.sort((a, b) => sm[b] - sm[a]);

  const taken = new Uint8Array(n);
  const blobs: Blob[] = [];
  for (const p of peaks) {
    if (taken[p]) continue;
    const px = p % w;
    const py = (p - px) / w;
    for (let y = Math.max(0, py - minSep); y <= Math.min(h - 1, py + minSep); y++) {
      for (let x = Math.max(0, px - minSep); x <= Math.min(w - 1, px + minSep); x++) taken[y * w + x] = 1;
    }
    const pixels: number[] = [];
    let sw = 0;
    let sx = 0;
    let sy = 0;
    let area = 0;
    for (let y = Math.max(0, py - R); y <= Math.min(h - 1, py + R); y++) {
      for (let x = Math.max(0, px - R); x <= Math.min(w - 1, px + R); x++) {
        const q = y * w + x;
        if (sm[q] < 0.5 * thr && q !== p) continue;
        pixels.push(q);
        const v = Math.max(0, diff[q]);
        sw += v;
        sx += v * x;
        sy += v * y;
        if (sm[q] >= thr) area++;
      }
    }
    if (area < minArea || sw <= 0) continue;
    const ringPx: number[] = [];
    const D = R + 2;
    for (let d = -D; d <= D; d++) {
      for (const [x, y] of [
        [px + d, py - D],
        [px + d, py + D],
        [px - D, py + d],
        [px + D, py + d],
      ]) {
        if (x >= 0 && x < w && y >= 0 && y < h && (Math.abs(d) < D || y === py - D || y === py + D)) ringPx.push(y * w + x);
      }
    }
    blobs.push({ x: sx / sw, y: sy / sw, area, strength: sw, pixels: Int32Array.from(pixels), ring: Int32Array.from(new Set(ringPx)) });
  }
  return blobs;
}

export interface DecodedLed {
  index: number;
  x: number;
  y: number;
  strength: number;
  confidence: number;
}

export interface PassResult {
  leds: DecodedLed[];
  /** Lit spots that did not decode to a light. */
  rejected: number;
  /** Lit spots found before decoding. */
  candidates: number;
  /** Bounding box of every lit spot, in image pixels (null if none). */
  bounds: { x: number; y: number; width: number; height: number } | null;
}

export function decodePass(plan: ScanPlan, frames: PassFrames, opts: DecodeOptions = {}): PassResult {
  const blobs = findBlobs(frames.on, frames.off, opts);
  const minConf = opts.minBitConfidence ?? 0.3;
  const maxMismatch = opts.maxMismatch ?? 0.6;
  const byIndex = new Map<number, DecodedLed>();
  let rejected = 0;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const b of blobs) {
    x0 = Math.min(x0, b.x);
    y0 = Math.min(y0, b.y);
    x1 = Math.max(x1, b.x);
    y1 = Math.max(y1, b.y);
    // Each frame's light minus its local background, so exposure changes cancel out.
    const ringVals = new Float32Array(b.ring.length);
    const level = (im: GrayImage) => {
      for (let i = 0; i < b.ring.length; i++) ringVals[i] = im.data[b.ring[i]];
      ringVals.sort();
      const bg = ringVals.length ? ringVals[ringVals.length >> 1] : 0;
      let s = 0;
      for (const p of b.pixels) s += im.data[p] - bg;
      return s;
    };
    const on = level(frames.on);
    const off = level(frames.off);
    const base = on - off;
    const both = on + off;
    if (base <= 0) {
      rejected++;
      continue;
    }
    let word = 0;
    let minMargin = Infinity;
    let mismatch = 0;
    for (let bit = 0; bit < plan.totalBits; bit++) {
      const pos = level(frames.bits[bit].pos);
      const neg = level(frames.bits[bit].neg);
      const d = pos - neg;
      const sum = pos + neg;
      if (d > 0) word |= 1 << bit;
      minMargin = Math.min(minMargin, Math.abs(d) / base);
      mismatch += Math.abs(sum - both) / base;
    }
    mismatch /= plan.totalBits;
    const k = decodeWord(word, plan.bits);
    if (k === null || minMargin < minConf || mismatch > maxMismatch) {
      rejected++;
      continue;
    }
    const index = k * plan.passes + frames.pass;
    if (index >= plan.ledCount) {
      rejected++;
      continue;
    }
    const led: DecodedLed = { index, x: b.x, y: b.y, strength: b.strength, confidence: minMargin };
    const prev = byIndex.get(index);
    if (!prev || prev.strength < led.strength) byIndex.set(index, led);
    if (prev) rejected++;
  }
  const bounds = blobs.length ? { x: Math.floor(x0), y: Math.floor(y0), width: Math.ceil(x1 - x0) + 1, height: Math.ceil(y1 - y0) + 1 } : null;
  return { leds: [...byIndex.values()], rejected, candidates: blobs.length, bounds };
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
  const outliers = stripOutliers(found, strips, outlierFactor);
  for (const o of outliers) found.delete(o);
  const { points, estimated } = fillStrips(found, strips);
  return { points, seen: points.length - estimated.length, estimated, outliers, rejectedBlobs };
}

type Pos = { x: number; y: number };

/** Longest run of lights, all close to each other but far from the rest of their strip, that counts as stray. */
const MAX_STRAY_RUN = 3;

/**
 * Stray points: up to MAX_STRAY_RUN lights in a row (by index) that sit far from the strip on both
 * sides, relative to the strip's usual spacing. One misread is far from both its neighbours; two
 * misreads next to each other are close to each other, so a run of them is judged as a whole.
 * Only `only` are judged, if given.
 */
function stripOutliers(found: Map<number, Pos>, strips: StripRange[], factor: number, only?: Set<number>): number[] {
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
    // Lights k-1 and k are linked if they are about as far apart as their index gap says.
    const linked = steps.map((step) => step / median <= factor);
    // Split the strip into linked runs; a short run linked to nothing on either side is stray.
    let first = 0;
    for (let k = 1; k <= idx.length; k++) {
      if (k < idx.length && linked[k - 1]) continue;
      const run = idx.slice(first, k);
      if (run.length <= MAX_STRAY_RUN && run.length < idx.length / 2) outliers.push(...run.filter((i) => !only || only.has(i)));
      first = k;
    }
  }
  return outliers;
}

/** Every LED of every strip: found ones as they are, the rest interpolated and marked estimated. */
function fillStrips(found: Map<number, Pos>, strips: StripRange[]): { points: MapPoint[]; estimated: number[] } {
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
  return { points, estimated };
}

function interpolate(i: number, seen: number[], found: Map<number, Pos>, s: StripRange) {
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

export interface MergeResult extends ScanResult {
  /** Lights placed from the new scan that the map had only estimated. */
  added: number[];
  /** Lights seen in both, which line the scans up. */
  common: number;
}

/** Fewest lights seen from both spots for a merge. */
export const MIN_COMMON_LIGHTS = 8;

/**
 * Add a scan taken from another spot to an existing map. The map's photo and points stay as they
 * are; lights the map only estimated, but which the new scan saw, are placed on the map's photo.
 *
 * No image matching is needed: a light seen in both scans is the same light, so those lights pair
 * the two views up. Each newly seen light is carried over from the shared lights on either side
 * of it along its strip (see carryOver). Throws if too few lights were seen from both spots.
 */
export function mergeScan(base: MapPoint[], leds: DecodedLed[], width: number, height: number, strips: StripRange[], outlierFactor = 6): MergeResult {
  const known = new Map<number, Pos>();
  for (const p of base) if (!p.estimated) known.set(p.index, { x: p.x, y: p.y });
  // The new scan on its own first, so stray readings in it do not pair anything up.
  const fresh = new Map<number, Pos>();
  for (const l of leds) fresh.set(l.index, { x: l.x / width, y: l.y / height });
  const freshOutliers = stripOutliers(fresh, strips, outlierFactor);
  for (const o of freshOutliers) fresh.delete(o);

  const pairs: Pair[] = [...fresh].filter(([i]) => known.has(i)).map(([i, from]) => ({ index: i, from, to: known.get(i)! }));
  if (pairs.length < MIN_COMMON_LIGHTS) {
    throw new Error(`Only ${pairs.length} lights were seen from both spots, too few to line the scans up. Keep more of the lights from the first scan in view.`);
  }
  const found = new Map(known);
  const added = new Set<number>();
  for (const [i, p] of fresh) {
    if (known.has(i)) continue;
    const strip = strips.find((s) => i >= s.start && i < s.start + s.count);
    if (!strip) continue;
    const onStrip = (j: number) => j >= strip.start && j < strip.start + strip.count;
    const q = carryOver(
      i,
      p,
      pairs.filter((pr) => onStrip(pr.index)),
      [...known.keys()].filter(onStrip),
    );
    if (q) {
      found.set(i, q);
      added.add(i);
    }
  }
  // A carried-over light far from its neighbours on the strip is dropped again.
  const outliers = stripOutliers(found, strips, outlierFactor, added);
  for (const o of outliers) {
    found.delete(o);
    added.delete(o);
  }
  const { points, estimated } = fillStrips(found, strips);
  return {
    points,
    seen: points.length - estimated.length,
    estimated,
    outliers: [...freshOutliers, ...outliers],
    rejectedBlobs: 0,
    added: [...added].sort((a, b) => a - b),
    common: pairs.length,
  };
}

/** A light seen from both spots: where it is in the new view, and on the map. */
type Pair = { index: number; from: Pos; to: Pos };

/** Shared lights fitted at the end of a strip, where there is a shared light on one side only. */
const END_FIT_LIGHTS = 4;

/**
 * Position of light `i` (at `p` in the new view) on the map, from the shared lights on its own
 * strip (`pairs`). Between the nearest shared light on each side, the run's shape in the new view
 * is moved, turned and scaled so those two land where the map has them.
 *
 * Shared lights are picked along the strip, not by distance in the picture. The lights a first
 * scan misses are mostly on edges that run toward the camera (a porch roof's sides), and in the
 * picture those sit among lights at other depths: a fit to the nearest lights in the picture
 * mixes depths and scatters the run. Along the strip, the two ends of the run are where it
 * really starts and ends, so a straight run lands as a straight line between them, as squeezed
 * as the first photo shows it, and a bend keeps its shape.
 *
 * The two ends must be the lights the map has on either side (`known`, the strip's lights placed
 * on the map), seen from the new spot too. If the new scan missed one of those, the light stays
 * estimated between them: pinning to shared lights further out would skip over lights the map
 * already places. Past the map's last light on a strip, the run is fitted to the few shared
 * lights nearest the end.
 */
function carryOver(i: number, p: Pos, pairs: Pair[], known: number[]): Pos | null {
  let lo = -1;
  let hi = -1;
  for (const j of known) {
    if (j < i && j > lo) lo = j;
    if (j > i && (hi < 0 || j < hi)) hi = j;
  }
  const pinLo = pairs.find((pr) => pr.index === lo);
  const pinHi = pairs.find((pr) => pr.index === hi);
  if (lo >= 0 && hi >= 0) return pinLo && pinHi ? clampPos(similarity([pinLo, pinHi])(p)) : null;
  if (!pinLo && !pinHi) return null;
  const side = pairs
    .filter((pr) => (pinLo ? pr.index < i : pr.index > i))
    .sort((a, b) => Math.abs(a.index - i) - Math.abs(b.index - i))
    .slice(0, END_FIT_LIGHTS);
  return side.length >= 2 ? clampPos(similarity(side)(p)) : null;
}

/** The move, turn and uniform scale that best takes each pair's `from` to its `to` (least squares). */
function similarity(pairs: Pair[]): (p: Pos) => Pos {
  let fx = 0, fy = 0, tx = 0, ty = 0;
  for (const n of pairs) {
    fx += n.from.x; fy += n.from.y; tx += n.to.x; ty += n.to.y;
  }
  fx /= pairs.length; fy /= pairs.length; tx /= pairs.length; ty /= pairs.length;
  let tr = 0, num1 = 0, num2 = 0;
  for (const n of pairs) {
    const ax = n.from.x - fx, ay = n.from.y - fy, bx = n.to.x - tx, by = n.to.y - ty;
    tr += ax * ax + ay * ay;
    num1 += ax * bx + ay * by;
    num2 += ax * by - ay * bx;
  }
  // [[a, -b], [b, a]]; lights seen at one spot in the new view just move.
  const a = tr > 0 ? num1 / tr : 1;
  const b = tr > 0 ? num2 / tr : 0;
  return (p) => ({ x: tx + a * (p.x - fx) - b * (p.y - fy), y: ty + b * (p.x - fx) + a * (p.y - fy) });
}

const clampPos = (p: Pos): Pos => ({ x: clamp01(p.x), y: clamp01(p.y) });

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

// ---------- alignment ----------

/** Downscale by 2 (box filter). */
function half(im: GrayImage): GrayImage {
  const w = im.width >> 1;
  const h = im.height >> 1;
  const data = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const r0 = 2 * y * im.width;
    const r1 = r0 + im.width;
    for (let x = 0; x < w; x++) data[y * w + x] = (im.data[r0 + 2 * x] + im.data[r0 + 2 * x + 1] + im.data[r1 + 2 * x] + im.data[r1 + 2 * x + 1]) / 4;
  }
  return { width: w, height: h, data };
}

/** Edge strength, scaled so its 95th percentile is 1: comparable between frames of different brightness. */
function edges(im: GrayImage): GrayImage {
  const { width: w, height: h } = im;
  const g = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      g[i] = Math.abs(im.data[i + 1] - im.data[i - 1]) + Math.abs(im.data[i + w] - im.data[i - w]);
    }
  }
  const step = Math.max(1, Math.floor(g.length / 50_000));
  const sample: number[] = [];
  for (let i = 0; i < g.length; i += step) sample.push(g[i]);
  sample.sort((a, b) => a - b);
  const p95 = sample[Math.floor(sample.length * 0.95)] || 1;
  for (let i = 0; i < g.length; i++) g[i] = Math.min(1, g[i] / p95);
  return { width: w, height: h, data: g };
}

/** Mean |a - b| over the overlap when b is moved by (dx, dy), skipping a margin. */
function mismatchAt(a: GrayImage, b: GrayImage, dx: number, dy: number, margin: number): number {
  const { width: w, height: h } = a;
  const x0 = Math.max(margin, margin - dx);
  const x1 = Math.min(w - margin, w - margin - dx);
  const y0 = Math.max(margin, margin - dy);
  const y1 = Math.min(h - margin, h - margin - dy);
  if (x1 <= x0 || y1 <= y0) return Infinity;
  let s = 0;
  for (let y = y0; y < y1; y++) {
    const ra = y * w;
    const rb = (y + dy) * w + dx;
    for (let x = x0; x < x1; x++) s += Math.abs(a.data[ra + x] - b.data[rb + x]);
  }
  return s / ((x1 - x0) * (y1 - y0));
}

export interface Shift {
  dx: number;
  dy: number;
}

/** Where a pixel of the reference is in another frame: x' = a x + b y + c, y' = d x + e y + f. */
export interface Warp {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
}

const translation = (dx: number, dy: number): Warp => ({ a: 1, b: 0, c: dx, d: 0, e: 1, f: dy });

function cropImage(im: GrayImage, x: number, y: number, w: number, h: number): GrayImage {
  const data = new Float32Array(w * h);
  for (let r = 0; r < h; r++) data.set(im.data.subarray((y + r) * im.width + x, (y + r) * im.width + x + w), r * w);
  return { width: w, height: h, data };
}

/** Sub-pixel offset of a minimum from three samples around it. */
const parabola = (l: number, c: number, r: number) => {
  const den = l - 2 * c + r;
  return den > 0 && Number.isFinite(den) ? Math.max(-0.5, Math.min(0.5, (l - r) / (2 * den))) : 0;
};

/**
 * Lines frames up with a reference frame (the background photo). Phones drift on a fence post,
 * and video stabilization shifts and slightly turns the picture, by more than the gap between
 * two lights; the first real scan moved 13 px within one pass.
 *
 * A coarse-to-fine search over the house's edges gives the overall shift; a grid of tiles then
 * gives local shifts to sub-pixel precision, and an affine fit through them handles turning and
 * zoom.
 */
export class Aligner {
  private ref: GrayImage[];
  private refEdges: GrayImage[];
  private tiles: Array<{ x: number; y: number; w: number; h: number; edges: GrayImage }>;
  private maxShift: number;
  constructor(ref: GrayImage, maxShift = 64, grid = 5) {
    this.maxShift = maxShift;
    this.ref = [ref];
    while (this.ref[this.ref.length - 1].width > 160 && this.ref.length < 5) this.ref.push(half(this.ref[this.ref.length - 1]));
    this.refEdges = this.ref.map(edges);
    // Tiles with enough edges to match on (not sky).
    const e = this.refEdges[0];
    const tw = Math.floor(ref.width / grid);
    const th = Math.floor(ref.height / grid);
    const all = [];
    for (let gy = 0; gy < grid; gy++) {
      for (let gx = 0; gx < grid; gx++) {
        const t = { x: gx * tw, y: gy * th, w: tw, h: th, edges: cropImage(e, gx * tw, gy * th, tw, th) };
        let sum = 0;
        for (const v of t.edges.data) sum += v;
        all.push({ t, energy: sum / t.edges.data.length });
      }
    }
    const top = Math.max(...all.map((a) => a.energy));
    this.tiles = all.filter((a) => a.energy > 0.2 * top).map((a) => a.t);
  }

  /** Overall integer shift, coarse to fine. */
  shift(im: GrayImage): Shift {
    const pyr = [im];
    while (pyr.length < this.ref.length) pyr.push(half(pyr[pyr.length - 1]));
    let dx = 0;
    let dy = 0;
    for (let level = this.ref.length - 1; level >= 0; level--) {
      const a = this.refEdges[level];
      const b = edges(pyr[level]);
      const scale = 2 ** level;
      const r = level === this.ref.length - 1 ? Math.ceil(this.maxShift / scale) : 2;
      const margin = Math.ceil(this.maxShift / scale) + 2;
      let best = Infinity;
      let bx = dx;
      let by = dy;
      for (let sy = dy - r; sy <= dy + r; sy++) {
        for (let sx = dx - r; sx <= dx + r; sx++) {
          const m = mismatchAt(a, b, sx, sy, margin);
          if (m < best) {
            best = m;
            bx = sx;
            by = sy;
          }
        }
      }
      if (level === 0) {
        // Nothing to match on (sky, or a scene that is only lights): a shift found in noise is
        // no better than none.
        const still = mismatchAt(a, b, 0, 0, margin);
        if (best > 0.97 * still) return { dx: 0, dy: 0 };
      }
      dx = level > 0 ? bx * 2 : bx;
      dy = level > 0 ? by * 2 : by;
    }
    return { dx, dy };
  }

  /** Where each reference pixel is in `im`. */
  warp(im: GrayImage): Warp {
    const g = this.shift(im);
    const e = edges(im);
    const R = 3;
    const pts: Array<{ x: number; y: number; u: number; v: number }> = [];
    for (const t of this.tiles) {
      // Search window in `im` around the tile, moved by the overall shift.
      const x0 = t.x + g.dx - R - 1;
      const y0 = t.y + g.dy - R - 1;
      if (x0 < 0 || y0 < 0 || x0 + t.w + 2 * R + 2 > im.width || y0 + t.h + 2 * R + 2 > im.height) continue;
      const scores: number[][] = [];
      let best = Infinity;
      let bi = 0;
      let bj = 0;
      for (let j = -R - 1; j <= R + 1; j++) {
        const row: number[] = [];
        for (let i = -R - 1; i <= R + 1; i++) {
          let s = 0;
          for (let y = 0; y < t.h; y += 2) {
            const ra = y * t.w;
            const rb = (t.y + g.dy + j + y) * im.width + t.x + g.dx + i;
            for (let x = 0; x < t.w; x += 2) s += Math.abs(t.edges.data[ra + x] - e.data[rb + x]);
          }
          row.push(s);
          if (Math.abs(i) <= R && Math.abs(j) <= R && s < best) {
            best = s;
            bi = i;
            bj = j;
          }
        }
        scores.push(row);
      }
      const at = (i: number, j: number) => scores[j + R + 1][i + R + 1];
      // Skip tiles whose best match is not clearly better than the rest (nothing to match on).
      const flat = scores.flat();
      const mean = flat.reduce((x, y) => x + y, 0) / flat.length;
      if (best > 0.9 * mean) continue;
      const u = g.dx + bi + parabola(at(bi - 1, bj), at(bi, bj), at(bi + 1, bj));
      const v = g.dy + bj + parabola(at(bi, bj - 1), at(bi, bj), at(bi, bj + 1));
      pts.push({ x: t.x + t.w / 2, y: t.y + t.h / 2, u, v });
    }
    return fitWarp(pts) ?? translation(g.dx, g.dy);
  }
}

/** Least-squares affine fit of reference points (x, y) moved by (u, v), dropping tiles that disagree. */
function fitWarp(pts: Array<{ x: number; y: number; u: number; v: number }>): Warp | null {
  let use = pts;
  let w: Warp | null = null;
  for (let iter = 0; iter < 3; iter++) {
    if (use.length < 4) break;
    const solve = (val: (p: (typeof use)[number]) => number) => {
      // Normal equations for val = p0 x + p1 y + p2.
      let sxx = 0, sxy = 0, sx = 0, syy = 0, sy = 0, n = 0, bx = 0, by = 0, b1 = 0;
      for (const p of use) {
        const t = val(p);
        sxx += p.x * p.x; sxy += p.x * p.y; sx += p.x; syy += p.y * p.y; sy += p.y; n++;
        bx += p.x * t; by += p.y * t; b1 += t;
      }
      const m = [
        [sxx, sxy, sx],
        [sxy, syy, sy],
        [sx, sy, n],
      ];
      const det = (q: number[][]) =>
        q[0][0] * (q[1][1] * q[2][2] - q[1][2] * q[2][1]) - q[0][1] * (q[1][0] * q[2][2] - q[1][2] * q[2][0]) + q[0][2] * (q[1][0] * q[2][1] - q[1][1] * q[2][0]);
      const D = det(m);
      if (Math.abs(D) < 1e-9) return null;
      const col = (k: number) => m.map((r, i) => r.map((c, j) => (j === k ? [bx, by, b1][i] : c)));
      return [det(col(0)) / D, det(col(1)) / D, det(col(2)) / D];
    };
    const px = solve((p) => p.x + p.u);
    const py = solve((p) => p.y + p.v);
    if (!px || !py) break;
    w = { a: px[0], b: px[1], c: px[2], d: py[0], e: py[1], f: py[2] };
    const res = use.map((p) => Math.hypot(w!.a * p.x + w!.b * p.y + w!.c - p.x - p.u, w!.d * p.x + w!.e * p.y + w!.f - p.y - p.v));
    const keep = use.filter((_, i) => res[i] <= 1.5);
    if (keep.length === use.length) break;
    use = keep;
  }
  return w;
}

/** `im` resampled so it lines up with the reference (bilinear); outside the frame repeats the border. */
export function applyWarp(im: GrayImage, w: Warp): GrayImage {
  const { width: W, height: H } = im;
  const out = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let sx = w.a * x + w.b * y + w.c;
      let sy = w.d * x + w.e * y + w.f;
      sx = Math.min(W - 1.001, Math.max(0, sx));
      sy = Math.min(H - 1.001, Math.max(0, sy));
      const x0 = sx | 0;
      const y0 = sy | 0;
      const fx = sx - x0;
      const fy = sy - y0;
      const i = y0 * W + x0;
      const top = im.data[i] + (im.data[i + 1] - im.data[i]) * fx;
      const bot = im.data[i + W] + (im.data[i + W + 1] - im.data[i + W]) * fx;
      out[y * W + x] = top + (bot - top) * fy;
    }
  }
  return { width: W, height: H, data: out };
}

/** Overall shift of `im` against `ref` (see Aligner). */
export function findShift(ref: GrayImage, im: GrayImage, maxShift = 64): Shift {
  return new Aligner(ref, maxShift).shift(im);
}

/** `im` moved back by an integer `shift`. */
export function applyShift(im: GrayImage, shift: Shift): GrayImage {
  return applyWarp(im, translation(shift.dx, shift.dy));
}

// ---------- camera timing ----------

/**
 * How much brighter `im` is than `base`: the sum of per-pixel differences above `floor`.
 * Used to see when a change in the lights has reached the camera.
 */
export function brightening(im: GrayImage, base: GrayImage, floor = 16): number {
  let s = 0;
  for (let i = 0; i < im.data.length; i++) {
    const d = im.data[i] - base.data[i] - floor;
    if (d > 0) s += d;
  }
  return s;
}

export interface TimedScore {
  /** ms since the change was requested; the first sample is taken just before (t = 0). */
  t: number;
  score: number;
}

/**
 * When a change in the lights (dark to lit if `rising`, else lit to dark) had fully reached the
 * camera, from `brightening` scores sampled before and after asking for it. Phones deliver video
 * late, more so in the dark, so a fixed wait reads frames that still show the previous pattern.
 * Returns null if the scores never changed clearly, i.e. the camera cannot see the lights.
 */
export function settleTime(samples: TimedScore[], rising: boolean, minChange = 500): number | null {
  if (samples.length < 4) return null;
  const head = samples[0].score;
  // The settled level: median of the last third, so one bright or dark frame does not move it.
  const late = samples
    .slice(-Math.max(3, Math.floor(samples.length / 3)))
    .map((s) => s.score)
    .sort((a, b) => a - b);
  const tail = late[late.length >> 1];
  const change = rising ? tail - head : head - tail;
  if (change < Math.max(minChange, rising ? head : tail)) return null;
  // Halfway: when the change arrived. Frame-to-frame brightness jitter rarely crosses it again.
  const target = (head + tail) / 2;
  let last = 0;
  samples.forEach((s, i) => {
    if (rising ? s.score < target : s.score > target) last = i;
  });
  return samples[Math.min(samples.length - 1, last + 1)].t;
}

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
