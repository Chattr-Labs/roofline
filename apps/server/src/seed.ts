// Sample content for a first run: a few named palettes and looks, a schedule, a playlist.
// In mock mode also a sample map so the house preview has something to draw.

import { bandedStops, defaultSegmentLook, sampleHousePositions, type Look, type Palette, type RGB } from '@roofline/shared';
import type { Db } from './db.ts';

const RED: RGB = [255, 59, 48];
const WHITE: RGB = [255, 255, 255];
const BLUE: RGB = [0, 61, 165]; // a deep royal blue
const WARM: RGB = [255, 190, 110];
const ORANGE: RGB = [255, 138, 31];
const GOLD: RGB = [255, 195, 77];
const RUST: RGB = [229, 72, 46];

export function seedSampleContent(db: Db) {
  if (db.listLooks().length > 0 || db.listPalettes().length > 0) return false;
  const rooflines = db.listRooflines();
  const upper = rooflines.find((r) => r.order === 0)?.id ?? 'upper';
  const lower = rooflines.find((r) => r.order === 1)?.id ?? 'lower';

  const pal = (id: string, name: string, colors: RGB[], repeats = 1): Palette => ({
    id,
    name,
    stops: bandedStops(colors, repeats),
    deviceSlot: null,
    synced: false,
  });
  const palettes = [
    pal('candy-cane', 'Candy cane', [RED, WHITE]),
    pal('game-day-blue', 'Game day blue', [BLUE, WHITE]),
    pal('harvest', 'Harvest', [ORANGE, GOLD, RUST]),
    pal('fourth-of-july', 'Fourth of July', [RED, WHITE, [61, 123, 255]]),
  ];
  for (const p of palettes) db.savePalette(p);

  const solid = (c: RGB) => defaultSegmentLook({ fx: 0, colors: [c, [0, 0, 0], [0, 0, 0]] });
  const chase = (paletteId: string, sx = 90) =>
    defaultSegmentLook({ fx: 28, sx, ix: 60, source: { kind: 'palette', paletteId }, colors: [WHITE, [0, 0, 0], [0, 0, 0]] });
  const twinkle = (paletteId: string) =>
    defaultSegmentLook({ fx: 80, sx: 80, ix: 140, source: { kind: 'palette', paletteId }, colors: [WARM, [0, 0, 0], [0, 0, 0]] });

  const looks: Look[] = [
    { id: 'candy-over-warm', name: 'Candy cane over warm white', segments: { [upper]: chase('candy-cane'), [lower]: solid(WARM) }, sameAs: {} },
    { id: 'warm-white', name: 'Warm white', segments: { [upper]: solid(WARM) }, sameAs: { [lower]: upper } },
    { id: 'game-day', name: 'Game day', segments: { [upper]: chase('game-day-blue', 120) }, sameAs: { [lower]: upper } },
    { id: 'harvest', name: 'Harvest', segments: { [upper]: twinkle('harvest') }, sameAs: { [lower]: upper } },
    { id: 'fourth-of-july', name: 'Fourth of July', segments: { [upper]: chase('fourth-of-july', 70) }, sameAs: { [lower]: upper } },
  ];
  for (const l of looks) db.saveLook(l);

  db.saveRule({
    id: 'christmas',
    priority: 1,
    target: { kind: 'look', id: 'candy-over-warm' },
    match: { kind: 'holiday-range', from: { kind: 'thanksgiving-us', offset: 1 }, to: { kind: 'fixed', month: 1, day: 1 } },
    enabled: true,
    color: '#FF3B30',
  });
  db.saveRule({
    id: 'harvest',
    priority: 2,
    target: { kind: 'look', id: 'harvest' },
    match: { kind: 'range', from: { month: 10, day: 15 }, to: { month: 10, day: 31 } },
    enabled: true,
    color: '#FF8A1F',
  });
  db.saveRule({
    id: 'july',
    priority: 3,
    target: { kind: 'look', id: 'fourth-of-july' },
    match: { kind: 'range', from: { month: 7, day: 1 }, to: { month: 7, day: 5 } },
    enabled: true,
    color: '#3D7BFF',
  });
  db.saveRule({
    id: 'game-day',
    priority: 0,
    target: { kind: 'look', id: 'game-day' },
    match: { kind: 'trigger', name: 'game-day' },
    enabled: true,
    color: '#FFFFFF',
  });

  db.savePlaylist({
    id: 'fall-rotation',
    name: 'Fall rotation',
    steps: [
      { lookId: 'harvest', duration: 600 },
      { lookId: 'game-day', duration: 300 },
      { lookId: 'warm-white', duration: 300 },
    ],
    order: 'in-order',
    transition: 2,
    end: 'repeat',
  });

  db.saveSettings({ ...db.getSettings(), fallbackLookId: 'warm-white' });
  return true;
}

/** Mock mode: LEDs laid along the stand-in house outline (same shape the mock camera sees). */
export function seedSampleMap(db: Db) {
  if (db.listMapPoints().length > 0) return false;
  const rooflines = [...db.listRooflines()].sort((a, b) => a.start - b.start);
  if (rooflines.length === 0) return false;
  // Same 2:1 frame the mock camera renders, so arc-length spacing matches.
  const pos = sampleHousePositions(
    rooflines.map((r) => r.count),
    2,
    1,
  ).map((p) => ({ x: p.x / 2, y: p.y }));
  let i = 0;
  const points = [];
  for (const r of rooflines) {
    for (let k = 0; k < r.count; k++, i++) points.push({ index: r.start + k, x: pos[i].x, y: pos[i].y, estimated: false });
  }
  db.replaceMapPoints(points);
  return true;
}
