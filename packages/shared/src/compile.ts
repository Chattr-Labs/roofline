// look + rooflines -> one complete WLED /json/state payload.
//
// Rules (HANDOFF section 6):
// - Every apply carries every roofline's full segment config: bounds, effect, every slider,
//   every option, grouping/spacing/offset, palette, all three color slots, on, bri, sel.
//   Nothing is inherited.
// - Every segment id Roofline does not use is sent with stop: 0 so it is removed.
// - No preset ids, no reliance on "selected" segments.

import type { Look, Palette, RGB, Roofline, Section, SegmentLook } from './types.ts';
import {
  PAL_COLORS_ONLY,
  customPaletteId,
  type WledSegmentDelete,
  type WledSegmentOut,
  type WledStateOut,
} from './wled.ts';

export const OFF_SEGMENT: SegmentLook = Object.freeze({
  on: false,
  fx: 0,
  sx: 128,
  ix: 128,
  c1: 128,
  c2: 128,
  c3: 16,
  o1: false,
  o2: false,
  o3: false,
  source: { kind: 'colors' },
  colors: [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ],
  bri: 255,
  rev: false,
  mi: false,
  grp: 1,
  spc: 0,
  of: 0,
}) as SegmentLook;

export function defaultSegmentLook(overrides: Partial<SegmentLook> = {}): SegmentLook {
  return {
    on: true,
    fx: 0,
    sx: 128,
    ix: 128,
    c1: 128,
    c2: 128,
    c3: 16,
    o1: false,
    o2: false,
    o3: false,
    source: { kind: 'colors' },
    colors: [
      [255, 170, 90],
      [0, 0, 0],
      [0, 0, 0],
    ],
    bri: 255,
    rev: false,
    mi: false,
    grp: 1,
    spc: 0,
    of: 0,
    ...overrides,
  };
}

/**
 * What a look does on one roofline. Follows "same as" links; a roofline the look does not
 * mention (added after the look was made) copies the first roofline the look does define.
 */
export function resolveLookSegment(look: Look, rooflineId: string, rooflines: Roofline[]): SegmentLook {
  const seen = new Set<string>();
  let id = rooflineId;
  while (look.sameAs[id] && !seen.has(id)) {
    seen.add(id);
    id = look.sameAs[id];
  }
  const direct = look.segments[id];
  if (direct) return direct;
  const ordered = [...rooflines].sort((a, b) => a.order - b.order);
  for (const r of ordered) {
    if (look.segments[r.id] && !look.sameAs[r.id]) return look.segments[r.id];
  }
  const any = Object.values(look.segments)[0];
  return any ?? defaultSegmentLook();
}

export interface CompileInput {
  rooflines: Roofline[];
  /** rooflineId -> what it shows. Missing or null means that roofline is dark. */
  segments: Record<string, SegmentLook | null | undefined>;
  palettes: Palette[];
  power: boolean;
  /** Master brightness 0..255, already capped. */
  brightness: number;
  /** Seconds. */
  transition: number;
  /** info.leds.maxseg; ids at or above rooflines.length up to this are deleted. */
  maxSegments: number;
  wledVersion: string | null;
  /** Named sections (absolute LED ranges inside a roofline). */
  sections?: Section[];
  /** sectionId -> its own look, overriding its roofline over that range. */
  sectionSegments?: Record<string, SegmentLook | null | undefined>;
}

export interface CompileResult {
  state: WledStateOut;
  warnings: string[];
}

const clampByte = (n: number) => Math.max(0, Math.min(255, Math.round(Number.isFinite(n) ? n : 0)));
const cleanRGB = (c: RGB | undefined): RGB => [clampByte(c?.[0] ?? 0), clampByte(c?.[1] ?? 0), clampByte(c?.[2] ?? 0)];

const mod = (n: number, m: number) => ((n % m) + m) % m;

/**
 * WLED grouping for one segment of `len` LEDs: grp 1..255, spc 0..255, and the offset wrapped
 * into 0..len-1, which is how WLED stores and reports it. `align` shifts the pattern by that
 * many LEDs modulo one group plus its gap, so a roofline split around a section keeps lighting
 * the same bulbs on both sides.
 */
