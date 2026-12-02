// Previews that run WLED's real effect code (packages/fx-wasm) in the browser.
//
// The WebAssembly module holds one global WLED strip, so every preview on screen shares it:
// each registers a block of LEDs and its segments, one animation loop ticks the strip, and each
// preview reads its own slice. WLED allows 32 segments in total.

import {
  compileState,
  toWledPaletteFile,
  type Palette,
  type Roofline,
  type Section,
  type SegmentLook,
  type WledSegmentOut,
} from '@roofline/shared';
import type { FxEngine } from '@roofline/fx-wasm';

const STRIP = 4096;
export const MAX_SEGMENTS = 32;
const FX_VERSION = '16.0.1';

interface Slot {
  id: number;
  leds: number;
  offset: number;
  segments: WledSegmentOut[];
  /** False when the slot did not fit (LED or segment budget): callers fall back to the approximation. */
  fits: boolean;
}

type Listener = () => void;

class FxPreview {
  private engine: FxEngine | null = null;
  private loading: Promise<FxEngine | null> | null = null;
  private slots = new Map<number, Slot>();
  private nextId = 1;
  private frame: Uint8Array | null = null;
  private frameAt = -1;
  private dirty = false;
  private forceApply = false;
  private paletteKey = '';
  failed = false;
  /** While true every preview holds its last frame (see hold()). */
  held = false;
  private readyListeners = new Set<Listener>();

  load(): Promise<FxEngine | null> {
    this.loading ??= import('@roofline/fx-wasm')
      .then((m) => m.createFxEngine(STRIP))
      .then((e) => {
        this.engine = e;
        this.dirty = true;
        for (const l of this.readyListeners) l();
        return e;
      })
      .catch((err) => {
        console.warn('WLED effect engine unavailable, using the approximate preview', err);
        this.failed = true;
        return null;
      });
    return this.loading;
  }

  get ready() {
    return !!this.engine;
  }

  onReady(l: Listener) {
    this.readyListeners.add(l);
    return () => this.readyListeners.delete(l);
  }

  /** Palettes as custom palette files, slot = index (preview only, independent of the controller). */
  setPalettes(palettes: Palette[]) {
    const key = JSON.stringify(palettes.map((p) => p.stops));
    if (key === this.paletteKey || !this.engine) return;
    this.paletteKey = key;
    this.engine.setCustomPalettes(Object.fromEntries(palettes.slice(0, 120).map((p, i) => [i, toWledPaletteFile(p)])));
    // WLED resets a segment's palette to 0 if it pointed at a palette that did not exist yet.
    this.forceApply = true;
    this.dirty = true;
  }

  register(leds: number): number {
    const id = this.nextId++;
    const used = [...this.slots.values()].reduce((a, s) => Math.max(a, s.offset + s.leds), 0);
    let offset = used;
    if (offset + leds > STRIP) {
      // Compact: re-pack all slots from 0.
      offset = 0;
      for (const s of this.slots.values()) {
        s.offset = offset;
        offset += s.leds;
      }
    }
    this.slots.set(id, { id, leds, offset, segments: [], fits: offset + leds <= STRIP });
    this.dirty = true;
    void this.load();
    return id;
  }

  unregister(id: number) {
    this.slots.delete(id);
    this.dirty = true;
  }

  /** Segments with start/stop relative to the slot. */
  setSegments(id: number, segments: WledSegmentOut[]) {
    const slot = this.slots.get(id);
    if (!slot) return;
    const next = segments.filter((s) => s.stop > s.start);
    if (JSON.stringify(next) === JSON.stringify(slot.segments)) return;
    slot.segments = next;
    this.dirty = true;
  }

  private apply() {
    if (!this.engine || !this.dirty) return;
    this.dirty = false;
    const seg: WledSegmentOut[] = [];
    for (const s of this.slots.values()) {
      s.fits = s.offset + s.leds <= STRIP && seg.length + s.segments.length <= MAX_SEGMENTS;
      if (!s.fits) continue;
      for (const g of s.segments) seg.push({ ...g, id: seg.length, start: s.offset + g.start, stop: s.offset + Math.min(g.stop, s.leds) });
    }
    // Changing segments can allocate (and grow wasm memory): never reuse a frame from before.
    this.frameAt = -1;
    if (this.forceApply) {
      // Re-send every palette even if unchanged: point at 0 first so WLED applies it again.
      this.forceApply = false;
      this.engine.setState({ seg: seg.map((g) => ({ ...g, pal: 0 })) });
    }
    this.engine.setState({ seg });
  }

  /**
   * Freeze every preview on its last frame, e.g. while a speed slider is dragged: WLED works out
   * an effect's position from time x speed, so each speed change mid-drag jumps the animation.
   */
  hold(on: boolean) {
    this.held = on;
  }

  /** The slot's pixels at time `ms` (performance.now()). Ticks the strip at most once per frame. */
  read(id: number, ms: number): Uint8Array | null {
    const slot = this.slots.get(id);
    if (!slot || !this.engine) return null;
    if (this.held && this.frame && slot.fits) return this.frame.subarray(slot.offset * 3, (slot.offset + slot.leds) * 3);
    this.apply();
    if (!slot.fits) return null;
    if (ms !== this.frameAt) {
      this.frame = this.engine.tick(ms);
      this.frameAt = ms;
    }
    return this.frame!.subarray(slot.offset * 3, (slot.offset + slot.leds) * 3);
  }
}

export const fxPreview = new FxPreview();

/** Compile looks into preview segments for rooflines (relative LED positions as on the controller). */
export function previewSegments(
  segments: Record<string, SegmentLook | null | undefined>,
  rooflines: Roofline[],
  palettes: Palette[],
  sections: Section[] = [],
  sectionSegments: Record<string, SegmentLook | null | undefined> = {},
): WledSegmentOut[] {
  const { state } = compileState({
    sections,
    sectionSegments,
    rooflines,
    segments,
    palettes: palettes.map((p, i) => ({ ...p, deviceSlot: i })),
    power: true,
    brightness: 255,
    transition: 0,
    maxSegments: MAX_SEGMENTS, // like the controller (WLED on ESP32: 32)
    wledVersion: FX_VERSION,
  });
  return state.seg.filter((s): s is WledSegmentOut => 'fx' in s);
}

/** LEDs on an effect card strip (the effect picker and the Looks page use the same length). */
export const CARD_LEDS = 48;

/** One plain segment (for effect cards). */
export function cardSegment(len: number, seg: SegmentLook, palettes: Palette[]): WledSegmentOut {
  const one: Roofline = { id: 'card', name: '', start: 0, count: len, order: 0 };
  return previewSegments({ card: seg }, [one], palettes)[0];
}
