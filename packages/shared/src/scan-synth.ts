// Synthetic camera frames for testing the scan decoder (and for the mock controller's fake
// camera). Each lit LED is a Gaussian glow at its true position; every frame gets its own
// exposure gain and sensor noise, like a phone camera that auto-adjusts.

import { frameRGB, type GrayImage, type ScanFrame, type ScanPlan } from './scan.ts';

export interface SynthScene {
  width: number;
  height: number;
  /** True LED positions in pixels; null = hidden from the camera. */
  positions: Array<{ x: number; y: number } | null>;
  /** Glow radius in pixels (sigma). */
  sigma?: number;
  /** Peak brightness of a lit LED before gain. */
  peak?: number;
  /** Ambient background level. */
  ambient?: number;
  /** Max relative exposure change between frames, e.g. 0.3 = +-30 %. */
  gainJitter?: number;
  noise?: number;
  seed?: number;
  /** Per-LED brightness multiplier (far or dim lights), default 1. */
  brightness?: number[];
  /** Bright static areas (a lit window, an open garage) that change with exposure like the rest. */
  glare?: Array<{ x: number; y: number; width: number; height: number; level: number }>;
  /** Areas that flicker from frame to frame (a light banding on a phone camera). */
  flicker?: Array<{ x: number; y: number; width: number; height: number; level: number; amplitude: number }>;
}

function rng(seed: number) {
  let a = seed >>> 0 || 1;
  return () => {
    a ^= a << 13;
    a ^= a >>> 17;
    a ^= a << 5;
    return ((a >>> 0) % 1_000_000) / 1_000_000;
  };
}

export function renderLit(scene: SynthScene, lit: (index: number) => boolean, rand: () => number): GrayImage {
  const { width: w, height: h } = scene;
  const sigma = scene.sigma ?? 1.6;
  const peak = scene.peak ?? 180;
  const ambient = scene.ambient ?? 12;
  const gain = 1 + (rand() * 2 - 1) * (scene.gainJitter ?? 0.3);
  const noise = scene.noise ?? 3;
  const data = new Float32Array(w * h);
  for (let i = 0; i < data.length; i++) data[i] = ambient;
  for (const g of scene.glare ?? []) {
    for (let y = Math.max(0, g.y); y < Math.min(h, g.y + g.height); y++) {
      for (let x = Math.max(0, g.x); x < Math.min(w, g.x + g.width); x++) data[y * w + x] += g.level;
    }
  }
  const r = Math.ceil(sigma * 3);
  scene.positions.forEach((p, i) => {
    if (!p || !lit(i)) return;
    const k = peak * (scene.brightness?.[i] ?? 1);
    const x0 = Math.round(p.x);
    const y0 = Math.round(p.y);
    for (let y = Math.max(0, y0 - r); y <= Math.min(h - 1, y0 + r); y++) {
      for (let x = Math.max(0, x0 - r); x <= Math.min(w - 1, x0 + r); x++) {
        const d2 = (x - p.x) ** 2 + (y - p.y) ** 2;
        data[y * w + x] += k * Math.exp(-d2 / (2 * sigma * sigma));
      }
    }
  });
  for (let i = 0; i < data.length; i++) {
    data[i] = Math.min(255, Math.max(0, data[i] * gain + (rand() * 2 - 1) * noise));
  }
  for (const f of scene.flicker ?? []) {
    const phase = rand() * 50;
    for (let y = Math.max(0, f.y); y < Math.min(h, f.y + f.height); y++) {
      for (let x = Math.max(0, f.x); x < Math.min(w, f.x + f.width); x++) {
        const v = f.level + (rand() * 2 - 1) * f.amplitude + 0.75 * f.amplitude * Math.sin((y + phase) / 3);
        data[y * w + x] = Math.min(255, Math.max(0, v));
      }
    }
  }
  return { width: w, height: h, data };
}

/** Render the camera's view of one scan frame. */
export function renderScanFrame(scene: SynthScene, plan: ScanPlan, frame: ScanFrame, rand: () => number): GrayImage {
  const rgb = frameRGB(plan, frame, 255);
  return renderLit(scene, (i) => rgb[i * 3] > 0, rand);
}

export function makeRand(seed = 1) {
  return rng(seed);
}

/** A two-roofline house outline with peaks, as LED positions in pixels. */
export function sampleHousePositions(counts: number[], width: number, height: number): Array<{ x: number; y: number }> {
  const outlines = [
    // lower (LED 0..)
    [
      [5, 60],
      [16, 46],
      [27, 60],
      [60, 60],
      [71, 48],
      [82, 60],
      [95, 60],
    ],
    // upper
    [
      [24, 26],
      [35, 10],
      [46, 26],
      [54, 26],
      [67, 6],
      [80, 26],
    ],
  ];
  const out: Array<{ x: number; y: number }> = [];
  counts.forEach((n, r) => {
    const pts = outlines[r % outlines.length].map(([x, y]) => [(x / 100) * width, (y / 100) * height] as [number, number]);
    for (const p of along(pts, n)) out.push({ x: p[0], y: p[1] });
  });
  return out;
}

export function along(pts: Array<[number, number]>, n: number): Array<[number, number]> {
  const lens: number[] = [];
  let total = 0;
  for (let i = 1; i < pts.length; i++) {
    const l = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    lens.push(l);
    total += l;
  }
  const out: Array<[number, number]> = [];
  for (let k = 0; k < n; k++) {
    let d = n === 1 ? 0 : (total * k) / (n - 1);
    let i = 0;
    while (i < lens.length - 1 && d > lens[i]) {
      d -= lens[i];
      i++;
    }
    const t = lens[i] ? Math.min(1, d / lens[i]) : 0;
    out.push([pts[i][0] + (pts[i + 1][0] - pts[i][0]) * t, pts[i][1] + (pts[i + 1][1] - pts[i][1]) * t]);
  }
  return out;
}
