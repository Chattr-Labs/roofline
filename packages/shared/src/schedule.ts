// Pure schedule logic. The server calls `evaluateSchedule` once a minute and on every relevant
// event; nothing here reads the clock or the database.

import type { DateMatch, HolidayDate, MonthDay, Playlist, ScheduleRule, Settings, TargetRef } from './types.ts';

// ---------- time zone helpers ----------

export interface LocalParts {
  year: number;
  month: number; // 1..12
  day: number;
  hour: number;
  minute: number;
  /** 0 = Sunday */
  weekday: number;
}

const dtfCache = new Map<string, Intl.DateTimeFormat>();
function dtf(tz: string) {
  let f = dtfCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      weekday: 'short',
    });
    dtfCache.set(tz, f);
  }
  return f;
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function localParts(d: Date, tz: string): LocalParts {
  const parts = Object.fromEntries(dtf(tz).formatToParts(d).map((p) => [p.type, p.value]));
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour) % 24,
    minute: Number(parts.minute),
    weekday: WEEKDAYS.indexOf(parts.weekday),
  };
}

/** The instant at which the wall clock in `tz` reads the given local time. */
export function zonedTime(year: number, month: number, day: number, hour: number, minute: number, tz: string): Date {
  const target = Date.UTC(year, month - 1, day, hour, minute);
  let guess = target;
  for (let i = 0; i < 3; i++) {
    const p = localParts(new Date(guess), tz);
    const seen = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
    guess += target - seen;
  }
  return new Date(guess);
}

/** Calendar date arithmetic on plain y/m/d (no time zone involved). */
export function addDays(ymd: { year: number; month: number; day: number }, n: number) {
  const d = new Date(Date.UTC(ymd.year, ymd.month - 1, ymd.day + n));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), weekday: d.getUTCDay() };
}

const ord = (y: number, m: number, d: number) => Date.UTC(y, m - 1, d) / 86400000;

// ---------- holidays ----------

export function thanksgivingUS(year: number): MonthDay {
  const firstDow = new Date(Date.UTC(year, 10, 1)).getUTCDay();
  const firstThu = 1 + ((4 - firstDow + 7) % 7);
  return { month: 11, day: firstThu + 21 };
}

/** Western Easter (anonymous Gregorian algorithm). */
export function easter(year: number): MonthDay {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return { month, day };
}

export function holidayDay(h: HolidayDate, year: number): number {
  let md: MonthDay;
  if (h.kind === 'fixed') md = { month: h.month, day: h.day };
  else if (h.kind === 'thanksgiving-us') md = thanksgivingUS(year);
  else md = easter(year);
  return ord(year, md.month, md.day) + (h.offset ?? 0);
}

// ---------- date matching ----------

/** Is the calendar date (y/m/d) inside the rule's dates? Triggers are checked separately. */
export function dateMatches(match: DateMatch, ymd: { year: number; month: number; day: number }, triggers: string[] = []): boolean {
  if (!isValidMatch(match)) return false;
  const today = ord(ymd.year, ymd.month, ymd.day);
  switch (match.kind) {
    case 'always':
      return true;
    case 'trigger':
      return triggers.includes(match.name);
    case 'range': {
      for (const y of [ymd.year - 1, ymd.year]) {
        const from = ord(y, match.from.month, match.from.day);
        let to = ord(y, match.to.month, match.to.day);
        if (to < from) to = ord(y + 1, match.to.month, match.to.day);
        if (today >= from && today <= to) return true;
      }
      return false;
    }
    case 'holiday-range': {
      for (const y of [ymd.year - 1, ymd.year]) {
        const from = holidayDay(match.from, y);
        let to = holidayDay(match.to, y);
        if (to < from) to = holidayDay(match.to, y + 1);
        if (today >= from && today <= to) return true;
      }
      return false;
    }
  }
}

const validMD = (m: unknown): m is MonthDay => {
  const x = m as MonthDay;
  return !!x && Number.isInteger(x.month) && x.month >= 1 && x.month <= 12 && Number.isInteger(x.day) && x.day >= 1 && x.day <= 31;
};
const validHoliday = (h: unknown): h is HolidayDate => {
  const x = h as HolidayDate;
  if (!x || (x.offset !== undefined && (!Number.isInteger(x.offset) || Math.abs(x.offset) > 366))) return false;
  if (x.kind === 'fixed') return validMD(x);
  return x.kind === 'thanksgiving-us' || x.kind === 'easter';
};

/** Is this a well-formed date rule? Malformed rules never match (and the API refuses them). */
export function isValidMatch(m: unknown): m is DateMatch {
  const x = m as DateMatch;
  if (!x || typeof x !== 'object') return false;
  switch (x.kind) {
    case 'always':
      return true;
    case 'trigger':
      return typeof x.name === 'string' && /^[a-z0-9][a-z0-9-]{0,39}$/.test(x.name);
    case 'range':
      return validMD(x.from) && validMD(x.to);
    case 'holiday-range':
      return validHoliday(x.from) && validHoliday(x.to);
    default:
      return false;
  }
}

