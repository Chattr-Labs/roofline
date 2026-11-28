// look + rooflines -> one complete WLED /json/state payload.
//
// Rules (HANDOFF section 6):
// - Every apply carries every roofline's full segment config: bounds, effect, every slider,
//   every option, palette, all three color slots, on, bri, sel. Nothing is inherited.
// - Every segment id Roofline does not use is sent with stop: 0 so it is removed.
// - No preset ids, no reliance on "selected" segments.

import type { Look, Palette, RGB, Roofline, SegmentLook } from './types.ts';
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
}

export interface CompileResult {
  state: WledStateOut;
  warnings: string[];
}

const clampByte = (n: number) => Math.max(0, Math.min(255, Math.round(Number.isFinite(n) ? n : 0)));
const cleanRGB = (c: RGB | undefined): RGB => [clampByte(c?.[0] ?? 0), clampByte(c?.[1] ?? 0), clampByte(c?.[2] ?? 0)];

/** Rooflines in the order their WLED segments are numbered: by first LED. */
export function segmentOrder(rooflines: Roofline[]): Roofline[] {
  return [...rooflines].sort((a, b) => a.start - b.start || a.order - b.order);
}

export function compileState(input: CompileInput): CompileResult {
  const warnings: string[] = [];
  const ordered = segmentOrder(input.rooflines);
  const paletteById = new Map(input.palettes.map((p) => [p.id, p]));
  const seg: Array<WledSegmentOut | WledSegmentDelete> = [];

  ordered.forEach((r, id) => {
    const look = input.segments[r.id] ?? OFF_SEGMENT;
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
      start: r.start,
      stop: r.start + r.count,
      grp: 1,
      spc: 0,
      of: 0,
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
      n: r.name,
    });
  });

  for (let id = ordered.length; id < Math.max(input.maxSegments, ordered.length); id++) {
    seg.push({ id, stop: 0 });
  }

  const bri = clampByte(input.brightness);
  const anyOn = ordered.some((r) => (input.segments[r.id] ?? OFF_SEGMENT).on);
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
    for (const k of ['start', 'stop', 'on', 'fx', 'sx', 'ix', 'pal', 'c1', 'c2', 'c3', 'o1', 'o2', 'o3', 'bri'] as const) {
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
