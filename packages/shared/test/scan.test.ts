import { describe, expect, it } from 'vitest';
import {
  assembleMap,
  codeWord,
  decodePass,
  gray,
  ledLit,
  makeRand,
  makeScanPlan,
  renderScanFrame,
  sampleHousePositions,
  ungray,
  type DecodedLed,
  type PassFrames,
  type ScanPlan,
  type SynthScene,
} from '../src/index.ts';

function capture(scene: SynthScene, plan: ScanPlan, seed = 7): PassFrames[] {
  const rand = makeRand(seed);
  const passes: PassFrames[] = [];
  let i = 0;
  for (let pass = 0; pass < plan.passes; pass++) {
    const f = plan.frames;
    const off = renderScanFrame(scene, plan, f[i++], rand);
    const on = renderScanFrame(scene, plan, f[i++], rand);
    const bits = [];
    for (let b = 0; b < plan.totalBits; b++) {
      const pos = renderScanFrame(scene, plan, f[i++], rand);
      const neg = renderScanFrame(scene, plan, f[i++], rand);
      bits.push({ pos, neg });
    }
    passes.push({ pass, off, on, bits });
  }
  return passes;
}

function decodeAll(scene: SynthScene, plan: ScanPlan) {
  const leds: DecodedLed[] = [];
  let rejected = 0;
  for (const pf of capture(scene, plan)) {
    const r = decodePass(plan, pf);
    leds.push(...r.leds);
    rejected += r.rejected;
  }
  return { leds, rejected };
}

describe('gray code', () => {
  it('round-trips', () => {
    for (let n = 0; n < 1024; n++) expect(ungray(gray(n))).toBe(n);
  });
  it('adjacent codes differ in one bit', () => {
    for (let n = 1; n < 256; n++) {
      const x = gray(n) ^ gray(n - 1);
      expect(x & (x - 1)).toBe(0);
    }
  });
  it('code words have even parity', () => {
    for (let k = 0; k < 256; k++) {
      let c = 0;
      for (let w = codeWord(k, 8); w; w &= w - 1) c++;
      expect(c % 2).toBe(0);
    }
  });
});

describe('makeScanPlan', () => {
  it('sizes the plan for the owner controller (829 LEDs)', () => {
    const plan = makeScanPlan(829, 4);
    expect(plan.bits).toBe(8);
    expect(plan.frames).toHaveLength(4 * (2 + 2 * 9));
  });
  it('lights only one pass at a time, and each bit frame is the inverse of its pair', () => {
    const plan = makeScanPlan(100, 4);
    const posFrame = plan.frames.find((f) => f.kind === 'bit' && f.pass === 1 && f.bit === 2 && !f.inverse)!;
    const negFrame = plan.frames.find((f) => f.kind === 'bit' && f.pass === 1 && f.bit === 2 && f.inverse)!;
    for (let i = 0; i < 100; i++) {
      if (i % 4 !== 1) {
        expect(ledLit(plan, posFrame, i)).toBe(false);
        expect(ledLit(plan, negFrame, i)).toBe(false);
      } else {
        expect(ledLit(plan, posFrame, i)).toBe(!ledLit(plan, negFrame, i));
      }
    }
  });
});

describe('decode', () => {
  const W = 480;
  const H = 240;
  const counts = [120, 90];
  const truth = sampleHousePositions(counts, W, H);
  const strips = [
    { start: 0, count: 120 },
    { start: 120, count: 90 },
  ];

  it('recovers every visible LED position from synthetic frames with exposure jitter and noise', () => {
    const plan = makeScanPlan(210, 4);
    const scene: SynthScene = { width: W, height: H, positions: truth, gainJitter: 0.35, noise: 4 };
    const { leds } = decodeAll(scene, plan);
    expect(leds.length).toBeGreaterThanOrEqual(205);
    for (const l of leds) {
      const t = truth[l.index];
      expect(Math.hypot(l.x - t.x, l.y - t.y)).toBeLessThan(1.5);
    }
  });

  it('estimates hidden LEDs between seen neighbours and flags them', () => {
    const plan = makeScanPlan(210, 4);
    const hidden = new Set([150, 151, 152, 153, 154]);
    const scene: SynthScene = { width: W, height: H, positions: truth.map((p, i) => (hidden.has(i) ? null : p)) };
    const { leds, rejected } = decodeAll(scene, plan);
    const map = assembleMap(leds, W, H, strips, rejected);
    expect(map.points).toHaveLength(210);
    for (const h of hidden) expect(map.estimated).toContain(h);
    const p = map.points.find((x) => x.index === 152)!;
    expect(p.estimated).toBe(true);
    // Interpolated point lies close to where the LED really is (straight run between neighbours).
    expect(Math.hypot(p.x * W - truth[152].x, p.y * H - truth[152].y)).toBeLessThan(6);
  });

  it('drops a reflection that decodes to the wrong place', () => {
    const plan = makeScanPlan(210, 4);
    const scene: SynthScene = { width: W, height: H, positions: truth };
    const { leds } = decodeAll(scene, plan);
    const bad = leds.find((l) => l.index === 60)!;
    bad.x = 5;
    bad.y = 230;
    const map = assembleMap(leds, W, H, strips);
    expect(map.outliers).toContain(60);
    expect(map.points.find((x) => x.index === 60)!.estimated).toBe(true);
  });

  it('normalises coordinates to 0..1', () => {
    const plan = makeScanPlan(210, 4);
    const { leds } = decodeAll({ width: W, height: H, positions: truth }, plan);
    const map = assembleMap(leds, W, H, strips);
    for (const p of map.points) {
      expect(p.x).toBeGreaterThanOrEqual(0);
      expect(p.x).toBeLessThanOrEqual(1);
      expect(p.y).toBeGreaterThanOrEqual(0);
      expect(p.y).toBeLessThanOrEqual(1);
    }
  });
});
