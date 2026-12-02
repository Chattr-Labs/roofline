import { describe, expect, it } from 'vitest';
import { defaultSegmentLook } from '@roofline/shared';
import { lookHash, parseLookHash } from '../src/gallery/url.ts';
import { HOLIDAY_PALETTES } from '../src/gallery/data.ts';

describe('gallery URL', () => {
  it('round-trips a whole look', () => {
    const seg = defaultSegmentLook({
      fx: 80,
      sx: 40,
      ix: 200,
      c3: 31,
      o2: true,
      source: { kind: 'builtin', pal: 8 },
      colors: [[255, 0, 0], [0, 200, 40], [255, 170, 60]],
      bri: 128,
      grp: 3,
      spc: 2,
      of: 5,
    });
    const back = parseLookHash(lookHash(seg));
    expect(back.hasSliders).toBe(true);
    expect(back.seg).toEqual(seg);
  });

  it('keeps named palettes and leaves defaults out of the URL', () => {
    const seg = defaultSegmentLook({ fx: 28, source: { kind: 'palette', paletteId: HOLIDAY_PALETTES[2].id } });
    const hash = lookHash(seg);
    expect(hash).toContain('src=p2');
    expect(hash).not.toMatch(/grp|spc|of=|bri/);
    expect(parseLookHash(hash).seg.source).toEqual(seg.source);
  });

  it('reads the first gallery links (pal=, no sliders)', () => {
    const custom = parseLookHash('#fx=9&pal=199&c=ff0000-00c828-ffaa3c');
    expect(custom.hasSliders).toBe(false);
    expect(custom.seg.fx).toBe(9);
    expect(custom.seg.source).toEqual({ kind: 'palette', paletteId: HOLIDAY_PALETTES[1].id });
    expect(custom.seg.colors).toEqual([[255, 0, 0], [0, 200, 40], [255, 170, 60]]);
    expect(parseLookHash('#pal=5').seg.source).toEqual({ kind: 'colors' });
    expect(parseLookHash('#pal=8').seg.source).toEqual({ kind: 'builtin', pal: 8 });
  });

  it('ignores junk and clamps numbers', () => {
    const { seg } = parseLookHash('#fx=abc&src=p&c=zz-00-11&sx=999&c3=99&grp=0&o=12');
    const d = defaultSegmentLook();
    expect(seg.fx).toBe(28);
    expect(seg.source).toEqual(d.source);
    expect(seg.sx).toBe(255);
    expect(seg.c3).toBe(31);
    expect(seg.grp).toBe(1);
    expect([seg.o1, seg.o2, seg.o3]).toEqual([false, false, false]);
  });
});
