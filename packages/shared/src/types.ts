// Domain types shared by server and web. Nothing here assumes two rooflines.

export type RGB = [number, number, number];

export interface Controller {
  id: string;
  host: string;
  version: string | null;
  ledCount: number | null;
  rgbw: boolean;
  maxSegments: number;
  lastSeen: string | null;
}

export interface Roofline {
  id: string;
  name: string;
  /** First LED index on the controller (inclusive). */
  start: number;
  /** Number of LEDs. */
  count: number;
  /** Display order; 0 is shown first ("Upper"). */
  order: number;
}

export interface Section {
  id: string;
  rooflineId: string;
  name: string;
  /** Absolute LED indices, inclusive. */
  first: number;
  last: number;
}

export interface MapPoint {
  index: number;
  x: number;
  y: number;
  estimated: boolean;
}

export interface PaletteStop {
  /** 0..255 */
  pos: number;
  color: RGB;
}

export interface Palette {
  id: string;
  name: string;
  stops: PaletteStop[];
  /** WLED custom palette file slot (paletteN.json) this palette is synced to, or null. */
  deviceSlot: number | null;
  /** True once the device copy matches `stops`. */
  synced: boolean;
}

/** Where a segment's colors come from. */
export type ColorSource =
  /** A Roofline palette (uploaded to WLED as a custom palette). */
  | { kind: 'palette'; paletteId: string }
  /** A WLED built-in palette by id (only shown when the user asks for built-ins). */
  | { kind: 'builtin'; pal: number }
  /** Just the three color slots, using WLED's "* Colors Only" palette. */
  | { kind: 'colors' };

/** Everything one roofline does in a look. Every field is explicit so WLED defaults never leak in. */
export interface SegmentLook {
  on: boolean;
  fx: number;
  /** Speed 0..255 */
  sx: number;
  /** Intensity 0..255 */
  ix: number;
  c1: number;
  c2: number;
  c3: number;
  o1: boolean;
  o2: boolean;
  o3: boolean;
  source: ColorSource;
  colors: [RGB, RGB, RGB];
  /** Segment brightness 0..255, relative to master. */
  bri: number;
  rev: boolean;
  mi: boolean;
  /** Neighbouring lights that act as one pixel (WLED `grp`), 1..255. */
  grp: number;
  /** Lights left dark after each group (WLED `spc`), 0..255. */
  spc: number;
  /** Lights the pattern is shifted along the roofline (WLED `of`); wraps around the end. */
  of: number;
}

export interface Look {
  id: string;
  name: string;
  /** Per-roofline config. A roofline listed in `sameAs` ignores its entry here. */
  segments: Record<string, SegmentLook>;
  /** rooflineId -> rooflineId it copies ("Same as upper"). */
  sameAs: Record<string, string>;
  /** sectionId -> its own look over that stretch (e.g. a different color on each gable). */
  sections?: Record<string, SegmentLook>;
}

export type OrderMode = 'in-order' | 'shuffle';
export type EndBehavior = 'repeat' | 'hold-last';

export interface PlaylistStep {
  lookId: string;
  /** Seconds */
  duration: number;
}

export interface Playlist {
  id: string;
  name: string;
  steps: PlaylistStep[];
  order: OrderMode;
  /** Transition between steps in seconds (0 = cut). */
  transition: number;
  end: EndBehavior;
}

/** A thing that can be shown: a look or a playlist. */
export type TargetRef = { kind: 'look'; id: string } | { kind: 'playlist'; id: string };

export type DateMatch =
  /** Month/day range, inclusive, recurring every year. May wrap the new year. */
  | { kind: 'range'; from: MonthDay; to: MonthDay }
  /** A range relative to a named holiday, e.g. day after Thanksgiving to Jan 1. */
  | { kind: 'holiday-range'; from: HolidayDate; to: HolidayDate }
  /** Only active while Home Assistant (or the API) has the trigger switched on. */
  | { kind: 'trigger'; name: string }
  | { kind: 'always' };

export interface MonthDay {
  month: number; // 1..12
  day: number; // 1..31
}

export type HolidayDate =
  | { kind: 'fixed'; month: number; day: number; offset?: number }
  | { kind: 'thanksgiving-us'; offset?: number }
  | { kind: 'easter'; offset?: number };

export interface ScheduleRule {
  id: string;
  /** Lower number wins. */
  priority: number;
  target: TargetRef;
  match: DateMatch;
  enabled: boolean;
  /** Swatch color shown on the year strip. */
  color: string;
}

export type OnTime =
  | { kind: 'sunset'; offsetMinutes: number }
  | { kind: 'time'; at: string }; // "HH:MM"

export interface MorningTime {
  enabled: boolean;
  on: string;
  sunriseOffsetMinutes: number;
}

export interface Settings {
  onTime: OnTime;
  /** "HH:MM"; may be after midnight (e.g. "00:30") meaning next morning. */
  offTime: string;
  /** Off time on Friday and Saturday nights; null = same as offTime. */
  offTimeWeekend: string | null;
  /**
   * Morning lights: on at `on` ("HH:MM"), off at sunrise plus `sunriseOffsetMinutes`.
   * A morning whose sunrise comes before the on time has no window.
   */
  morning: MorningTime;
  latitude: number;
  longitude: number;
  timeZone: string;
  /** Who switches lights on and off. */
  powerOwner: 'app' | 'home-assistant';
  /** Look shown when no schedule rule matches. */
  fallbackLookId: string | null;
  /** Master brightness cap 1..255. User brightness 0..100% maps into 0..cap. */
  brightnessCap: number;
  /** Default transition in seconds when applying a look. */
  transition: number;
  /** Brightness used while scanning, 1..255 before the cap. */
  scanBrightness: number;
  /** WLED effect ids the owner actually uses, shown first in every effect picker. */
  favoriteEffects: number[];
  /** WLED built-in palette ids the owner starred; they join the palette list next to their own. */
  favoritePalettes: number[];
}

/** rooflineId -> what it shows. A playlist can be assigned to rooflines like a look. */
export type Assignment = Record<string, TargetRef>;

export interface Runtime {
  power: boolean;
  /** 0..100, percentage of the brightness cap */
  brightness: number;
  /** null = following the schedule. Set by a hand pick; cleared when the lights next turn off. */
  manual: Assignment | null;
  /** When the manual assignment was made (ISO), used as playlist start time. */
  manualSince: string | null;
  /** Per roofline: when its manual target was picked (a pick on one roofline must not restart another's playlist). */
  manualSinceBy?: Record<string, string>;
  /** Rooflines switched off on their own (Home Assistant per-roofline lights). */
  dark: string[];
  /** Schedule triggers currently on, e.g. "game-day". */
  triggers: string[];
  /** Set when the user turned lights on/off by hand; cleared at the next scheduled on/off edge. */
  powerOverride: boolean | null;
  /** The schedule edge at which powerOverride stops applying (ISO), even if the server was down then. */
  powerOverrideUntil?: string | null;
}
