import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  compileState,
  customPaletteId,
  customPaletteSlot,
  defaultSegmentLook,
  diffAgainstDevice,
  masterBrightness,
  parseFxData,
  resolveLookSegment,
  type Look,
  type Palette,
  type Roofline,
  type WledSegmentOut,
} from '../src/index.ts';

const fixture = (name: string) =>
  JSON.parse(readFileSync(new URL(`../../mock-wled/fixtures/wled-16.0.1/${name}`, import.meta.url), 'utf8'));

// Matches the owner's controller: lower roofline on LEDs 0..441, upper on 442..828.
const rooflines: Roofline[] = [
  { id: 'upper', name: 'Upper', start: 442, count: 387, order: 0 },
  { id: 'lower', name: 'Lower', start: 0, count: 442, order: 1 },
];

const candy: Palette = {
  id: 'pal-candy',
  name: 'Candy cane',
  stops: [
    { pos: 0, color: [255, 59, 48] },
    { pos: 127, color: [255, 59, 48] },
    { pos: 128, color: [255, 255, 255] },
    { pos: 255, color: [255, 255, 255] },
  ],
  deviceSlot: 4,
  synced: true,
};

const chase = defaultSegmentLook({ fx: 28, sx: 90, ix: 40, source: { kind: 'palette', paletteId: 'pal-candy' } });
const warm = defaultSegmentLook({ fx: 0, colors: [[255, 217, 160], [0, 0, 0], [0, 0, 0]] });

const look: Look = {
  id: 'l1',
  name: 'Candy cane over warm white',
  segments: { upper: chase, lower: warm },
  sameAs: {},
};

const base = {
  rooflines,
  palettes: [candy],
  power: true,
  brightness: 150,
  transition: 0.7,
  maxSegments: 32,
  wledVersion: '16.0.1',
};

describe('compileState', () => {
  it('sends every roofline with full explicit config, ordered by first LED', () => {
    const { state, warnings } = compileState({ ...base, segments: { upper: chase, lower: warm } });
    expect(warnings).toEqual([]);
    expect(state.on).toBe(true);
    expect(state.bri).toBe(150);
    expect(state.transition).toBe(7);
    const [s0, s1] = state.seg as WledSegmentOut[];
    expect(s0).toMatchObject({ id: 0, start: 0, stop: 442, n: 'Lower', fx: 0, pal: 5, on: true, sel: true });
    expect(s1).toMatchObject({ id: 1, start: 442, stop: 829, n: 'Upper', fx: 28, sx: 90, ix: 40, pal: 196 });
    for (const s of [s0, s1]) {
      for (const k of ['sx', 'ix', 'c1', 'c2', 'c3', 'o1', 'o2', 'o3', 'pal', 'col', 'bri', 'on', 'grp', 'spc', 'of', 'rev', 'mi', 'frz', 'm12']) {
        expect(s, k).toHaveProperty(k);
      }
      expect(s.col).toHaveLength(3);
    }
  });

  it('deletes every other segment slot', () => {
    const { state } = compileState({ ...base, segments: { upper: chase, lower: warm } });
    expect(state.seg).toHaveLength(32);
    for (let id = 2; id < 32; id++) expect(state.seg[id]).toEqual({ id, stop: 0 });
  });

  it('never sends a preset or playlist id', () => {
    const { state } = compileState({ ...base, segments: { upper: chase, lower: warm } });
    expect(state).not.toHaveProperty('ps');
    expect(state).not.toHaveProperty('pl');
    expect(JSON.stringify(state)).not.toContain('fxdef');
  });

  it('turns a roofline off when it has no look, keeping bounds', () => {
    const { state } = compileState({ ...base, segments: { upper: chase } });
    const lower = state.seg[0] as WledSegmentOut;
    expect(lower).toMatchObject({ start: 0, stop: 442, on: false });
    expect(state.on).toBe(true);
  });

  it('turns master off when power is off or every roofline is dark', () => {
    expect(compileState({ ...base, power: false, segments: { upper: chase, lower: warm } }).state.on).toBe(false);
    expect(compileState({ ...base, segments: {} }).state.on).toBe(false);
    expect(compileState({ ...base, brightness: 0, segments: { upper: chase } }).state.on).toBe(false);
  });

  it('falls back to palette colors when the palette is not on the controller', () => {
    const unsynced = { ...candy, deviceSlot: null };
    const { state, warnings } = compileState({ ...base, palettes: [unsynced], segments: { upper: chase, lower: warm } });
    const upper = state.seg[1] as WledSegmentOut;
    expect(upper.pal).toBe(5);
    expect(upper.col[0]).toEqual([255, 59, 48]);
    expect(upper.col[1]).toEqual([255, 255, 255]);
    expect(warnings[0]).toMatch(/not on the controller/);
  });

  it('clamps values into WLED ranges', () => {
    const wild = defaultSegmentLook({ sx: 999, ix: -4, c3: 200, colors: [[300, -1, 12.6], [0, 0, 0], [0, 0, 0]] });
    const s = compileState({ ...base, segments: { upper: wild } }).state.seg[1] as WledSegmentOut;
    expect(s.sx).toBe(255);
    expect(s.ix).toBe(0);
    expect(s.c3).toBe(31);
    expect(s.col[0]).toEqual([255, 0, 13]);
  });

  it('supports any number of rooflines', () => {
    const three: Roofline[] = [
      { id: 'a', name: 'A', start: 0, count: 10, order: 0 },
      { id: 'b', name: 'B', start: 10, count: 10, order: 1 },
      { id: 'c', name: 'C', start: 20, count: 10, order: 2 },
    ];
    const { state } = compileState({ ...base, rooflines: three, maxSegments: 4, segments: { a: warm, b: warm, c: warm } });
    expect(state.seg.map((s) => ('start' in s ? s.start : 'x'))).toEqual([0, 10, 20, 'x']);
  });

  it('is deterministic: same input gives byte-identical output', () => {
    const a = JSON.stringify(compileState({ ...base, segments: { upper: chase, lower: warm } }).state);
    const b = JSON.stringify(compileState({ ...base, segments: { upper: chase, lower: warm } }).state);
    expect(a).toBe(b);
  });
});