/** Highest-priority enabled rule matching the date, or null. */
export function pickRule(rules: ScheduleRule[], ymd: { year: number; month: number; day: number }, triggers: string[]): ScheduleRule | null {
  const sorted = rules.filter((r) => r.enabled).sort((a, b) => a.priority - b.priority);
  return sorted.find((r) => dateMatches(r.match, ymd, triggers)) ?? null;
}

/** Fraction-of-year spans a rule covers in `year`, for the year strip. */
export function yearSpans(match: DateMatch, year: number): Array<{ start: number; end: number }> {
  if (!isValidMatch(match)) return [];
  const jan1 = ord(year, 1, 1);
  const days = ord(year + 1, 1, 1) - jan1;
  if (match.kind === 'always') return [{ start: 0, end: 1 }];
  if (match.kind === 'trigger') return [];
  const spans: Array<{ start: number; end: number }> = [];
  for (const y of [year - 1, year]) {
    let from: number;
    let to: number;
    if (match.kind === 'range') {
      from = ord(y, match.from.month, match.from.day);
      to = ord(y, match.to.month, match.to.day);
      if (to < from) to = ord(y + 1, match.to.month, match.to.day);
    } else {
      from = holidayDay(match.from, y);
      to = holidayDay(match.to, y);
      if (to < from) to = holidayDay(match.to, y + 1);
    }
    const s = Math.max(from, jan1);
    const e = Math.min(to + 1, jan1 + days);
    if (e > s) spans.push({ start: (s - jan1) / days, end: (e - jan1) / days });
  }
  return spans;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function describeHoliday(h: HolidayDate): string {
  const off = h.offset ?? 0;
  let base: string;
  if (h.kind === 'fixed') base = `${MONTHS[h.month - 1]} ${h.day}`;
  else if (h.kind === 'thanksgiving-us') base = 'Thanksgiving';
  else base = 'Easter';
  if (off === 0) return base;
  if (off === 1) return `Day after ${base}`;
  if (off === -1) return `Day before ${base}`;
  return off > 0 ? `${off} days after ${base}` : `${-off} days before ${base}`;
}

export function describeMatch(match: DateMatch): string {
  if (!isValidMatch(match)) return 'Dates need fixing';
  switch (match.kind) {
    case 'always':
      return 'Every other night';
    case 'trigger':
      return `When Home Assistant says it is ${match.name.replace(/-/g, ' ')}`;
    case 'range':
      return `${MONTHS[match.from.month - 1]} ${match.from.day} to ${MONTHS[match.to.month - 1]} ${match.to.day}`;
    case 'holiday-range': {
      return `${describeHoliday(match.from)} to ${describeHoliday(match.to)}`;
    }
  }
}

// ---------- on/off ----------

const parseHM = (s: string) => {
  const [h, m] = s.split(':').map(Number);
  return { h: h || 0, m: m || 0 };
};

/** Sunset and sunrise for the calendar day containing `noon`. */
export interface SunTimes {
  sunset: (noon: Date) => Date;
  sunrise: (noon: Date) => Date;
}

export interface Night {
  /** Calendar date whose rules apply: the evening's date, or the morning's own date. */
  date: { year: number; month: number; day: number };
  kind: 'evening' | 'morning';
  on: Date;
  off: Date;
}

/** On and off instants for the night starting on calendar date `date`. */
export function nightWindow(date: { year: number; month: number; day: number }, s: Settings, sunset: (noon: Date) => Date): Night {
  const noon = zonedTime(date.year, date.month, date.day, 12, 0, s.timeZone);
  let on: Date;
  if (s.onTime.kind === 'sunset') on = new Date(sunset(noon).getTime() + s.onTime.offsetMinutes * 60000);
  else {
    const { h, m } = parseHM(s.onTime.at);
    on = zonedTime(date.year, date.month, date.day, h, m, s.timeZone);
  }
  const weekday = addDays(date, 0).weekday;
  const offStr = (weekday === 5 || weekday === 6) && s.offTimeWeekend ? s.offTimeWeekend : s.offTime;
  const { h, m } = parseHM(offStr);
  let off = zonedTime(date.year, date.month, date.day, h, m, s.timeZone);
  // An off time earlier than noon means the next morning (e.g. 00:00, 01:30).
  if (h < 12) {
    const next = addDays(date, 1);
    off = zonedTime(next.year, next.month, next.day, h, m, s.timeZone);
  }
  // Sunset after the off time (e.g. far north in summer): no window that night.
  if (off <= on) off = on;
  return { date, kind: 'evening', on, off };
}

/**
 * Morning window on calendar date `date`: on at the set time, off at sunrise (plus offset).
 * Null when mornings are off, or when sunrise comes first (no window that morning).
 */
export function morningWindow(date: { year: number; month: number; day: number }, s: Settings, sunrise: (noon: Date) => Date): Night | null {
  if (!s.morning?.enabled) return null;
  const { h, m } = parseHM(s.morning.on);
  const on = zonedTime(date.year, date.month, date.day, h, m, s.timeZone);
  const noon = zonedTime(date.year, date.month, date.day, 12, 0, s.timeZone);
  const off = new Date(sunrise(noon).getTime() + s.morning.sunriseOffsetMinutes * 60000);
  return off > on ? { date, kind: 'morning', on, off } : null;
}

export interface ScheduleEval {
  /** Should the lights be on according to the clock? */
  scheduledOn: boolean;
  /** The window (evening or morning) that is active now, or the next one if the lights are off. */
  night: Night;
  /** Calendar date whose rules apply. */
  ruleDate: { year: number; month: number; day: number };
  rule: ScheduleRule | null;
  target: TargetRef | null;
  /** Next on/off edge after `now`. */
  nextEdge: Date;
}

export function evaluateSchedule(now: Date, settings: Settings, rules: ScheduleRule[], triggers: string[], sun: SunTimes): ScheduleEval {
  const lp = localParts(now, settings.timeZone);
  const today = { year: lp.year, month: lp.month, day: lp.day };
  const windows: Night[] = [];
  for (const n of [-1, 0, 1]) {
    const d = addDays(today, n);
    const date = { year: d.year, month: d.month, day: d.day };
    const morning = morningWindow(date, settings, sun.sunrise);
    if (morning) windows.push(morning);
    windows.push(nightWindow(date, settings, sun.sunset));
  }
  // Windows that overlap or touch (a late off time running into the morning) are one stretch of
  // on time: no off edge between them. The merged window keeps the first one's date and kind.
  const merged: Night[] = [];
  for (const w of windows.filter((x) => x.off > x.on).sort((a, b) => a.on.getTime() - b.on.getTime())) {
    const last = merged[merged.length - 1];
    if (last && w.on <= last.off) {
      if (w.off > last.off) last.off = w.off;
    } else merged.push({ ...w });
  }
  const active = merged.find((w) => now >= w.on && now < w.off);
  // Fallback for a place where no window falls in the three days (e.g. sunset after the off time all summer).
  const night = active ?? merged.find((w) => w.on > now) ?? nightWindow(addDays(today, 1), settings, sun.sunset);
  const scheduledOn = !!active;
  const nextEdge = active ? active.off : night.on > now ? night.on : new Date(now.getTime() + 3600_000);
  const ruleDate = scheduledOn ? night.date : today;
  const rule = pickRule(rules, ruleDate, triggers);
  const target: TargetRef | null = rule ? rule.target : settings.fallbackLookId ? { kind: 'look', id: settings.fallbackLookId } : null;
  return { scheduledOn, night, ruleDate, rule, target, nextEdge };
}

// ---------- playlists ----------

/** Small deterministic PRNG so a shuffled playlist is reproducible from its start time. */
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function cycleOrder(p: Playlist, seed: number, cycle: number): number[] {
  const idx = p.steps.map((_, i) => i);
  if (p.order !== 'shuffle') return idx;
  const rnd = mulberry32(seed * 31 + cycle);
  for (let i = idx.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [idx[i], idx[j]] = [idx[j], idx[i]];
  }
  return idx;
}

export interface PlaylistPosition {
  stepIndex: number;
  lookId: string;
  cycle: number;
  /** When the current step ends (null when holding the last look forever). */
  stepEndsAt: Date | null;
  finished: boolean;
}

export function playlistPosition(p: Playlist, startedAt: Date, now: Date): PlaylistPosition | null {
  const steps = p.steps.filter((s) => s.duration > 0);
  if (steps.length === 0) return null;
  const pl = { ...p, steps };
  const cycleMs = steps.reduce((a, s) => a + s.duration * 1000, 0);
  const elapsed = Math.max(0, now.getTime() - startedAt.getTime());
  const seed = Math.floor(startedAt.getTime() / 1000);
  let cycle = Math.floor(elapsed / cycleMs);
  if (p.end === 'hold-last' && cycle >= 1) {
    const order = cycleOrder(pl, seed, 0);
    const last = order[order.length - 1];
    return { stepIndex: last, lookId: steps[last].lookId, cycle: 0, stepEndsAt: null, finished: true };
  }
  let t = elapsed - cycle * cycleMs;
  const order = cycleOrder(pl, seed, cycle);
  for (const i of order) {
    const d = steps[i].duration * 1000;
    if (t < d) {
      return {
        stepIndex: i,
        lookId: steps[i].lookId,
        cycle,
        stepEndsAt: new Date(now.getTime() + (d - t)),
        finished: false,
      };
    }
    t -= d;
  }
  cycle += 1;
  const i = cycleOrder(pl, seed, cycle)[0];
  return { stepIndex: i, lookId: steps[i].lookId, cycle, stepEndsAt: new Date(now.getTime() + steps[i].duration * 1000), finished: false };
}

export function playlistCycleSeconds(p: Playlist): number {
  return p.steps.reduce((a, s) => a + Math.max(0, s.duration), 0);
}
