import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { colorSlotLabel, effectColorKind, parseFxData, stripEffects, visibleColorSlots, type EffectMeta } from '../src/index.ts';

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
  it('palette plus a background or extra color', () => {
    for (const n of ['Chase', 'Twinkle', 'Theater', 'Glitter', 'Sparkle Dark']) expect(effectColorKind(byName(n)), n).toBe('palette-colors');
  });
  it('picked colors, no palette', () => {
    for (const n of ['Solid', 'Solid Pattern Tri']) expect(effectColorKind(byName(n)), n).toBe('colors');
  });
  it('own colors', () => {
    for (const n of ['Pride 2015', 'Noisefire']) expect(effectColorKind(byName(n)), n).toBe('own');
  });
  it('covers every strip effect', () => {
    const strip = stripEffects(effects);
    expect(strip.length).toBe(164);
    expect(new Set(strip.map(effectColorKind)).size).toBe(4);
  });
});

describe('visible color slots', () => {
  it('a palette replaces the foreground but not the background', () => {
    expect(visibleColorSlots(byName('Chase'), true)).toEqual([1, 2]);
    expect(visibleColorSlots(byName('Running'), true)).toEqual([1]);
  });
  it('without a palette every slot the effect uses is shown', () => {
    expect(visibleColorSlots(byName('Chase'), false)).toEqual([0, 1, 2]);
    expect(visibleColorSlots(byName('Solid'), true)).toEqual([0]);
  });
  it('named foreground slots stay with a palette', () => {
    expect(visibleColorSlots(byName('Chase 3'), true)).toEqual([0, 1, 2]);
    expect(visibleColorSlots(byName('Colorwaves'), true)).toEqual([]);
  });
  it('labels in words', () => {
    expect(colorSlotLabel('Fx')).toBe('Effect color');
    expect(colorSlotLabel('2')).toBe('Color 2');
    expect(colorSlotLabel('Glitter color')).toBe('Glitter color');
  });
});
