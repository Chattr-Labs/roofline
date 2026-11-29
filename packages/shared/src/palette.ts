import type { Palette, PaletteStop, RGB } from './types.ts';

export const toHex = (c: RGB) => c.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');

export function fromHex(hex: string): RGB {
  const h = hex.replace('#', '').trim();
  const full = h.length === 3 ? h.split('').map((x) => x + x).join('') : h.padEnd(6, '0').slice(0, 6);
  return [parseInt(full.slice(0, 2), 16) || 0, parseInt(full.slice(2, 4), 16) || 0, parseInt(full.slice(4, 6), 16) || 0];
}

export const cssColor = (c: RGB) => `#${toHex(c)}`;

/** Sorted, clamped stops with first at 0 and last at 255 (WLED requires both ends). */
export function normalizeStops(stops: PaletteStop[]): PaletteStop[] {
  const s = stops
    .map((x) => ({ pos: Math.max(0, Math.min(255, Math.round(x.pos))), color: x.color }))
    .sort((a, b) => a.pos - b.pos);
  if (s.length === 0) return [{ pos: 0, color: [0, 0, 0] }, { pos: 255, color: [0, 0, 0] }];
  if (s[0].pos !== 0) s.unshift({ pos: 0, color: s[0].color });
  if (s[s.length - 1].pos !== 255) s.push({ pos: 255, color: s[s.length - 1].color });
  return s;
}

/** WLED's custom palette file format: {"palette":[pos,"rrggbb",pos,"rrggbb",...]}. */
export function toWledPaletteFile(p: Pick<Palette, 'stops'>): { palette: Array<number | string> } {
  const out: Array<number | string> = [];
  for (const s of normalizeStops(p.stops)) out.push(s.pos, toHex(s.color));
  return { palette: out };
}

export function fromWledPaletteFile(json: unknown): PaletteStop[] {
  const arr = (json as { palette?: unknown[] })?.palette;
  if (!Array.isArray(arr)) return [];
  const stops: PaletteStop[] = [];
  for (let i = 0; i + 1 < arr.length; i += 2) {
    const pos = Number(arr[i]);
    const c = arr[i + 1];
    if (typeof c === 'string') stops.push({ pos, color: fromHex(c) });
  }
  // Also accept the [pos, r, g, b] flat form.
  if (stops.length === 0 && arr.length % 4 === 0) {
    for (let i = 0; i < arr.length; i += 4) stops.push({ pos: Number(arr[i]), color: [Number(arr[i + 1]), Number(arr[i + 2]), Number(arr[i + 3])] });
  }
  return stops;
}

/** Colour at position 0..255, linearly blended like WLED's gradient palettes. */
export function samplePalette(stops: PaletteStop[], pos: number): RGB {
  const s = normalizeStops(stops);
  const p = ((pos % 256) + 256) % 256;
  for (let i = 1; i < s.length; i++) {
    if (p <= s[i].pos) {
      const a = s[i - 1];
      const b = s[i];
      const t = b.pos === a.pos ? 1 : (p - a.pos) / (b.pos - a.pos);
      return [0, 1, 2].map((k) => Math.round(a.color[k] + (b.color[k] - a.color[k]) * t)) as RGB;
    }
  }
  return s[s.length - 1].color;
}

/** CSS linear-gradient for swatches. Hard stops are preserved. */
export function paletteCss(stops: PaletteStop[]): string {
  const s = normalizeStops(stops);
  if (s.every((x) => toHex(x.color) === toHex(s[0].color))) return cssColor(s[0].color);
  return `linear-gradient(90deg, ${s.map((x) => `${cssColor(x.color)} ${((x.pos / 255) * 100).toFixed(1)}%`).join(', ')})`;
}

/** Hard-banded palette from a list of colors, e.g. candy cane = red, white. */
export function bandedStops(colors: RGB[], repeats = 1): PaletteStop[] {
  const n = colors.length * repeats;
  const stops: PaletteStop[] = [];
  for (let i = 0; i < n; i++) {
    const c = colors[i % colors.length];
    const a = Math.round((i / n) * 255);
    const b = Math.round(((i + 1) / n) * 255) - (i === n - 1 ? 0 : 1);
    stops.push({ pos: a, color: c }, { pos: b, color: c });
  }
  return stops;
}

/** WLED built-in palette ids of the colour-slot based palettes ("* Color 1" etc.). */
export const SLOT_PALETTES: Record<number, (c: [RGB, RGB, RGB]) => PaletteStop[]> = {
  2: (c) => [{ pos: 0, color: c[0] }, { pos: 255, color: c[0] }],
  3: (c) => bandedStops([c[0], c[1]]),
  4: (c) => [{ pos: 0, color: c[2] }, { pos: 128, color: c[1] }, { pos: 255, color: c[0] }],
  5: (c) => bandedStops([c[0], c[1], c[2]]),
};
