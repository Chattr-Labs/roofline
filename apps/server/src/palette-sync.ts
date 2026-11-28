// Upload Roofline palettes to WLED as custom palettes (paletteN.json).
//
// WLED loads custom palettes from palette0.json upward and stops at the first missing file,
// so slots must stay contiguous. Roofline never overwrites a slot it does not own (the owner's
// existing palettes 0..3 stay untouched); it appends after them and reuses its own freed slots.

import { fromWledPaletteFile, toHex, toWledPaletteFile, type Palette } from '@roofline/shared';
import type { Db } from './db.ts';
import type { Logger } from './log.ts';
import type { WledClient } from './wled-client.ts';

const FREE_KEY = 'paletteFreeSlots';

export function freeSlots(db: Db): number[] {
  return db.getKv<number[]>(FREE_KEY, []);
}

/** Mark a deleted palette's slot as reusable. The file stays so later slots keep loading. */
export function releaseSlot(db: Db, slot: number | null) {
  if (slot === null) return;
  const set = new Set(freeSlots(db));
  set.add(slot);
  db.setKv(FREE_KEY, [...set].sort((a, b) => a - b));
}

const sameStops = (a: Palette['stops'], b: Palette['stops']) =>
  JSON.stringify(toWledPaletteFile({ stops: a })) === JSON.stringify(toWledPaletteFile({ stops: b }));

/** Returns true if anything changed. */
export async function syncPalettes(db: Db, client: WledClient, log: Logger, _version: string | null): Promise<boolean> {
  if (!client.online) return false;
  const files = await client.listFiles();
  const onDevice = new Set(
    files.map((f) => /^\/?palette(\d+)\.json$/.exec(f.name)?.[1]).filter((x): x is string => x !== undefined).map(Number),
  );
  const palettes = db.listPalettes();
  const owned = new Set<number>([...palettes.map((p) => p.deviceSlot).filter((s): s is number => s !== null), ...freeSlots(db)]);
  let changed = false;

  // Verify synced palettes are really on the device (controller replaced or factory reset).
  for (const p of palettes) {
    if (p.deviceSlot === null || !p.synced) continue;
    if (!onDevice.has(p.deviceSlot)) {
      log.warn(`palette "${p.name}" missing from controller slot ${p.deviceSlot}; will upload again`);
      p.synced = false;
      db.savePalette(p);
      changed = true;
      continue;
    }
    const content = await client.readFile(`palette${p.deviceSlot}.json`);
    if (!content || !sameStops(fromWledPaletteFile(content), p.stops)) {
      p.synced = false;
      db.savePalette(p);
      changed = true;
    }
  }

  const free = freeSlots(db).filter((s) => onDevice.has(s));
  const nextNew = () => {
    let i = 0;
    while (onDevice.has(i)) i++;
    return i;
  };

  for (const p of palettes) {
    if (p.synced && p.deviceSlot !== null) continue;
    let slot = p.deviceSlot;
    // A slot that someone else now owns, or that would leave a gap, is reassigned.
    if (slot !== null && ((onDevice.has(slot) && !owned.has(slot)) || (!onDevice.has(slot) && slot !== nextNew()))) slot = null;
    if (slot === null) {
      slot = free.shift() ?? nextNew();
      if (slot >= 129) {
        log.warn(`no free custom palette slot for "${p.name}"`);
        continue;
      }
    }
    try {
      await client.uploadFile(`/palette${slot}.json`, JSON.stringify(toWledPaletteFile(p)));
      onDevice.add(slot);
      owned.add(slot);
      p.deviceSlot = slot;
      p.synced = true;
      db.savePalette(p);
      db.setKv(
        FREE_KEY,
        freeSlots(db).filter((s) => s !== slot),
      );
      changed = true;
      log.info(`uploaded palette "${p.name}" to slot ${slot} (${p.stops.map((s) => toHex(s.color)).join(' ')})`);
    } catch (e) {
      log.warn(`palette upload failed for "${p.name}": ${(e as Error).message}`);
    }
  }
  return changed;
}
