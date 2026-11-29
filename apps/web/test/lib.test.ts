import { describe, expect, it } from 'vitest';
import { defaultSegmentLook, type Look, type Roofline } from '@roofline/shared';
import { lookSummary, segmentSwatch, simulateFrame, totalLeds, type PreviewContext } from '../src/lib/preview.ts';
import { formatHM, minutesLabel, onTimeLabel } from '../src/lib/format.ts';
import { favoritesFirst } from '../src/components/common.tsx';

const ctx: PreviewContext = {
  palettes: [{ id: 'p', name: 'Candy', stops: [{ pos: 0, color: [255, 0, 0] }, { pos: 255, color: [255, 255, 255] }], deviceSlot: 4, synced: true }],
  builtins: [],
  effects: [],
};
const rooflines: Roofline[] = [
  { id: 'upper', name: 'Upper', start: 10, count: 10, order: 0 },
  { id: 'lower', name: 'Lower', start: 0, count: 10, order: 1 },
];

describe('swatches', () => {
  it('solid effects show their color', () => {
    expect(segmentSwatch(defaultSegmentLook({ fx: 0, colors: [[255, 0, 0], [0, 0, 0], [0, 0, 0]] }), ctx)).toBe('#ff0000');
  });
  it('palette effects show the palette gradient', () => {
    expect(segmentSwatch(defaultSegmentLook({ fx: 28, source: { kind: 'palette', paletteId: 'p' } }), ctx)).toContain('linear-gradient');
  });
  it('dark rooflines are grey', () => {
    expect(segmentSwatch(null, ctx)).toBe('#39424F');
  });
});

describe('lookSummary', () => {
  const solid = defaultSegmentLook();
  it('says Both when rooflines match', () => {
    const look: Look = { id: 'l', name: 'L', segments: { upper: solid }, sameAs: { lower: 'upper' } };
    expect(lookSummary(look, rooflines, ctx)).toBe('Both: Solid');
  });
  it('lists rooflines in display order when they differ', () => {
    const look: Look = { id: 'l', name: 'L', segments: { upper: defaultSegmentLook({ fx: 28 }), lower: solid }, sameAs: {} };
    expect(lookSummary(look, rooflines, ctx)).toBe('Upper: Effect 28 · Lower: Solid');
  });
});

describe('simulateFrame', () => {
  it('writes each roofline into its own LED range', () => {
    const f = simulateFrame({ upper: defaultSegmentLook({ colors: [[0, 0, 255], [0, 0, 0], [0, 0, 0]] }), lower: defaultSegmentLook({ colors: [[255, 0, 0], [0, 0, 0], [0, 0, 0]] }) }, rooflines, totalLeds(rooflines, 20), 0, ctx);
    expect([...f.slice(0, 3)]).toEqual([255, 0, 0]);
    expect([...f.slice(30, 33)]).toEqual([0, 0, 255]);
  });
});

describe('format', () => {
  it('formats times like the mockups', () => {
    expect(formatHM('23:00')).toBe('11:00 PM');
    expect(formatHM('00:00')).toBe('midnight');
    expect(minutesLabel(600)).toBe('10 minutes');
    expect(minutesLabel(3600)).toBe('1 hour');
  });
  it('describes on times', () => {
    const base = { offTime: '23:00', offTimeWeekend: null, latitude: 0, longitude: 0, timeZone: 'UTC', powerOwner: 'app' as const, fallbackLookId: null, brightnessCap: 255, transition: 0, scanBrightness: 40, favoriteEffects: [] };
    expect(onTimeLabel({ ...base, onTime: { kind: 'sunset', offsetMinutes: 0 } })).toBe('at sunset');
    expect(onTimeLabel({ ...base, onTime: { kind: 'sunset', offsetMinutes: -30 } })).toBe('30 minutes before sunset');
    expect(onTimeLabel({ ...base, onTime: { kind: 'time', at: '17:30' } })).toBe('at 5:30 PM');
  });
});

describe('favoritesFirst', () => {
  it('puts favorites first in starred order, then the rest in id order', () => {
    const items = [0, 1, 2, 3, 4].map((id) => ({ id }));
    expect(favoritesFirst(items, [3, 1]).map((x) => x.id)).toEqual([3, 1, 0, 2, 4]);
  });
});
