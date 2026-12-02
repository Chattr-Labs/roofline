import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { EFFECT_COLOR_USE, colorSlotLabel, effectColorKind, effectUsesPalette, parseFxData, slotLabel, stripEffects, visibleColorSlots, type EffectMeta } from '../src/index.ts';

const fixture = (f: string) => JSON.parse(readFileSync(new URL(`../../mock-wled/fixtures/wled-16.0.1/${f}`, import.meta.url), 'utf8'));
const effects = parseFxData(fixture('eff.json'), fixture('fxdata.json'));
const byName = (n: string): EffectMeta => {
  const e = effects.find((x) => x.name === n);
  if (!e) throw new Error(`no effect ${n}`);
  return e;
};

describe('effect color kinds (from the controller fixture)', () => {
  it('palette only', () => {
    for (const n of ['Rainbow', 'Colorwaves', 'Meteor', 'Palette']) expect(effectColorKind(byName(n)), n).toBe('palette');
  });
  it('palette plus colors', () => {
    for (const n of ['Chase', 'Twinkle', 'Theater', 'Glitter', 'Sparkle Dark']) expect(effectColorKind(byName(n)), n).toBe('palette-colors');
  });
  it('picked colors, no palette', () => {
    for (const n of ['Solid', 'Solid Pattern Tri']) expect(effectColorKind(byName(n)), n).toBe('colors');
  });
  it('own colors', () => {
    for (const n of ['Pride 2015', 'Noisefire', 'TV Simulator']) expect(effectColorKind(byName(n)), n).toBe('own');
  });
  it('trusts what the effect does over its metadata', () => {
    // WLED marks these as palette effects, but no palette changes them.
    for (const n of ['Two Dots', 'Oscillate', 'Drip']) {
      expect(byName(n).usesPalette, n).toBe(true);
      expect(effectUsesPalette(byName(n)), n).toBe(false);
    }
  });
  it('measured every strip effect but the ones that are random each run', () => {
    const missing = stripEffects(effects).filter((e) => !EFFECT_COLOR_USE[e.name]).map((e) => e.name);
    expect(missing.sort()).toEqual(['Image', 'Stream 2', 'Temperature']);
  });
  it('covers every strip effect', () => {
    const strip = stripEffects(effects);
    expect(strip.length).toBe(164);
    expect(new Set(strip.map(effectColorKind)).size).toBe(4);
  });
});

describe('visible color slots', () => {
  it('with a palette, only the slots the effect still paints', () => {
    // Chase fills its background from the palette and draws the dots in the third color,
    // or the foreground while the third color is black.
    expect(visibleColorSlots(byName('Chase'), true)).toEqual([0, 2]);
    expect(visibleColorSlots(byName('Running'), true)).toEqual([1]);
    expect(visibleColorSlots(byName('Glitter'), true)).toEqual([2]);
  });
  it('without a palette every slot the effect uses is shown', () => {
    expect(visibleColorSlots(byName('Chase'), false)).toEqual([0, 1, 2]);
    expect(visibleColorSlots(byName('Solid'), true)).toEqual([0]);
  });
  it('palette-only effects show nothing with a palette, and all three with just my colors', () => {
    expect(visibleColorSlots(byName('Colorwaves'), true)).toEqual([]);
    // "Just my colors" is WLED's Colors Only palette, made from all three slots.
    expect(visibleColorSlots(byName('Colorwaves'), false)).toEqual([0, 1, 2]);
  });
  it('falls back to the metadata for effects that were not measured', () => {
    const fake: EffectMeta = { ...byName('Chase'), name: 'Not in 16.0.1' };
    expect(visibleColorSlots(fake, true)).toEqual([1, 2]);
    expect(effectColorKind(fake)).toBe('palette-colors');
  });
  it('labels in words', () => {
    expect(colorSlotLabel('Fx')).toBe('Effect color');
    expect(colorSlotLabel('2')).toBe('Color 2');
    expect(colorSlotLabel('Glitter color')).toBe('Glitter color');
    expect(slotLabel(byName('Rainbow'), 1)).toBe('Background');
  });
});