describe('resolveLookSegment', () => {
  it('follows Same as upper', () => {
    const l: Look = { ...look, sameAs: { lower: 'upper' } };
    expect(resolveLookSegment(l, 'lower', rooflines)).toBe(chase);
  });
  it('uses the first defined roofline for a roofline the look does not know', () => {
    const l: Look = { ...look, segments: { upper: chase } };
    expect(resolveLookSegment(l, 'garage', rooflines)).toBe(chase);
  });
  it('does not loop on circular links', () => {
    const l: Look = { ...look, sameAs: { lower: 'upper', upper: 'lower' } };
    expect(() => resolveLookSegment(l, 'lower', rooflines)).not.toThrow();
  });
});

describe('palette ids', () => {
  it('matches WLED 16 numbering (palette0.json = 200)', () => {
    expect(customPaletteId(0, '16.0.1')).toBe(200);
    expect(customPaletteId(3, '16.0.1')).toBe(197);
    expect(customPaletteSlot(199, '16.0.1')).toBe(1);
    expect(customPaletteSlot(5, '16.0.1')).toBe(null);
  });
  it('uses 255-based numbering on older firmware', () => {
    expect(customPaletteId(0, '0.15.0')).toBe(255);
  });
  it('agrees with the recorded controller palx dump', () => {
    const page9 = fixture('palx-page9.json');
    const p0 = fixture('palette0.json').palette;
    // palette0.json starts with colour 6cace4 = [108,172,228]
    expect(page9.p[String(customPaletteId(0, '16.0.1'))][0]).toEqual([0, 108, 172, 228]);
    expect(p0[1]).toBe('6cace4');
  });
});

describe('masterBrightness', () => {
  it('maps percent into the cap', () => {
    expect(masterBrightness(100, 200)).toBe(200);
    expect(masterBrightness(50, 200)).toBe(100);
    expect(masterBrightness(150, 200)).toBe(200);
    expect(masterBrightness(0, 200)).toBe(0);
  });
});

