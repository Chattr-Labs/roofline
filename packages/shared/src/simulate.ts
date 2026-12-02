// A rough stand-in for WLED's effects: the right colors with plausible motion. Used by the
// mock controller and by the in-browser preview until the WebAssembly build of WLED's real
// effect code exists (docs/architecture.md, WebAssembly effect previews). Both feed the same "RGB bytes per frame" renderer.

import { samplePalette } from './palette.ts';
import type { PaletteStop, RGB } from './types.ts';

export interface SimSegment {
  fx: number;
  sx: number;
  ix: number;
  colors: RGB[];
  /** Resolved palette stops for effects that use a palette. */
  stops: PaletteStop[];
  /** 0..1 */
  bri: number;
  on: boolean;
  rev?: boolean;
  /** WLED grouping, spacing and offset; defaults 1, 0, 0. */
  grp?: number;
  spc?: number;
  of?: number;
}

const hash = (n: number) => {
  const s = Math.sin(n * 12.9898) * 43758.5453;
  return s - Math.floor(s);
};

/** Write `physLen` LEDs of `seg` at time `t` (seconds) into `out` starting at LED `start`. */
export function simulateSegment(seg: SimSegment, physLen: number, t: number, out: Uint8Array, start = 0) {
  const { fx, sx, ix } = seg;
  // Like WLED: the effect runs on one virtual pixel per group, each lights `grp` LEDs followed
  // by `spc` dark ones, and the whole pattern is rotated by `of` LEDs.
  const grp = Math.max(1, Math.round(seg.grp ?? 1));
  const spc = Math.max(0, Math.round(seg.spc ?? 0));
  const step = grp + spc;
  const of = physLen > 0 ? ((Math.round(seg.of ?? 0) % physLen) + physLen) % physLen : 0;
  if (spc > 0) out.fill(0, start * 3, (start + physLen) * 3);
  const len = Math.ceil(physLen / step);
  const col = [seg.colors[0] ?? [0, 0, 0], seg.colors[1] ?? [0, 0, 0], seg.colors[2] ?? [0, 0, 0]] as RGB[];
  const speed = 0.05 + (sx / 255) * 1.5;
  for (let k = 0; k < len; k++) {
    let c: RGB = [0, 0, 0];
    let lvl = 1;
    if (!seg.on) c = [0, 0, 0];
    else if (fx === 0) c = col[0];
    else if (fx === 1) c = Math.floor(t * (1 + speed * 4)) % 2 ? col[0] : col[1];
    else if (fx === 2 || fx === 12) {
      c = seg.stops.length ? samplePalette(seg.stops, (k * 4) % 256) : col[0];
      lvl = 0.15 + 0.85 * (0.5 + 0.5 * Math.sin(t * speed * 3));
    } else if (fx === 3 || fx === 55) {
      const p = (t * speed * 0.4) % 2;
      const edge = (p % 1) * len;
      c = (p < 1 ? k < edge : k >= edge) ? col[0] : col[1];
    } else if (fx === 17 || fx === 20 || fx === 49 || fx === 51 || fx === 74 || fx === 80 || fx === 81 || fx === 87 || fx === 106) {
      // twinkle / sparkle family: background plus palette-colored twinkles that fade
      const rate = 0.6 + speed * 2;
      const phase = t * rate + hash(k) * 10;
      const cycle = Math.floor(phase);
      const f = phase - cycle;
      const lit = hash(k * 7.13 + cycle * 3.7) < 0.15 + (ix / 255) * 0.6;
      const tw = samplePalette(seg.stops.length ? seg.stops : [{ pos: 0, color: col[0] }, { pos: 255, color: col[0] }], Math.floor(hash(k + cycle) * 255));
      const bg = fx === 20 ? col[1] : ([Math.round(col[1][0] * 0.3), Math.round(col[1][1] * 0.3), Math.round(col[1][2] * 0.3)] as RGB);
      const a = lit ? Math.sin(f * Math.PI) : 0;
      c = [0, 1, 2].map((j) => Math.round(bg[j] * (1 - a) + tw[j] * a)) as RGB;
    } else if (fx === 76) {
      // meteor
      const head = (t * speed * 60) % (len + 20);
      const d = head - k;
      const tail = 4 + (ix / 255) * 20;
      lvl = d >= 0 && d < tail ? 1 - d / tail : 0;
      c = samplePalette(seg.stops, (k * 3) % 256);
    } else {
      // chase / running / palette flow: palette scrolling along the strip
      const width = 4 + Math.round((ix / 255) * 28);
      const pos = ((k / width) * 64 + t * speed * 80) % 256;
      c = seg.stops.length ? samplePalette(seg.stops, pos) : col[0];
    }
    const b = seg.bri * lvl;
    const first = (seg.rev ? len - 1 - k : k) * step;
    for (let j = first; j < first + grp && j < physLen; j++) {
      const i = start + ((j + of) % physLen);
      out[i * 3] = Math.round(c[0] * b);
      out[i * 3 + 1] = Math.round(c[1] * b);
      out[i * 3 + 2] = Math.round(c[2] * b);
    }
  }
}
