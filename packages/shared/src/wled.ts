// Shapes of the WLED JSON API that Roofline reads and writes. Verified against WLED 16.0.1
// (see packages/mock-wled/fixtures/wled-16.0.1). Only the fields Roofline uses are typed.

import type { RGB } from './types.ts';

export interface WledSegmentOut {
  id: number;
  start: number;
  stop: number;
  grp: number;
  spc: number;
  of: number;
  on: boolean;
  frz: boolean;
  bri: number;
  fx: number;
  sx: number;
  ix: number;
  c1: number;
  c2: number;
  c3: number;
  o1: boolean;
  o2: boolean;
  o3: boolean;
  pal: number;
  col: [RGB, RGB, RGB];
  sel: boolean;
  rev: boolean;
  mi: boolean;
  set: number;
  si: number;
  m12: number;
  bm: number;
  n: string;
}

/** A segment slot Roofline does not use; `stop: 0` deletes it on the controller. */
export interface WledSegmentDelete {
  id: number;
  stop: 0;
}

export interface WledStateOut {
  on: boolean;
  bri: number;
  /** Units of 100 ms. */
  transition: number;
  mainseg: number;
  seg: Array<WledSegmentOut | WledSegmentDelete>;
}

export interface WledSegmentIn {
  id: number;
  start: number;
  stop: number;
  len?: number;
  on: boolean;
  bri: number;
  fx: number;
  sx: number;
  ix: number;
  c1?: number;
  c2?: number;
  c3?: number;
  o1?: boolean;
  o2?: boolean;
  o3?: boolean;
  pal: number;
  col: number[][];
  rev?: boolean;
  mi?: boolean;
  grp?: number;
  spc?: number;
  of?: number;
  n?: string;
  [k: string]: unknown;
}

export interface WledStateIn {
  on: boolean;
  bri: number;
  transition: number;
  ps: number;
  pl: number;
  mainseg?: number;
  seg: WledSegmentIn[];
  [k: string]: unknown;
}

export interface WledInfo {
  ver: string;
  vid: number;
  name: string;
  leds: {
    count: number;
    rgbw: boolean;
    maxseg: number;
    seglc?: number[];
    lc?: number;
    [k: string]: unknown;
  };
  fxcount: number;
  palcount: number;
  cpalcount?: number;
  cpalmax?: number;
  live?: boolean;
  arch?: string;
  brand?: string;
  product?: string;
  [k: string]: unknown;
}

/** Palette id of WLED's "* Colors Only" built-in (color slots 1, 2, 3 in bands). */
export const PAL_COLORS_ONLY = 5;
/** Palette id of "* Color 1". */
export const PAL_COLOR_1 = 2;

/**
 * Palette id of a custom palette stored in `palette{slot}.json`.
 * WLED 16.0 numbers custom palettes counting down from 200 (verified on 16.0.1:
 * palette0.json -> 200, palette3.json -> 197). Older releases counted down from 255.
 */
export function customPaletteId(slot: number, wledVersion: string | null): number {
  const major = parseMajor(wledVersion);
  const base = major !== null && major < 16 ? 255 : 200;
  return base - slot;
}

export function customPaletteSlot(pal: number, wledVersion: string | null): number | null {
  const major = parseMajor(wledVersion);
  const base = major !== null && major < 16 ? 255 : 200;
  const slot = base - pal;
  return slot >= 0 && slot < 129 ? slot : null;
}

function parseMajor(v: string | null): number | null {
  if (!v) return null;
  const m = /^(\d+)\./.exec(v);
  return m ? Number(m[1]) : null;
}

/** Parsed per-effect metadata from /json/fxdata. */
export interface EffectMeta {
  id: number;
  name: string;
  /** Labels for sx, ix, c1, c2, c3, o1, o2, o3. null = control unused. "!" replaced with default label. */
  sliders: Array<string | null>;
  /** Labels for the three color slots; null = unused. */
  colors: Array<string | null>;
  usesPalette: boolean;
  /** Flags such as "1" (1D), "2" (2D), "v" (volume), "f" (frequency). */
  flags: string;
  /** Effect defaults WLED would apply with fxdef. Roofline never asks for them, but shows them as starting values. */
  defaults: Record<string, number>;
  /** Reserved / hidden entries ("RSVD", "-") */
  hidden: boolean;
}

const SLIDER_KEYS = ['sx', 'ix', 'c1', 'c2', 'c3', 'o1', 'o2', 'o3'] as const;
const DEFAULT_SLIDER_LABELS = ['Speed', 'Intensity', 'Custom 1', 'Custom 2', 'Custom 3', 'Option 1', 'Option 2', 'Option 3'];
const DEFAULT_COLOR_LABELS = ['Foreground', 'Background', 'Third color'];

export function parseFxData(names: string[], fxdata: string[]): EffectMeta[] {
  return names.map((name, id) => {
    const raw = (fxdata[id] ?? '').replace(/^@/, '');
    const [sl = '', co = '', pa = '', fl = '', de = ''] = raw.split(';');
    const hidden = name === 'RSVD' || name === '-' || name === '';
    // Solid (fx 0) has empty metadata but uses color 1 and no palette.
    const isSolid = id === 0;
    const sliderParts = sl.split(',');
    const sliders = SLIDER_KEYS.map((_, i) => {
      if (raw === '' && !isSolid) return i < 2 ? DEFAULT_SLIDER_LABELS[i] : null;
      const p = sliderParts[i];
      if (p === undefined || p === '') return null;
      return p === '!' ? DEFAULT_SLIDER_LABELS[i] : p;
    });
    const colorParts = co.split(',');
    const colors = [0, 1, 2].map((i) => {
      if (raw === '') return i === 0 ? DEFAULT_COLOR_LABELS[0] : isSolid ? null : DEFAULT_COLOR_LABELS[i];
      const p = colorParts[i];
      if (p === undefined || p === '') return null;
      return p === '!' ? DEFAULT_COLOR_LABELS[i] : p;
    });
    const usesPalette = raw === '' ? !isSolid : pa !== '';
    const defaults: Record<string, number> = {};
    for (const kv of de.split(',')) {
      const [k, v] = kv.split('=');
      if (k && v !== undefined && !Number.isNaN(Number(v))) defaults[k.trim()] = Number(v);
    }
    return { id, name, sliders, colors, usesPalette, flags: fl, defaults, hidden };
  });
}
