import { describe, expect, it } from 'vitest';
import { simulateSegment, type RGB } from '../src/index.ts';

const red: RGB = [255, 0, 0];
const lit = (seg: { grp?: number; spc?: number; of?: number; rev?: boolean }, len: number) => {
  const out = new Uint8Array(len * 3).fill(7);
  simulateSegment({ fx: 0, sx: 128, ix: 128, colors: [red, red, red], stops: [], bri: 1, on: true, ...seg }, len, 0, out);
  return Array.from({ length: len }, (_, i) => (out[i * 3] === 255 ? 1 : 0)).join('');
};

describe('simulateSegment grouping', () => {
  it('lights every LED by default', () => {
    expect(lit({}, 6)).toBe('111111');
  });
  it('lights groups of grp with spc dark between, like WLED', () => {
    expect(lit({ grp: 2, spc: 1 }, 9)).toBe('110110110');
    expect(lit({ grp: 1, spc: 2 }, 7)).toBe('1001001');
  });
  it('shifts the pattern by of LEDs, wrapping at the end', () => {
    expect(lit({ grp: 2, spc: 1, of: 1 }, 9)).toBe('011011011');
    expect(lit({ grp: 1, spc: 2, of: -1 }, 6)).toBe('001001');
  });
});
