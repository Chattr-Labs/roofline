// Where an effect's colors come from, and which of its three color slots are worth showing.
// WLED's metadata (/json/fxdata) can't say: Chase, for one, labels all three slots, then fills
// its background from the palette and draws the dots in the foreground color. So the answer is
// measured by running WLED's code (EFFECT_COLOR_USE), with the metadata as a fallback for
// effects that aren't in the table (another firmware release).

import type { EffectMeta } from './wled.ts';
import { EFFECT_COLOR_USE, type EffectColorUse } from './effect-colors.ts';

/**
 * - `palette`: colors come only from the palette.
 * - `palette-colors`: the palette, plus one or more colors the look sets.
 * - `colors`: no palette; the colors the look picks.
 * - `own`: makes its own colors; nothing to pick.
 */
export type EffectColorKind = 'palette' | 'palette-colors' | 'colors' | 'own';

export const EFFECT_COLOR_KINDS: Array<{ kind: EffectColorKind; label: string; hint: string }> = [
  { kind: 'palette', label: 'Palette', hint: 'Colors come only from the palette' },
  { kind: 'palette-colors', label: 'Palette + colors', hint: 'The palette, plus colors you set' },
  { kind: 'colors', label: 'Your colors', hint: 'Ignores palettes and uses the colors you pick' },
  { kind: 'own', label: 'Own colors', hint: 'Makes its own colors; nothing to pick' },
];

const DEFAULT_COLOR_LABELS = ['Foreground', 'Background', 'Third color'];

/** Measured color use, or a guess from the metadata for effects that weren't measured. */
export function effectColorUse(meta: EffectMeta): EffectColorUse {
  const measured = EFFECT_COLOR_USE[meta.name];
  if (measured) return measured;
  const labeled = [0, 1, 2].filter((i) => !!meta.colors[i]);
  // Guess: a palette replaces the foreground unless the effect names that slot itself.
  const withPalette = labeled.filter((i) => i > 0 || meta.colors[0] !== DEFAULT_COLOR_LABELS[0]);
  return { palette: meta.usesPalette, withPalette, withColors: labeled };
}

/** Whether picking a palette changes the effect. */
export function effectUsesPalette(meta: EffectMeta): boolean {
  return effectColorUse(meta).palette;
}

export function effectColorKind(meta: EffectMeta): EffectColorKind {
  const u = effectColorUse(meta);
  if (u.palette) return u.withPalette.length ? 'palette-colors' : 'palette';
  return u.withColors.length || meta.colors.some(Boolean) ? 'colors' : 'own';
}

/**
 * Slots to show in the look editor. `usingPalette` is true when the look picks a palette
 * (not "just my colors"); then only the slots the effect still paints are shown.
 */
export function visibleColorSlots(meta: EffectMeta, usingPalette: boolean): number[] {
  const u = effectColorUse(meta);
  if (u.palette && usingPalette) return u.withPalette;
  // "Just my colors" (or no palette): anything measured, plus slots WLED labels, which some
  // effects only reach in a rare phase or with an option on.
  return [0, 1, 2].filter((i) => u.withColors.includes(i) || !!meta.colors[i]);
}

/** A slot's name in words, with WLED's default name when the effect doesn't label it. */
export function slotLabel(meta: EffectMeta, i: number): string {
  return colorSlotLabel(meta.colors[i] ?? DEFAULT_COLOR_LABELS[i]);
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
