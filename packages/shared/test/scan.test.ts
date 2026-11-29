import { describe, expect, it } from 'vitest';
import {
  Aligner,
  CHECK_BITS,
  MIN_COMMON_LIGHTS,
  mergeScan,
  applyWarp,
  assembleMap,
  renderLit,
  brightening,
  codeWord,
  decodeWord,
  settleTime,
  decodePass,
  gray,
  ledLit,
  makeRand,
  makeScanPlan,
  renderScanFrame,
  sampleHousePositions,
  ungray,
  type DecodedLed,
  type GrayImage,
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

function decodeAll(scene: SynthScene, plan: ScanPlan, frames = capture(scene, plan)) {
  const leds: DecodedLed[] = [];
  let rejected = 0;
  for (const pf of frames) {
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
  it('code words decode back to their slot, and any single wrong bit is caught', () => {
    for (let k = 0; k < 256; k++) {
      const w = codeWord(k, 8);
      expect(decodeWord(w, 8)).toBe(k);
      for (let b = 0; b < 8 + CHECK_BITS; b++) expect(decodeWord(w ^ (1 << b), 8)).toBeNull();
    }
  });
  it('lets few random words through', () => {
    let ok = 0;
    for (let w = 0; w < 1 << (8 + CHECK_BITS); w++) if (decodeWord(w, 8) !== null) ok++;
    expect(ok / (1 << (8 + CHECK_BITS))).toBe(1 / 8);
  });
});

describe('makeScanPlan', () => {
  it('sizes the plan for the owner controller (829 LEDs)', () => {
    const plan = makeScanPlan(829, 4);
    expect(plan.bits).toBe(8);
    expect(plan.frames).toHaveLength(4 * (2 + 2 * (8 + CHECK_BITS)));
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

describe('decode under real-world conditions', () => {
  const W = 480;
  const H = 240;
  const truth = sampleHousePositions([120, 90], W, H);
  const plan = makeScanPlan(210, 4);
  const misplaced = (leds: DecodedLed[], pos = truth) => leds.filter((l) => Math.hypot(l.x - pos[l.index].x, l.y - pos[l.index].y) > 1.5);

  it('finds dim far lights next to bright close ones', () => {
    // Every sixth light is bright; the rest are a tenth as bright, barely above the noise of a bright one.
    const brightness = truth.map((_, i) => (i % 6 === 0 ? 1 : 0.1));
    const { leds } = decodeAll({ width: W, height: H, positions: truth, brightness, noise: 3 }, plan);
    expect(leds.length).toBeGreaterThanOrEqual(200);
    expect(misplaced(leds)).toEqual([]);
  });

  it('keeps blooming neighbours apart', () => {
    const dense = sampleHousePositions([240, 180], W, H);
    const densePlan = makeScanPlan(420, 4);
    const { leds } = decodeAll({ width: W, height: H, positions: dense, sigma: 2.2 }, densePlan);
    expect(leds.length).toBeGreaterThanOrEqual(400);
    expect(misplaced(leds, dense)).toEqual([]);
  });

  it('ignores a bright window whose brightness changes with exposure', () => {
    const glare = [{ x: 200, y: 150, width: 60, height: 40, level: 150 }];
    const { leds } = decodeAll({ width: W, height: H, positions: truth, glare, gainJitter: 0.35, noise: 6 }, plan);
    expect(leds.length).toBeGreaterThanOrEqual(195);
    expect(misplaced(leds)).toEqual([]);
  });

  it('does not place lights in an area that flickers (a lit garage on a phone camera)', () => {
    const flicker = [{ x: 150, y: 100, width: 180, height: 130, level: 120, amplitude: 40 }];
    const { leds } = decodeAll({ width: W, height: H, positions: truth, flicker }, plan);
    expect(leds.length).toBeGreaterThanOrEqual(150); // the lights inside the flickering area are lost
    expect(misplaced(leds)).toEqual([]);
  });

  it('drops lights rather than misplacing them when frames still show the previous pattern', () => {
    const scene: SynthScene = { width: W, height: H, positions: truth };
    // A slow camera: every capture is half the previous pattern.
    const lagged = capture(scene, plan).map((pf) => {
      const seq = [pf.off, pf.on, ...pf.bits.flatMap((b) => [b.pos, b.neg])];
      const out = seq.map((im, i) => (i === 0 ? im : blend(im, seq[i - 1], 0.5)));
      return { pass: pf.pass, off: out[0], on: out[1], bits: pf.bits.map((_, b) => ({ pos: out[2 + 2 * b], neg: out[3 + 2 * b] })) };
    });
    const { leds } = decodeAll(scene, plan, lagged);
    expect(misplaced(leds).length).toBeLessThanOrEqual(1);
  });
});

function blend(a: GrayImage, b: GrayImage, t: number): GrayImage {
  const data = new Float32Array(a.data.length);
  for (let i = 0; i < data.length; i++) data[i] = a.data[i] * (1 - t) + b.data[i] * t;
  return { width: a.width, height: a.height, data };
}

describe('camera timing', () => {
  const dark: GrayImage = { width: 4, height: 1, data: new Float32Array([10, 10, 10, 10]) };
  it('scores how much brighter a frame is', () => {
    const lit: GrayImage = { width: 4, height: 1, data: new Float32Array([10, 100, 30, 10]) };
    expect(brightening(lit, dark, 16)).toBe(74 + 4);
  });

  // Scores every 66 ms (15 fps) with the change arriving at `latency` and taking two frames.
  const samples = (latency: number, from: number, to: number, noise = 0) => {
    const out = [{ t: 0, score: from }];
    for (let t = 66; t < 2000; t += 66) {
      const p = Math.max(0, Math.min(1, (t - latency) / 132));
      out.push({ t, score: from + (to - from) * p + (t % 132 ? noise : -noise) });
    }
    return out;
  };

  it('finds when a rising or falling change has settled', () => {
    const up = settleTime(samples(450, 0, 50_000, 800), true)!;
    expect(up).toBeGreaterThanOrEqual(450);
    expect(up).toBeLessThanOrEqual(450 + 132 + 66);
    const down = settleTime(samples(700, 50_000, 0, 800), false)!;
    expect(down).toBeGreaterThanOrEqual(700);
    expect(down).toBeLessThanOrEqual(700 + 132 + 66);
  });

  it('is not thrown by frame-to-frame brightness jitter once lit', () => {
    const jittery = samples(300, 0, 100_000).map((x, i) => (x.t > 450 ? { ...x, score: x.score * (i % 2 ? 0.7 : 1.3) } : x));
    expect(settleTime(jittery, true)!).toBeLessThanOrEqual(450);
  });

  it('handles a change that is already there on the first frame', () => {
    expect(settleTime(samples(-500, 0, 50_000), true)).toBe(66);
  });

  it('returns null when the camera cannot see the lights change', () => {
    expect(settleTime(samples(400, 1000, 1200, 300), true)).toBeNull();
    expect(settleTime(samples(400, 0, 0, 100), false)).toBeNull();
  });
});

describe('lining frames up', () => {
  it('leaves frames alone when there is nothing to match on', () => {
    const rand = makeRand(5);
    const flat: SynthScene = { width: 480, height: 240, positions: sampleHousePositions([120, 90], 480, 240), noise: 4 };
    const aligner = new Aligner(renderLit(flat, () => false, rand), 40);
    for (let i = 0; i < 4; i++) {
      const w = aligner.warp(renderLit(flat, (k) => k % 4 === i, rand));
      expect(Math.hypot(w.c, w.f)).toBeLessThan(1);
    }
  });

  const W = 480;
  const H = 240;
  const truth = sampleHousePositions([120, 90], W, H);
  const plan = makeScanPlan(210, 4);
  // Windows, doors and walls lit by a porch light: the edges the alignment matches on.
  const glare = [
    { x: 60, y: 150, width: 380, height: 80, level: 25 },
    { x: 120, y: 80, width: 260, height: 60, level: 18 },
    { x: 90, y: 165, width: 40, height: 30, level: 60 },
    { x: 200, y: 160, width: 30, height: 60, level: 45 },
    { x: 330, y: 170, width: 70, height: 25, level: 70 },
    { x: 180, y: 95, width: 35, height: 30, level: 55 },
    { x: 300, y: 92, width: 35, height: 30, level: 50 },
  ];
  const scene: SynthScene = { width: W, height: H, positions: truth, glare, gainJitter: 0.15, noise: 3 };

  it('decodes frames from a phone that drifts and turns between frames', () => {
    const rand = makeRand(11);
    const dark = renderLit(scene, () => false, rand);
    // Each capture moved up to 25 px and turned up to 0.4 degrees.
    const move = (im: GrayImage) => {
      const t = ((rand() * 2 - 1) * 0.4 * Math.PI) / 180;
      return applyWarp(im, { a: Math.cos(t), b: -Math.sin(t), c: (rand() * 2 - 1) * 25, d: Math.sin(t), e: Math.cos(t), f: (rand() * 2 - 1) * 25 });
    };
    const moved = capture(scene, plan).map((pf) => ({
      pass: pf.pass,
      off: move(pf.off),
      on: move(pf.on),
      bits: pf.bits.map((b) => ({ pos: move(b.pos), neg: move(b.neg) })),
    }));
    const aligner = new Aligner(dark, 40);
    const line = (im: GrayImage) => applyWarp(im, aligner.warp(im));
    const lined = moved.map((pf) => ({ pass: pf.pass, off: line(pf.off), on: line(pf.on), bits: pf.bits.map((b) => ({ pos: line(b.pos), neg: line(b.neg) })) }));

    const without = decodeAll(scene, plan, moved).leds;
    const withAlign = decodeAll(scene, plan, lined).leds;
    expect(without.length).toBeLessThan(50);
    expect(withAlign.length).toBeGreaterThanOrEqual(200);
    // Lined up with the reference frame, so positions match the scene (and the photo) to within a
    // couple of pixels; a wrong index would be a whole gap between lights away.
    expect(withAlign.filter((l) => Math.hypot(l.x - truth[l.index].x, l.y - truth[l.index].y) > 3)).toEqual([]);
  }, 20_000);
});

describe('adding a scan from another spot', () => {
  const W = 480;
  const H = 240;
  const truth = sampleHousePositions([120, 90], W, H).map((p) => ({ x: p.x / W, y: p.y / H }));
  const strips = [
    { start: 0, count: 120 },
    { start: 120, count: 90 },
  ];
  // The second spot: off to the side and further back, so the house is in perspective, and the
  // upper roofline (further from the street) shifts against the lower one.
  const W2 = 640;
  const H2 = 360;
  const view2 = (i: number) => {
    const p = truth[i];
    const x = p.x + (i >= 120 ? 0.03 : 0);
    const w = 0.15 * x + 1;
    return { x: ((1.1 * x + 0.05 * p.y + 0.02) / w) * W2 * 0.8, y: ((0.02 * x + 1.05 * p.y - 0.03) / w + 0.1) * H2 };
  };
  const led = (i: number, p: { x: number; y: number }): DecodedLed => ({ index: i, x: p.x, y: p.y, strength: 1, confidence: 1 });
  const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, k) => a + k);
  const hidden1 = new Set([...range(40, 55), ...range(150, 160)]);
  const hidden2 = new Set(range(100, 110));
  const base = assembleMap(
    truth.flatMap((p, i) => (hidden1.has(i) ? [] : [led(i, { x: p.x * W, y: p.y * H })])),
    W,
    H,
    strips,
  ).points;

  it('places lights the first scan missed, on the first scan\'s photo', () => {
    const leds2 = truth.flatMap((_, i) => (hidden2.has(i) ? [] : [led(i, view2(i))]));
    const m = mergeScan(base, leds2, W2, H2, strips);
    expect(m.added).toEqual([...hidden1].sort((a, b) => a - b));
    expect(m.estimated).toEqual([]);
    for (const i of [...hidden1].sort((a, b) => a - b)) {
      const p = m.points.find((q) => q.index === i)!;
      // Within a pixel or two of where the light really is in the first photo. Not exact: the
      // second view's perspective squeezes a run unevenly (more so around the gable's peak), and
      // the run is only moved, turned and scaled onto the first photo.
      expect(Math.hypot((p.x - truth[i].x) * W, (p.y - truth[i].y) * H)).toBeLessThan(2.5);
    }
    // Lights the first scan saw stay exactly where they were.
    for (const p of base.filter((q) => !q.estimated)) expect(m.points.find((q) => q.index === p.index)).toEqual(p);
  });

  it('copes with the usual half-pixel jitter in decoded positions', () => {
    const rand = makeRand(3);
    const jitter = (p: { x: number; y: number }) => ({ x: p.x + (rand() - 0.5), y: p.y + (rand() - 0.5) });
    const leds2 = truth.flatMap((_, i) => (hidden2.has(i) ? [] : [led(i, jitter(view2(i)))]));
    const m = mergeScan(base, leds2, W2, H2, strips);
    expect(m.added).toHaveLength(hidden1.size);
    for (const i of hidden1) {
      const p = m.points.find((q) => q.index === i)!;
      expect(Math.hypot((p.x - truth[i].x) * W, (p.y - truth[i].y) * H)).toBeLessThan(3);
    }
  });

  it('ignores a stray reading in the new scan', () => {
    const leds2 = truth.flatMap((_, i) => (hidden2.has(i) ? [] : [led(i, i === 45 ? { x: 30, y: 340 } : view2(i))]));
    const m = mergeScan(base, leds2, W2, H2, strips);
    expect(m.added).not.toContain(45);
    expect(m.estimated).toContain(45);
  });

  it('ignores two stray readings next to each other', () => {
    // Each is close to the other, so neither is far from both its neighbours on its own.
    const leds2 = truth.flatMap((_, i) => (hidden2.has(i) ? [] : [led(i, i === 45 ? { x: 30, y: 340 } : i === 46 ? { x: 32, y: 339 } : view2(i))]));
    const m = mergeScan(base, leds2, W2, H2, strips);
    expect(m.added).not.toContain(45);
    expect(m.added).not.toContain(46);
    expect(m.estimated).toEqual(expect.arrayContaining([45, 46]));
  });

  it('leaves a light estimated when the new scan missed a light the map has beside it', () => {
    // 39, which brackets the 40-55 gap on the map, is out of the new view: the run is pinned only
    // where the map's own lights on both sides were seen again.
    const leds2 = truth.flatMap((_, i) => (hidden2.has(i) || i === 39 ? [] : [led(i, view2(i))]));
    const m = mergeScan(base, leds2, W2, H2, strips);
    expect(m.added).toEqual(range(150, 160));
    expect(m.estimated).toEqual(range(40, 55));
  });

  it('keeps a run that points at the first camera squeezed, among lights at other depths', () => {
    // Seen from the first spot, a porch roof's side runs almost straight at the camera: 20 lights
    // inside a few pixels, between the porch front and the house wall. From the second spot it
    // spreads out, and the lights nearest it in that picture are on the wall behind, at another
    // depth. It must land in the short stretch between the lights either side of it.
    const W1 = 400, H1 = 300;
    const pos1 = (i: number) => {
      if (i < 20) return { x: 100 + 5 * i, y: 150 }; // porch front, 0-19
      if (i < 40) return { x: 195 + 0.4 * (i - 20), y: 150 + 0.6 * (i - 20) }; // side, toward the camera
      return { x: 203 + 5 * (i - 40), y: 162 }; // wall eave, 40-59
    };
    const pos2 = (i: number) => {
      if (i < 20) return { x: 60 + 4 * i, y: 100 };
      if (i < 40) return { x: 136 + 6 * (i - 20), y: 100 + 2 * (i - 20) };
      return { x: 250 + 4 * (i - 40), y: 140 };
    };
    // Lights on a lower roof, in the second view right beside the side run but far from it in the first.
    const lower1 = (i: number) => ({ x: 120 + 4 * (i - 60), y: 260 });
    const lower2 = (i: number) => ({ x: 150 + 4 * (i - 60), y: 115 });
    const strips2 = [{ start: 0, count: 60 }, { start: 60, count: 30 }];
    const at1 = (i: number) => (i < 60 ? pos1(i) : lower1(i));
    const at2 = (i: number) => (i < 60 ? pos2(i) : lower2(i));
    const side = range(21, 38);
    const base2 = assembleMap(range(0, 89).filter((i) => !side.includes(i)).map((i) => led(i, at1(i))), W1, H1, strips2).points;
    const m = mergeScan(base2, range(0, 89).map((i) => led(i, at2(i))), W1, H1, strips2);
    expect(m.added).toEqual(side);
    for (const i of side) {
      const p = m.points.find((q) => q.index === i)!;
      expect(Math.hypot(p.x * W1 - pos1(i).x, p.y * H1 - pos1(i).y)).toBeLessThan(1);
    }
  });

  it('refuses when too few lights were seen from both spots', () => {
    const leds2 = range(40, 40 + MIN_COMMON_LIGHTS - 2).map((i) => led(i, view2(i)));
    expect(() => mergeScan(base, leds2, W2, H2, strips)).toThrow(/too few to line the scans up/);
  });
});