export function segmentGeometry(look: Pick<SegmentLook, 'grp' | 'spc' | 'of'>, len: number, align = 0): { grp: number; spc: number; of: number } {
  const grp = Math.max(1, clampByte(look.grp));
  const spc = clampByte(look.spc);
  const shift = Number.isFinite(look.of) ? Math.round(look.of) : 0;
  return { grp, spc, of: len > 0 ? mod(shift + mod(align, grp + spc), len) : 0 };
}

/** Rooflines in the order their WLED segments are numbered: by first LED. */
export function segmentOrder(rooflines: Roofline[]): Roofline[] {
  return [...rooflines].sort((a, b) => a.start - b.start || a.order - b.order);
}

export function compileState(input: CompileInput): CompileResult {
  const warnings: string[] = [];
  const ordered = segmentOrder(input.rooflines);
  const paletteById = new Map(input.palettes.map((p) => [p.id, p]));
  const seg: Array<WledSegmentOut | WledSegmentDelete> = [];

  // Each roofline becomes one WLED segment, or several when sections have their own look:
  // the roofline's look fills the gaps, each overriding section gets its own segment.
  // `align` is the piece's start relative to its roofline's, for pieces showing the roofline's look.
  const pieces: Array<{ start: number; stop: number; look: SegmentLook; name: string; owner: string; align: number }> = [];
  for (const r of ordered) {
    const base = input.segments[r.id] ?? OFF_SEGMENT;
    const end = r.start + r.count;
    const overrides = (input.sections ?? [])
      .filter((sec) => sec.rooflineId === r.id && input.sectionSegments?.[sec.id])
      .map((sec) => ({ sec, start: Math.max(r.start, sec.first), stop: Math.min(end, sec.last + 1) }))
      .filter((o) => o.stop > o.start)
      .sort((a, b) => a.start - b.start);
    let cursor = r.start;
    for (const o of overrides) {
      if (o.start < cursor) {
        warnings.push(`${r.name}: section "${o.sec.name}" overlaps another section and was skipped`);
        continue;
      }
      if (o.start > cursor) pieces.push({ start: cursor, stop: o.start, look: base, name: r.name, owner: r.name, align: r.start - cursor });
      // A roofline switched off keeps its sections off too.
      const own = base.on ? (input.sectionSegments![o.sec.id] as SegmentLook) : base;
      pieces.push({ start: o.start, stop: o.stop, look: own, name: o.sec.name, owner: r.name, align: own === base ? r.start - o.start : 0 });
      cursor = o.stop;
    }
    if (cursor < end || overrides.length === 0) pieces.push({ start: cursor, stop: end, look: base, name: r.name, owner: r.name, align: r.start - cursor });
  }
  const limit = Math.max(input.maxSegments, ordered.length);
  if (pieces.length > limit) {
    warnings.push(`Too many sections for the controller (${pieces.length} segments, limit ${limit}); section colors are left out`);
    pieces.length = 0;
    for (const r of ordered) pieces.push({ start: r.start, stop: r.start + r.count, look: input.segments[r.id] ?? OFF_SEGMENT, name: r.name, owner: r.name, align: 0 });
  }

  pieces.forEach((piece, id) => {
    const look = piece.look;
    const r = { name: piece.owner };
    let pal = PAL_COLORS_ONLY;
    let colors = look.colors;
    if (look.source.kind === 'builtin') {
      pal = clampByte(look.source.pal);
    } else if (look.source.kind === 'palette') {
      const p = paletteById.get(look.source.paletteId);
      if (!p) {
        warnings.push(`${r.name}: palette ${look.source.paletteId} no longer exists; showing the look's colors instead`);
      } else if (p.deviceSlot === null) {
        warnings.push(`${r.name}: palette "${p.name}" is not on the controller yet; showing its colors instead`);
        colors = paletteFallbackColors(p);
      } else {
        pal = customPaletteId(p.deviceSlot, input.wledVersion);
      }
    }
    seg.push({
      id,
      start: piece.start,
      stop: piece.stop,
      ...segmentGeometry(look, piece.stop - piece.start, piece.align),
      on: look.on,
      frz: false,
      bri: clampByte(look.bri),
      fx: Math.max(0, Math.round(look.fx)),
      sx: clampByte(look.sx),
      ix: clampByte(look.ix),
      c1: clampByte(look.c1),
      c2: clampByte(look.c2),
      c3: Math.max(0, Math.min(31, Math.round(look.c3))),
      o1: !!look.o1,
      o2: !!look.o2,
      o3: !!look.o3,
      pal,
      col: [cleanRGB(colors[0]), cleanRGB(colors[1]), cleanRGB(colors[2])],
      sel: true,
      rev: !!look.rev,
      mi: !!look.mi,
      set: 0,
      si: 0,
      m12: 0,
      bm: 0,
      n: piece.name,
    });
  });

  for (let id = pieces.length; id < Math.max(input.maxSegments, pieces.length); id++) {
    seg.push({ id, stop: 0 });
  }

  const bri = clampByte(input.brightness);
  const anyOn = pieces.some((p) => p.look.on);
  return {
    state: {
      on: input.power && bri > 0 && anyOn,
      bri: Math.max(1, bri),
      transition: Math.max(0, Math.round(input.transition * 10)),
      mainseg: 0,
      seg,
    },
    warnings,
  };
}

