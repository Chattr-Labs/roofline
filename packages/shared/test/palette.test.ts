import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { bandedStops, fromWledPaletteFile, paletteCss, samplePalette, toWledPaletteFile } from '../src/index.ts';

describe('palette files', () => {
  it('round-trips the real controller palette format', () => {
    const raw = JSON.parse(readFileSync(new URL('../../mock-wled/fixtures/wled-16.0.1/palette1.json', import.meta.url), 'utf8'));
    const stops = fromWledPaletteFile(raw);
    expect(stops[0]).toEqual({ pos: 0, color: [0xf0, 0x28, 0x36] });
    expect(toWledPaletteFile({ stops })).toEqual(raw);
  });
  it('adds end stops WLED requires', () => {
    const f = toWledPaletteFile({ stops: [{ pos: 40, color: [255, 0, 0] }] });
    expect(f.palette).toEqual([0, 'ff0000', 40, 'ff0000', 255, 'ff0000']);
  });
  it('samples with linear blending', () => {
    const s = [{ pos: 0, color: [0, 0, 0] as [number, number, number] }, { pos: 255, color: [255, 255, 255] as [number, number, number] }];
    expect(samplePalette(s, 0)).toEqual([0, 0, 0]);
    expect(samplePalette(s, 255)).toEqual([255, 255, 255]);
    expect(samplePalette(s, 51)[0]).toBe(51);
  });
  it('builds hard bands', () => {
    const s = bandedStops([[255, 0, 0], [255, 255, 255]]);
    expect(samplePalette(s, 10)).toEqual([255, 0, 0]);
    expect(samplePalette(s, 200)).toEqual([255, 255, 255]);
    expect(paletteCss(s)).toContain('linear-gradient');
  });
});
