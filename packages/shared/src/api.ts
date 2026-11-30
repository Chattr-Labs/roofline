// Shapes exchanged between the Roofline server and the web app.

import type {
  Controller,
  Look,
  MapPoint,
  Palette,
  PaletteStop,
  Playlist,
  Roofline,
  Runtime,
  ScheduleRule,
  Section,
  Settings,
  TargetRef,
} from './types.ts';

export type ShowingSource = 'manual' | 'schedule' | 'fallback' | 'try' | 'none';

export interface ShowingEntry {
  target: TargetRef | null;
  /** The look actually on this roofline now (the current step when a playlist runs). */
  lookId: string | null;
  source: ShowingSource;
  playlist?: { stepIndex: number; stepEndsAt: string | null };
}

export interface AppSnapshot {
  controller: Controller & { online: boolean; error: string | null; mock: boolean };
  rooflines: Roofline[];
  sections: Section[];
  looks: Look[];
  palettes: Palette[];
  playlists: Playlist[];
  rules: ScheduleRule[];
  settings: Settings;
  runtime: Runtime;
  /** rooflineId -> what is on it */
  showing: Record<string, ShowingEntry>;
  /** Are the lights on right now (as Roofline wants them)? */
  lightsOn: boolean;
  schedule: {
    scheduledOn: boolean;
    /** Whether onAt/offAt describe an evening or a morning window. */
    window: 'evening' | 'morning';
    onAt: string;
    offAt: string;
    nextEdge: string;
    ruleId: string | null;
  };
  /** Set when WLED's state differs from what Roofline last sent. */
  outside: { changed: boolean; details: string[] };
  tryOut: { until: string; label: string } | null;
  warnings: string[];
  map: { hasMap: boolean; photo: { url: string; width: number; height: number } | null };
  /** Home Assistant over MQTT. */
  mqtt: { configured: boolean; connected: boolean };
}

export interface BuiltinPalette {
  id: number;
  name: string;
  /** Stops when known; slot-based palettes ("* Color 1") have none. */
  stops: PaletteStop[] | null;
  slotBased: boolean;
}

export interface MapData {
  points: MapPoint[];
  photo: { url: string; width: number; height: number } | null;
  sections: Section[];
}

/** WebSocket messages server -> browser. */
export type ServerMessage =
  | { type: 'snapshot'; snapshot: AppSnapshot }
  | { type: 'live'; rgb: string /* base64 RGB bytes, one triple per LED */; n: number }
  | { type: 'scan'; status: ScanStatus };

export interface ScanStatus {
  active: boolean;
  /** Index of the frame currently shown on the lights, or -1. */
  frame: number;
  totalFrames: number;
  /** Increments every time a frame is confirmed on the lights. */
  seq: number;
}

/** Body for POST /api/show */
export interface ShowRequest {
  target: TargetRef;
  /** Which rooflines; omitted = all. */
  rooflineIds?: string[];
}
