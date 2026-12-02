import {
  SLOT_PALETTES,
  cssColor,
  paletteCss,
  resolveLookSegment,
  segmentOrder,
  simulateSegment,
  type BuiltinPalette,
  type EffectMeta,
  type Look,
  type Palette,
  type PaletteStop,
  type RGB,
  type Roofline,
  type SegmentLook,
  effectUsesPalette,
} from '@roofline/shared';

export interface PreviewContext {
  palettes: Palette[];
  builtins: BuiltinPalette[];
  effects: EffectMeta[];
}

/** The colour stops WLED would use for a segment. */
export function segmentStops(seg: SegmentLook, ctx: PreviewContext): PaletteStop[] {
  const cols = seg.colors;
  if (seg.source.kind === 'palette') {
    const id = seg.source.paletteId;
    const p = ctx.palettes.find((x) => x.id === id);
    return p ? p.stops : SLOT_PALETTES[5](cols);
  }
  if (seg.source.kind === 'builtin') {
    const pal = seg.source.pal;
    if (SLOT_PALETTES[pal]) return SLOT_PALETTES[pal](cols);
    const b = ctx.builtins.find((x) => x.id === pal);
    if (b?.stops) return b.stops;
    return [
      { pos: 0, color: [255, 0, 0] },
      { pos: 128, color: [0, 255, 0] },
      { pos: 255, color: [0, 0, 255] },
    ];
  }
  return SLOT_PALETTES[5](cols);
}

const isBlack = (c: RGB) => c[0] + c[1] + c[2] === 0;

/** CSS background for a one-roofline swatch. */
export function segmentSwatch(seg: SegmentLook | null | undefined, ctx: PreviewContext): string {
  if (!seg || !seg.on) return '#39424F';
  if (seg.fx === 0) return cssColor(seg.colors[0]);
  const meta = ctx.effects[seg.fx];
  if (meta && !effectUsesPalette(meta)) {
    const cols = seg.colors.filter((c, i) => i === 0 || !isBlack(c));
    if (cols.length === 1) return cssColor(cols[0]);
    return `linear-gradient(90deg, ${cols.map((c, i) => `${cssColor(c)} ${(i / cols.length) * 100}% ${((i + 1) / cols.length) * 100}%`).join(', ')})`;
  }
  if (seg.source.kind === 'colors') {
    const cols = seg.colors.filter((c, i) => i === 0 || !isBlack(c));
    if (cols.length === 1) return cssColor(cols[0]);
    return `linear-gradient(90deg, ${cols.map((c, i) => `${cssColor(c)} ${(i / cols.length) * 100}% ${((i + 1) / cols.length) * 100}%`).join(', ')})`;
  }
  return paletteCss(segmentStops(seg, ctx));
}

/** Swatch for a look on its first roofline (used in look lists). */
export function lookSwatch(look: Look | undefined, rooflines: Roofline[], ctx: PreviewContext): string {
  if (!look || rooflines.length === 0) return '#39424F';
  const first = [...rooflines].sort((a, b) => a.order - b.order)[0];
  return segmentSwatch(resolveLookSegment(look, first.id, rooflines), ctx);
}

export function effectName(fx: number, ctx: PreviewContext): string {
  return ctx.effects[fx]?.name ?? (fx === 0 ? 'Solid' : `Effect ${fx}`);
}

/** "Upper: Chase · Lower: Solid", or "Both: Twinkle". */
export function lookSummary(look: Look, rooflines: Roofline[], ctx: PreviewContext): string {
  const ordered = [...rooflines].sort((a, b) => a.order - b.order);
  const parts = ordered.map((r) => ({ r, seg: resolveLookSegment(look, r.id, rooflines) }));
  const names = parts.map((p) => (p.seg.on ? effectName(p.seg.fx, ctx) : 'Off'));
  if (parts.length > 1 && parts.every((p) => JSON.stringify(p.seg) === JSON.stringify(parts[0].seg))) {
    return `${parts.length === 2 ? 'Both' : 'All'}: ${names[0]}`;
  }
  return parts.map((p, i) => `${p.r.name}: ${names[i]}`).join(' · ');
}

/** Simulate a full frame for segments (by roofline id). */
export function simulateFrame(
  segments: Record<string, SegmentLook | null | undefined>,
  rooflines: Roofline[],
  ledCount: number,
  t: number,
  ctx: PreviewContext,
  out?: Uint8Array,
): Uint8Array {
  const buf = out && out.length === ledCount * 3 ? out : new Uint8Array(ledCount * 3);
  buf.fill(0);
  for (const r of segmentOrder(rooflines)) {
    const seg = segments[r.id];
    if (!seg || !seg.on) continue;
    const colors = seg.colors;
    const stops = segmentStops(seg, ctx);
    simulateSegment(
      { fx: seg.fx, sx: seg.sx, ix: seg.ix, colors, stops, bri: seg.bri / 255, on: true, rev: seg.rev, grp: seg.grp, spc: seg.spc, of: seg.of },
      Math.min(r.count, ledCount - r.start),
      t,
      buf,
      r.start,
    );
  }
  return buf;
}

/** Resolve a look into segments per roofline. */
export function lookSegments(look: Look | undefined, rooflines: Roofline[]): Record<string, SegmentLook | null> {
  const out: Record<string, SegmentLook | null> = {};
  for (const r of rooflines) out[r.id] = look ? resolveLookSegment(look, r.id, rooflines) : null;
  return out;
}

export function totalLeds(rooflines: Roofline[], ledCount: number | null): number {
  return Math.max(ledCount ?? 0, ...rooflines.map((r) => r.start + r.count));
}
