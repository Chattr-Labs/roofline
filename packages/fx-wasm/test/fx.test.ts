import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { compileState, defaultSegmentLook, type Roofline } from '@roofline/shared';
import { createFxEngine } from '../src/index.ts';

const built = existsSync(new URL('../dist/wled-fx.wasm', import.meta.url));
const fixture = (n: string) => JSON.parse(readFileSync(new URL(`../../mock-wled/fixtures/wled-16.0.1/${n}`, import.meta.url), 'utf8'));

describe.skipIf(!built)('WLED effects in WebAssembly', () => {
  it('is the same firmware as the controller: effect names and metadata match /json/eff and /json/fxdata', async () => {
    const fx = await createFxEngine(30);
    const effects = fx.effects();
    const names: string[] = fixture('eff.json');
    // Image needs WLED's GIF decoder and Temperature comes from a usermod; both are left out.
    const absent = new Set(['Image', 'Temperature']);
    expect(effects.map((e, i) => (absent.has(names[i]) ? names[i] : e.name))).toEqual(names);
    const fxdata: string[] = fixture('fxdata.json');
    expect(effects.find((e) => e.name === 'Chase')!.sliders.slice(0, 2)).toEqual(['Speed', 'Width']);
    expect(fxdata).toHaveLength(effects.length);
  });

  it('renders the look compiler output: solid colors on two rooflines', async () => {
    const fx = await createFxEngine(20);
    const rooflines: Roofline[] = [
      { id: 'a', name: 'A', start: 0, count: 10, order: 0 },
      { id: 'b', name: 'B', start: 10, count: 10, order: 1 },
    ];
    const { state } = compileState({
      rooflines,
      segments: { a: defaultSegmentLook({ colors: [[255, 0, 0], [0, 0, 0], [0, 0, 0]] }), b: defaultSegmentLook({ colors: [[0, 0, 255], [0, 0, 0], [0, 0, 0]] }) },
      palettes: [],
      power: true,
      brightness: 255,
      transition: 0,
      maxSegments: 4,
      wledVersion: '16.0.1',
    });
    fx.setState(state);
    let f = fx.tick(1000);
    for (let t = 1000; t < 1300; t += 25) f = fx.tick(t);
    expect([...f.slice(0, 3)]).toEqual([255, 0, 0]);
    expect([...f.slice(30, 33)]).toEqual([0, 0, 255]);
  });

  it('groups, spaces and shifts lights exactly like the simulator', async () => {
    const fx = await createFxEngine(9);
    const rooflines: Roofline[] = [{ id: 'a', name: 'A', start: 0, count: 9, order: 0 }];
    const red = defaultSegmentLook({ colors: [[255, 0, 0], [0, 0, 0], [0, 0, 0]], grp: 2, spc: 1, of: 1 });
    const { state } = compileState({ rooflines, segments: { a: red }, palettes: [], power: true, brightness: 255, transition: 0, maxSegments: 4, wledVersion: '16.0.1' });
    fx.setState(state);
    let f = fx.tick(1000);
    for (let t = 1000; t < 1300; t += 25) f = fx.tick(t);
    const pattern = Array.from({ length: 9 }, (_, i) => (f[i * 3] > 0 ? 1 : 0)).join('');
    expect(pattern).toBe('011011011');
  });

  it('animates: Chase moves between frames', async () => {
    const fx = await createFxEngine(60);
    const seg = { id: 0, start: 0, stop: 60, fx: 28, sx: 128, ix: 128, c1: 128, c2: 128, c3: 16, o1: false, o2: false, o3: false, pal: 5, col: [[255, 0, 0], [0, 0, 255], [0, 255, 0]], on: true, bri: 255, rev: false, mi: false } as const;
    fx.setState({ seg: [seg as never] });
    const a = Array.from(fx.tick(2000));
    let b: number[] = a;
    for (let t = 2000; t <= 2500; t += 25) b = Array.from(fx.tick(t));
    expect(b).not.toEqual(a);
  });

  it('uses uploaded custom palettes (palette0.json = id 200)', async () => {
    const fx = await createFxEngine(16);
    fx.setCustomPalettes({ 0: { palette: [0, '00ff00', 255, '00ff00'] } });
    fx.setState({ seg: [{ id: 0, start: 0, stop: 16, fx: 65, sx: 0, ix: 128, c1: 0, c2: 128, c3: 16, o1: false, o2: false, o3: false, pal: 200, col: [[255, 0, 0], [0, 0, 0], [0, 0, 0]], on: true, bri: 255, rev: false, mi: false } as never] });
    let f = fx.tick(1000);
    for (let t = 1000; t < 1200; t += 25) f = fx.tick(t);
    expect(f[1]).toBeGreaterThan(200);
    expect(f[0]).toBeLessThan(30);
  });

  it('every effect produces light (catches broken shims, e.g. constrain returning garbage)', async () => {
    const fx = await createFxEngine(60);
    const dark: string[] = [];
    for (const e of fx.effects()) {
      if (e.hidden || e.name === 'RSVD') continue;
      fx.setState({ seg: [{ id: 0, start: 0, stop: 60, fx: e.id, sx: 128, ix: 128, c1: 128, c2: 128, c3: 16, o1: false, o2: false, o3: false, pal: 5, col: [[255, 0, 0], [0, 0, 255], [0, 255, 0]], on: true, bri: 255, rev: false, mi: false } as never] });
      fx.reset();
      let lit = false;
      for (let t = 10000; t < 13000 && !lit; t += 24) lit = fx.tick(t).some((v) => v > 0);
      if (!lit) dark.push(e.name);
    }
    expect(dark).toEqual([]);
  }, 60000);

  it('copes with more segments than WLED allows', async () => {
    const fx = await createFxEngine(400);
    const seg = (i: number) => ({ id: i, start: i * 10, stop: i * 10 + 10, fx: 0, sx: 128, ix: 128, c1: 128, c2: 128, c3: 16, o1: false, o2: false, o3: false, pal: 5, col: [[255, 0, 0], [0, 0, 0], [0, 0, 0]], on: true, bri: 255, rev: false, mi: false });
    fx.setState({ seg: Array.from({ length: 40 }, (_, i) => seg(i)) as never });
    expect(fx.tick(1000)).toHaveLength(1200);
  });

  it('Chase with a palette: the palette fills the background and the foreground draws the dots', async () => {
    const run = async (col: number[][]) => {
      const fx = await createFxEngine(60);
      fx.setState({ seg: [{ id: 0, start: 0, stop: 60, fx: 28, sx: 128, ix: 128, c1: 128, c2: 128, c3: 16, o1: false, o2: false, o3: false, pal: 9, col, on: true, bri: 255, rev: false, mi: false } as never] });
      let f = fx.tick(1000);
      for (let t = 1000; t < 2000; t += 25) f = fx.tick(t);
      return [...f].join(',');
    };
    const gold = await run([[255, 170, 40], [0, 0, 0], [0, 0, 0]]);
    expect(await run([[200, 0, 255], [0, 0, 0], [0, 0, 0]])).not.toBe(gold);
    expect(await run([[255, 170, 40], [0, 255, 60], [0, 0, 0]])).toBe(gold);
  });
});
