// Where an effect's colors come from, and which of its three color slots are worth showing.
// Worked out from WLED's own effect metadata (/json/fxdata), so it holds for every effect.

import type { EffectMeta } from './wled.ts';

/**
 * - `palette`: colors come only from the palette.
 * - `palette-colors`: the palette, plus a background or extra color the look sets.
 * - `colors`: no palette; the colors the look picks.
 * - `own`: makes its own colors; nothing to pick.
 */
export type EffectColorKind = 'palette' | 'palette-colors' | 'colors' | 'own';

export const EFFECT_COLOR_KINDS: Array<{ kind: EffectColorKind; label: string; hint: string }> = [
  { kind: 'palette', label: 'Palette', hint: 'Colors come only from the palette' },
  { kind: 'palette-colors', label: 'Palette + colors', hint: 'The palette, plus a background or extra color you set' },
  { kind: 'colors', label: 'Your colors', hint: 'Ignores palettes and uses the colors you pick' },
  { kind: 'own', label: 'Own colors', hint: 'Makes its own colors; nothing to pick' },
];

const DEFAULT_COLOR_LABELS = ['Foreground', 'Background', 'Third color'];

/**
 * Color slots the effect paints even with a palette. A palette replaces the foreground
 * (slot 0) unless the effect names that slot itself ("Fg", "1", "Bg"...).
 */
export function slotsWithPalette(meta: EffectMeta): number[] {
  return [0, 1, 2].filter((i) => !!meta.colors[i] && (i > 0 || meta.colors[0] !== DEFAULT_COLOR_LABELS[0]));
}

export function effectColorKind(meta: EffectMeta): EffectColorKind {
  if (meta.usesPalette) return slotsWithPalette(meta).length ? 'palette-colors' : 'palette';
  return meta.colors.some(Boolean) ? 'colors' : 'own';
}

/**
 * Slots to show in the look editor. `usingPalette` is true when the look picks a palette
 * (not "just my colors"); then the slots the palette replaces are left out.
 */
export function visibleColorSlots(meta: EffectMeta, usingPalette: boolean): number[] {
  const all = [0, 1, 2].filter((i) => !!meta.colors[i]);
  if (!meta.usesPalette || !usingPalette) return all;
  return slotsWithPalette(meta);
}

const SHORT_LABELS: Record<string, string> = {
  '1': 'Color 1',
  '2': 'Color 2',
  '3': 'Color 3',
  Fg: 'Foreground',
  Bg: 'Background',
  Fx: 'Effect color',
  Cx: 'Extra color',
  L: 'Left',
  R: 'Right',
};

/** WLED's terse color slot labels ("Fx", "1", "Bg") in words. */
export function colorSlotLabel(label: string): string {
  return SHORT_LABELS[label] ?? label;
}

/** Effects that work on a strip of lights (WLED's 2D matrix-only effects are left out). */
export function stripEffects(effects: EffectMeta[]): EffectMeta[] {
  return effects.filter((e) => !e.hidden && !(e.flags.includes('2') && !e.flags.includes('1')));
}

/** Hand-picked groups for browsing (WLED effect ids). */
export const EFFECT_GROUPS: Record<'Calm' | 'Moving' | 'Sparkly', number[]> = {
  Calm: [0, 2, 12, 65, 63, 67, 110, 83, 84, 88],
  Moving: [3, 13, 15, 28, 37, 52, 54, 76, 41, 10, 92, 64, 9, 78],
  Sparkly: [17, 20, 21, 49, 51, 74, 80, 81, 87, 106, 42, 18, 143],
};