describe('diffAgainstDevice', () => {
  it('reports no difference when the controller echoes what was sent', () => {
    const { state } = compileState({ ...base, segments: { upper: chase, lower: warm } });
    const device = { on: state.on, bri: state.bri, seg: state.seg.filter((s) => 'fx' in s) as unknown as Array<Record<string, unknown>> };
    expect(diffAgainstDevice(state, device)).toEqual([]);
  });
  it('notices an effect change made in the WLED UI', () => {
    const { state } = compileState({ ...base, segments: { upper: chase, lower: warm } });
    const segs = (state.seg.filter((s) => 'fx' in s) as WledSegmentOut[]).map((s) => ({ ...s }));
    segs[1].fx = 9;
    expect(diffAgainstDevice(state, { on: true, bri: state.bri, seg: segs as unknown as Array<Record<string, unknown>> })).toEqual([
      'Upper: fx is 9, expected 28',
    ]);
  });
  it('notices extra segments', () => {
    const { state } = compileState({ ...base, segments: { upper: chase, lower: warm } });
    const segs = state.seg.filter((s) => 'fx' in s) as unknown as Array<Record<string, unknown>>;
    expect(diffAgainstDevice(state, { on: true, bri: state.bri, seg: [...segs, { id: 2 }] })[0]).toMatch(/3 segments/);
  });
  it('compares against the real 16.0.1 state fixture shape', () => {
    const dev = fixture('state.json');
    const { state } = compileState({ ...base, segments: { upper: chase, lower: warm } });
    const d = diffAgainstDevice(state, dev);
    expect(d.length).toBeGreaterThan(0);
  });
});

describe('parseFxData', () => {
  const effects = parseFxData(fixture('eff.json'), fixture('fxdata.json'));
  it('parses every effect', () => {
    expect(effects).toHaveLength(220);
  });
  it('Solid uses color 1 and no palette or sliders', () => {
    expect(effects[0]).toMatchObject({ name: 'Solid', usesPalette: false, colors: ['Foreground', null, null] });
    expect(effects[0].sliders.every((s) => s === null)).toBe(true);
  });
  it('Chase has speed and width', () => {
    const c = effects.find((e) => e.name === 'Chase')!;
    expect(c.sliders.slice(0, 2)).toEqual(['Speed', 'Width']);
    expect(c.usesPalette).toBe(true);
  });
  it('reads defaults', () => {
    const p = effects.find((e) => e.name === 'Palette')!;
    expect(p.defaults).toMatchObject({ ix: 112, c1: 0, o1: 1 });
  });
});

describe('sections with their own look', () => {
  const sections = [
    { id: 'left', rooflineId: 'upper', name: 'Left gable', first: 442, last: 499 },
    { id: 'peak', rooflineId: 'upper', name: 'Front peak', first: 600, last: 699 },
  ];
  const green = defaultSegmentLook({ colors: [[0, 255, 0], [0, 0, 0], [0, 0, 0]] });
  const blue = defaultSegmentLook({ colors: [[0, 0, 255], [0, 0, 0], [0, 0, 0]] });

  it('splits a roofline around its sections, in LED order', () => {
    const { state, warnings } = compileState({ ...base, segments: { upper: chase, lower: warm }, sections, sectionSegments: { left: green, peak: blue } });
    expect(warnings).toEqual([]);
    const segs = state.seg.filter((s) => 'fx' in s) as WledSegmentOut[];
    expect(segs.map((s) => [s.start, s.stop, s.n])).toEqual([
      [0, 442, 'Lower'],
      [442, 500, 'Left gable'],
      [500, 600, 'Upper'],
      [600, 700, 'Front peak'],
      [700, 829, 'Upper'],
    ]);
    expect(segs[1].col[0]).toEqual([0, 255, 0]);
    expect(segs[2].fx).toBe(28);
    expect(segs.map((s) => s.id)).toEqual([0, 1, 2, 3, 4]);
    expect(state.seg).toHaveLength(32);
  });

  it('ignores sections without their own look', () => {
    const { state } = compileState({ ...base, segments: { upper: chase, lower: warm }, sections, sectionSegments: {} });
    expect(state.seg.filter((s) => 'fx' in s)).toHaveLength(2);
  });

  it('keeps a dark roofline dark, sections included', () => {
    const { state } = compileState({ ...base, segments: { lower: warm }, sections, sectionSegments: { left: green } });
    const segs = state.seg.filter((s) => 'fx' in s) as WledSegmentOut[];
    expect(segs.filter((s) => s.start >= 442).every((s) => !s.on)).toBe(true);
  });

  it('skips overlapping sections with a warning', () => {
    const overlap = [...sections, { id: 'bad', rooflineId: 'upper', name: 'Overlap', first: 480, last: 520 }];
    const { warnings } = compileState({ ...base, segments: { upper: chase }, sections: overlap, sectionSegments: { left: green, bad: blue } });
    expect(warnings[0]).toMatch(/overlaps/);
  });

  it('falls back to whole rooflines when sections exceed the segment limit', () => {
    const many = Array.from({ length: 20 }, (_, i) => ({ id: `s${i}`, rooflineId: 'upper', name: `S${i}`, first: 442 + i * 15, last: 442 + i * 15 + 5 }));
    const { state, warnings } = compileState({ ...base, segments: { upper: chase, lower: warm }, sections: many, sectionSegments: Object.fromEntries(many.map((m) => [m.id, green])) });
    expect(warnings.some((w) => /Too many sections/.test(w))).toBe(true);
    expect(state.seg.filter((s) => 'fx' in s)).toHaveLength(2);
  });
});

