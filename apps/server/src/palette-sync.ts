// Upload Roofline palettes to WLED as custom palettes (paletteN.json).
//
// WLED loads custom palettes from palette0.json upward, so slots must stay contiguous.
// Roofline must never overwrite a palette it did not create (the owner's palettes 0..3 are
// used by their presets). It keeps a ledger of exactly what it last uploaded to each slot and
// only writes a slot when:
//   - the controller still holds Roofline's own upload there, or
//   - the slot is new: past every existing palette file.
// If the controller's files cannot be listed or read, nothing is written.

import { fromWledPaletteFile, toHex, toWledPaletteFile, type Palette } from '@roofline/shared';
import type { Db } from './db.ts';
import type { Logger } from './log.ts';
import type { WledClient } from './wled-client.ts';

const LEDGER_KEY = 'paletteUploads';

/** slot -> normalised content Roofline last uploaded there. */
type Ledger = Record<string, string>;

const normalise = (stops: Palette['stops']) => JSON.stringify(toWledPaletteFile({ stops }));

/** Kept for callers: a deleted palette's slot becomes reusable automatically (it stays in the ledger). */
export function releaseSlot(_db: Db, _slot: number | null) {}

/** Returns true if anything changed. */
export async function syncPalettes(db: Db, client: WledClient, log: Logger, _version: string | null): Promise<boolean> {
  if (!client.online) return false;
  let files: Array<{ name: string }>;
  try {
    files = await client.listFiles();
  } catch (e) {
    log.warn(`palette sync skipped: cannot list the controller's files (${(e as Error).message})`);
    return false;
  }
  const onDevice = new Set(
    files.map((f) => /^\/?palette(\d+)\.json$/.exec(f.name)?.[1]).filter((x): x is string => x !== undefined).map(Number),
  );
  const ledger: Ledger = db.getKv<Ledger>(LEDGER_KEY, {});
  const palettes = db.listPalettes();
  let changed = false;

  const deviceContent = new Map<number, string | null>();
  const readSlot = async (slot: number): Promise<string | null> => {
    if (!deviceContent.has(slot)) {
      const raw = await client.readFile(`palette${slot}.json`);
      deviceContent.set(slot, raw ? normalise(fromWledPaletteFile(raw)) : null);
    }
    return deviceContent.get(slot)!;
  };
  /** Does the slot hold Roofline's own, untouched upload? */
  const mine = async (slot: number) => onDevice.has(slot) && ledger[slot] !== undefined && (await readSlot(slot)) === ledger[slot];
  const nextNew = () => {
    let i = 0;
    while (onDevice.has(i)) i++;
    return i;
  };
  const save = (p: Palette) => {
    db.savePalette(p);
    changed = true;
  };

  // 1. Check every synced palette against the controller.
  for (const p of palettes) {
    if (p.deviceSlot === null) continue;
    const slot = p.deviceSlot;
    const want = normalise(p.stops);
    if (!onDevice.has(slot)) {
      if (p.synced) {
        log.warn(`palette "${p.name}" is missing from controller slot ${slot}; will upload again`);
        save({ ...p, synced: false });
      }
      continue;
    }
    const have = await readSlot(slot);
    if (have === null) {
      log.warn(`palette sync skipped: cannot read palette${slot}.json`);
      return changed;
    }
    if (ledger[slot] === undefined && have === want) {
      // Uploaded by an earlier version without a ledger: adopt it.
      ledger[slot] = want;
      db.setKv(LEDGER_KEY, ledger);
    } else if (ledger[slot] !== have) {
      // Someone else's palette is in this slot now (controller replaced, edited in WLED): leave it alone.
      log.warn(`controller slot ${slot} no longer holds Roofline's "${p.name}"; it will move to a new slot`);
      save({ ...p, deviceSlot: null, synced: false });
      continue;
    }
    if (p.synced !== (have === want)) save({ ...p, synced: have === want });
  }

  // 2. Upload palettes that are not on the controller.
  const current = db.listPalettes();
  const used = new Set(current.map((p) => p.deviceSlot).filter((s): s is number => s !== null));
  for (const p of current) {
    if (p.synced && p.deviceSlot !== null) continue;
    let slot: number | null = p.deviceSlot;
    if (slot !== null && !(await mine(slot)) && !(!onDevice.has(slot) && slot === nextNew())) slot = null;
    if (slot === null) {
      // Reuse a slot Roofline owns that no palette uses any more, else append.
      for (const s of Object.keys(ledger).map(Number).sort((a, b) => a - b)) {
        if (!used.has(s) && (await mine(s))) {
          slot = s;
          break;
        }
      }
      slot ??= nextNew();
    }
    if (slot >= 129) {
      log.warn(`no free custom palette slot for "${p.name}"`);
      continue;
    }
    const content = normalise(p.stops);
    try {
      await client.uploadFile(`/palette${slot}.json`, content);
    } catch (e) {
      log.warn(`palette upload failed for "${p.name}": ${(e as Error).message}`);
      continue;
    }
    onDevice.add(slot);
    used.add(slot);
    deviceContent.set(slot, content);
    ledger[slot] = content;
    db.setKv(LEDGER_KEY, ledger);
    save({ ...p, deviceSlot: slot, synced: true });
    log.info(`uploaded palette "${p.name}" to slot ${slot} (${p.stops.map((s) => toHex(s.color)).join(' ')})`);
  }
  return changed;
}
