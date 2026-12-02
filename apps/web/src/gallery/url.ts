// The whole look in the gallery's URL, so a setup can be shared.
//   #fx=28&src=p0&c=ff1e14-ffffff-000000&sx=128&ix=128&c1=128&c2=128&c3=16&o=000[&bri&grp&spc&of]
// src: c = just my colors, p<n> = named palette n, b<id> = WLED palette id. Older links used
// pal=<WLED palette id> and left the sliders out (then the effect's defaults apply).

import { defaultSegmentLook, fromHex, toHex, type RGB, type SegmentLook } from '@roofline/shared';
import { BUILTINS, HOLIDAY_PALETTES, PRESETS } from './data.ts';

const SLIDER_KEYS = ['sx', 'ix', 'c1', 'c2', 'c3'] as const;

function sourceCode(s: SegmentLook['source']): string {
  if (s.kind === 'palette') return `p${Math.max(0, HOLIDAY_PALETTES.findIndex((p) => p.id === s.paletteId))}`;
  if (s.kind === 'builtin') return `b${s.pal}`;
  return 'c';
}

function parseSource(code: string | null): SegmentLook['source'] | null {
  const m = code?.match(/^(c|p|b)(\d*)$/);
  if (!m) return null;
  if (m[1] === 'c') return m[2] ? null : { kind: 'colors' };
  if (!m[2]) return null;
  const n = Number(m[2]);
  if (m[1] === 'p') return HOLIDAY_PALETTES[n] ? { kind: 'palette', paletteId: HOLIDAY_PALETTES[n].id } : null;
  return BUILTINS[n] ? { kind: 'builtin', pal: n } : null;
}

/** The gallery's first URLs only had `pal`: WLED palette ids, with custom palettes at 200..197. */
function legacySource(pal: number): SegmentLook['source'] | null {
  if (pal === 5) return { kind: 'colors' };
  if (pal >= 197 && pal <= 200) return { kind: 'palette', paletteId: HOLIDAY_PALETTES[200 - pal].id };
  return BUILTINS[pal] ? { kind: 'builtin', pal } : null;
}

const int = (v: string | null, min: number, max: number): number | null => {
  if (v === null || v === '' || !/^\d+$/.test(v)) return null;
  return Math.min(max, Math.max(min, Number(v)));
};

/** The look in the URL, and whether it says the sliders (otherwise the effect's defaults apply). */
export function parseLookHash(hash: string): { seg: SegmentLook; hasSliders: boolean } {
  const p = new URLSearchParams(hash.replace(/^#/, ''));
  const seg = defaultSegmentLook({ fx: 28, colors: PRESETS[0].colors });
  const fx = int(p.get('fx'), 0, 255);
  if (fx !== null) seg.fx = fx;
  const c = p.get('c')?.split('-');
  if (c?.length === 3 && c.every((x) => /^[0-9a-f]{6}$/i.test(x))) seg.colors = c.map(fromHex) as [RGB, RGB, RGB];
  const legacy = int(p.get('pal'), 0, 255);
  seg.source = parseSource(p.get('src')) ?? (legacy !== null ? legacySource(legacy) : null) ?? seg.source;
  let hasSliders = false;
  for (const k of SLIDER_KEYS) {
    const v = int(p.get(k), 0, k === 'c3' ? 31 : 255);
    if (v !== null) {
      seg[k] = v;
      hasSliders = true;
    }
  }
  const o = p.get('o');
  if (o && /^[01]{3}$/.test(o)) [seg.o1, seg.o2, seg.o3] = [...o].map((b) => b === '1');
  seg.bri = int(p.get('bri'), 1, 255) ?? seg.bri;
  seg.grp = int(p.get('grp'), 1, 255) ?? seg.grp;
  seg.spc = int(p.get('spc'), 0, 255) ?? seg.spc;
  seg.of = int(p.get('of'), 0, 9999) ?? seg.of;
  return { seg, hasSliders };
}

export function lookHash(seg: SegmentLook): string {
  const p = new URLSearchParams();
  p.set('fx', String(seg.fx));
  p.set('src', sourceCode(seg.source));
  p.set('c', seg.colors.map(toHex).join('-'));
  for (const k of SLIDER_KEYS) p.set(k, String(seg[k]));
  p.set('o', [seg.o1, seg.o2, seg.o3].map((b) => (b ? '1' : '0')).join(''));
  if (seg.bri !== 255) p.set('bri', String(seg.bri));
  if (seg.grp !== 1) p.set('grp', String(seg.grp));
  if (seg.spc !== 0) p.set('spc', String(seg.spc));
  if (seg.of !== 0) p.set('of', String(seg.of));
  return `#${p}`;
}