/** First three distinct colors of a palette, used when it cannot be uploaded. */
export function paletteFallbackColors(p: Palette): [RGB, RGB, RGB] {
  const out: RGB[] = [];
  for (const s of p.stops) {
    if (!out.some((c) => c[0] === s.color[0] && c[1] === s.color[1] && c[2] === s.color[2])) out.push(s.color);
    if (out.length === 3) break;
  }
  while (out.length < 3) out.push(out[0] ?? [0, 0, 0]);
  return [out[0], out[1], out[2]];
}

/** Master brightness from user percentage and cap. */
export function masterBrightness(percent: number, cap: number): number {
  const p = Math.max(0, Math.min(100, percent));
  return clampByte((p / 100) * Math.max(1, Math.min(255, cap)));
}

/**
 * Fields of a segment that Roofline controls, for detecting changes made outside Roofline.
 * Returns human-readable differences between what was sent and what the controller reports.
 */
export function diffAgainstDevice(
  sent: WledStateOut,
  device: { on: boolean; bri: number; seg: Array<Record<string, unknown>> },
): string[] {
  const diffs: string[] = [];
  if (sent.on !== device.on) diffs.push(`power is ${device.on ? 'on' : 'off'}`);
  if (sent.on && Math.abs(sent.bri - device.bri) > 1) diffs.push(`brightness is ${device.bri}`);
  const sentSegs = sent.seg.filter((s): s is WledSegmentOut => 'fx' in s);
  if (device.seg.length !== sentSegs.length) diffs.push(`controller has ${device.seg.length} segments`);
  for (const s of sentSegs) {
    const d = device.seg.find((x) => x.id === s.id);
    if (!d) {
      diffs.push(`segment ${s.id} is missing`);
      continue;
    }
    for (const k of ['start', 'stop', 'grp', 'spc', 'of', 'on', 'fx', 'sx', 'ix', 'pal', 'c1', 'c2', 'c3', 'o1', 'o2', 'o3', 'bri'] as const) {
      if (d[k] !== undefined && d[k] !== s[k]) diffs.push(`${s.n}: ${k} is ${String(d[k])}, expected ${String(s[k])}`);
    }
    const dc = d.col as number[][] | undefined;
    if (dc) {
      for (let i = 0; i < 3; i++) {
        const a = s.col[i];
        const b = dc[i] ?? [];
        if (a[0] !== b[0] || a[1] !== b[1] || a[2] !== b[2]) {
          diffs.push(`${s.n}: color ${i + 1} changed`);
          break;
        }
      }
    }
  }
  return diffs;
}