describe('grouping, spacing and offset', () => {
  const segsOf = (state: { seg: unknown[] }) => state.seg.filter((s) => typeof s === 'object' && s !== null && 'fx' in s) as WledSegmentOut[];

  it('sends one light per pixel by default', () => {
    const { state } = compileState({ ...base, segments: { upper: chase, lower: warm } });
    expect(segsOf(state).map((s) => [s.grp, s.spc, s.of])).toEqual([
      [1, 0, 0],
      [1, 0, 0],
    ]);
  });

  it("sends the look's values, clamped to WLED's ranges", () => {
    const { state } = compileState({
      ...base,
      segments: { lower: defaultSegmentLook({ grp: 3, spc: 2, of: 1 }), upper: defaultSegmentLook({ grp: 300, spc: -4, of: 0 }) },
    });
    expect(segsOf(state).map((s) => [s.grp, s.spc, s.of])).toEqual([
      [3, 2, 1],
      [255, 0, 0],
    ]);
    const zero = compileState({ ...base, segments: { lower: defaultSegmentLook({ grp: 0 }) } });
    expect(segsOf(zero.state)[0].grp).toBe(1);
  });

  it('wraps the offset into the segment, the way WLED stores and reports it', () => {
    const at = (of: number) => segsOf(compileState({ ...base, segments: { lower: defaultSegmentLook({ of }) } }).state)[0].of;
    // Lower roofline is 442 LEDs.
    expect(at(-1)).toBe(441);
    expect(at(450)).toBe(8);
    expect(at(442)).toBe(0);
    expect(at(-442)).toBe(0);
  });

  it('keeps every-third-bulb patterns lined up across a roofline split by sections', () => {
    const sections = [
      { id: 'left', rooflineId: 'upper', name: 'Left gable', first: 442, last: 499 },
      { id: 'peak', rooflineId: 'upper', name: 'Front peak', first: 600, last: 699 },
    ];
    const green = defaultSegmentLook({ colors: [[0, 255, 0], [0, 0, 0], [0, 0, 0]] });
    for (const of of [0, 1]) {
      const sparse = defaultSegmentLook({ spc: 2, of });
      const { state } = compileState({ ...base, segments: { upper: sparse, lower: warm }, sections, sectionSegments: { left: green, peak: green } });
      const upper = segsOf(state).filter((s) => s.n === 'Upper');
      expect(upper.map((s) => s.start)).toEqual([500, 700]);
      // A piece lights the LED `of` past its start, then every third one.
      for (const s of upper) expect((s.start + s.of - 442) % 3).toBe(of);
    }
  });

  it('leaves a section with its own look on its own pattern', () => {
    const sections = [{ id: 'mid', rooflineId: 'lower', name: 'Porch', first: 100, last: 199 }];
    const { state } = compileState({ ...base, segments: { lower: warm }, sections, sectionSegments: { mid: defaultSegmentLook({ spc: 1 }) } });
    const porch = segsOf(state).find((s) => s.n === 'Porch')!;
    expect([porch.grp, porch.spc, porch.of]).toEqual([1, 1, 0]);
  });

  it('notices grouping changed in the WLED UI', () => {
    const { state } = compileState({ ...base, segments: { upper: chase, lower: warm } });
    const segs = segsOf(state).map((s) => ({ ...s }));
    segs[0].grp = 4;
    expect(diffAgainstDevice(state, { on: true, bri: state.bri, seg: segs as unknown as Array<Record<string, unknown>> })).toEqual([
      'Lower: grp is 4, expected 1',
    ]);
  });
});
