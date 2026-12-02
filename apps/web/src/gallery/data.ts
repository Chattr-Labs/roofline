// The gallery's stand-ins for what the app gets from the server: WLED's built-in palettes (from the
// pinned firmware's fixtures), a few named palettes, and color ideas.

import { bandedStops, type BuiltinPalette, type Palette, type RGB } from '@roofline/shared';
import palNames from '../../../../packages/mock-wled/fixtures/wled-16.0.1/pal.json';
import palColors from '../../../../packages/mock-wled/fixtures/wled-16.0.1/palx-all.json';

export const PRESETS: Array<{ name: string; colors: [RGB, RGB, RGB] }> = [
  { name: 'Candy cane', colors: [[255, 30, 20], [255, 255, 255], [0, 0, 0]] },
  { name: 'Warm white', colors: [[255, 170, 90], [40, 20, 5], [0, 0, 0]] },
  { name: 'Blue and white', colors: [[0, 61, 165], [255, 255, 255], [0, 0, 0]] },
  { name: 'Halloween', colors: [[255, 90, 0], [120, 0, 200], [40, 255, 20]] },
  { name: 'Red, white and blue', colors: [[255, 30, 20], [255, 255, 255], [30, 70, 255]] },
  { name: 'Christmas', colors: [[255, 0, 0], [0, 200, 40], [255, 170, 60]] },
];

/** Named palettes, previewed as WLED custom palettes (the way Roofline uploads an owner's palettes). */
export const HOLIDAY_PALETTES: Palette[] = [
  { id: 'candy-cane', name: 'Candy cane', stops: bandedStops([[255, 30, 20], [255, 255, 255]]) },
  { id: 'blue-white', name: 'Blue and white', stops: bandedStops([[0, 61, 165], [255, 255, 255]]) },
  { id: 'harvest', name: 'Harvest', stops: bandedStops([[255, 138, 31], [255, 195, 77], [229, 72, 46]]) },
  { id: 'red-white-blue', name: 'Red, white and blue', stops: bandedStops([[255, 30, 20], [255, 255, 255], [30, 70, 255]]) },
].map((p, i) => ({ ...p, deviceSlot: i, synced: true }));

/** WLED's built-in palettes, as the server's /api/catalog lists them. */
export const BUILTINS: BuiltinPalette[] = (palNames as string[]).map((name, id) => {
  const raw = (palColors as Record<string, unknown>)[String(id)];
  const stops = Array.isArray(raw) && Array.isArray(raw[0]) ? (raw as number[][]).map(([pos, r, g, b]) => ({ pos, color: [r, g, b] as RGB })) : null;
  return { id, name, stops, slotBased: id >= 2 && id <= 5 };
});
