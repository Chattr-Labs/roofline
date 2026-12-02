import { describe, expect, it } from 'vitest';
import {
  dateMatches,
  easter,
  evaluateSchedule,
  localParts,
  morningWindow,
  nightWindow,
  playlistPosition,
  thanksgivingUS,
  yearSpans,
  zonedTime,
  describeMatch,
  type Playlist,
  type ScheduleRule,
  type Settings,
} from '../src/index.ts';

const TZ = 'America/Denver';
const settings: Settings = {
  onTime: { kind: 'sunset', offsetMinutes: 0 },
  offTime: '23:00',
  offTimeWeekend: '00:00',
  morning: { enabled: false, on: '06:00', sunriseOffsetMinutes: 0 },
  latitude: 39.7,
  longitude: -105.0,
  timeZone: TZ,
  powerOwner: 'app',
  fallbackLookId: 'warm',
  brightnessCap: 255,
  transition: 0.7,
  scanBrightness: 40,
  favoriteEffects: [],
  favoritePalettes: [],
};
// Fixed 17:00 local sunset keeps tests independent of suncalc.
const sunset = (noon: Date) => new Date(noon.getTime() + 5 * 3600_000);
// 07:20 local sunrise unless a test says otherwise.
const sun = { sunset, sunrise: (noon: Date) => new Date(noon.getTime() - (4 * 60 + 40) * 60000) };

const rules: ScheduleRule[] = [
  {
    id: 'christmas',
    priority: 1,
    target: { kind: 'look', id: 'candy' },
    match: { kind: 'holiday-range', from: { kind: 'thanksgiving-us', offset: 1 }, to: { kind: 'fixed', month: 1, day: 1 } },
    enabled: true,
    color: '#FF3B30',
  },
  { id: 'game', priority: 0, target: { kind: 'look', id: 'game' }, match: { kind: 'trigger', name: 'game-day' }, enabled: true, color: '#fff' },
  { id: 'harvest', priority: 2, target: { kind: 'look', id: 'harvest' }, match: { kind: 'range', from: { month: 10, day: 15 }, to: { month: 10, day: 31 } }, enabled: true, color: '#f80' },
];

describe('holidays', () => {
  it('finds US Thanksgiving', () => {
    expect(thanksgivingUS(2026)).toEqual({ month: 11, day: 26 });
    expect(thanksgivingUS(2027)).toEqual({ month: 11, day: 25 });
  });
  it('finds Easter', () => {
    expect(easter(2026)).toEqual({ month: 4, day: 5 });
    expect(easter(2027)).toEqual({ month: 3, day: 28 });
  });
});

describe('dateMatches', () => {
  const xmas = rules[0].match;
  it('matches the day after Thanksgiving through Jan 1, across the new year', () => {
    expect(dateMatches(xmas, { year: 2026, month: 11, day: 26 })).toBe(false);
    expect(dateMatches(xmas, { year: 2026, month: 11, day: 27 })).toBe(true);
    expect(dateMatches(xmas, { year: 2026, month: 12, day: 31 })).toBe(true);
    expect(dateMatches(xmas, { year: 2027, month: 1, day: 1 })).toBe(true);
    expect(dateMatches(xmas, { year: 2027, month: 1, day: 2 })).toBe(false);
  });
  it('handles wrapping month ranges', () => {
    const m = { kind: 'range' as const, from: { month: 12, day: 20 }, to: { month: 1, day: 5 } };
    expect(dateMatches(m, { year: 2027, month: 1, day: 3 })).toBe(true);
    expect(dateMatches(m, { year: 2027, month: 2, day: 3 })).toBe(false);
  });
  it('triggers only match while switched on', () => {
    expect(dateMatches(rules[1].match, { year: 2026, month: 5, day: 5 }, [])).toBe(false);
    expect(dateMatches(rules[1].match, { year: 2026, month: 5, day: 5 }, ['game-day'])).toBe(true);
  });
  it('describes rules like the mockup', () => {
    expect(describeMatch(xmas)).toBe('Day after Thanksgiving to Jan 1');
    expect(describeMatch(rules[2].match)).toBe('Oct 15 to Oct 31');
  });
});

describe('time zones', () => {
  it('round-trips local wall time', () => {
    const d = zonedTime(2026, 3, 8, 3, 30, TZ); // just after the DST jump
    const p = localParts(d, TZ);
    expect([p.hour, p.minute]).toEqual([3, 30]);
    const w = zonedTime(2026, 12, 1, 23, 0, TZ);
    expect(w.toISOString()).toBe('2026-12-02T06:00:00.000Z');
  });
});

describe('nightWindow', () => {
  it('uses the weekend off time on Friday and Saturday, rolling past midnight', () => {
    const fri = nightWindow({ year: 2026, month: 11, day: 27 }, settings, sunset);
    expect(localParts(fri.off, TZ)).toMatchObject({ day: 28, hour: 0, minute: 0 });
    const thu = nightWindow({ year: 2026, month: 11, day: 26 }, settings, sunset);
    expect(localParts(thu.off, TZ)).toMatchObject({ day: 26, hour: 23 });
  });
});

describe('evaluateSchedule', () => {
  it('is off during the day and points at tonight', () => {
    const now = zonedTime(2026, 11, 28, 11, 0, TZ);
    const e = evaluateSchedule(now, settings, rules, [], sun);
    expect(e.scheduledOn).toBe(false);
    expect(e.target).toEqual({ kind: 'look', id: 'candy' });
    expect(localParts(e.nextEdge, TZ)).toMatchObject({ day: 28, hour: 17 });
  });
  it('is on after sunset', () => {
    const e = evaluateSchedule(zonedTime(2026, 11, 28, 20, 0, TZ), settings, rules, [], sun);
    expect(e.scheduledOn).toBe(true);
  });
  it('keeps the evening rule after midnight on a weekend night', () => {
    // Jan 1 2027 is a Friday: lights stay on until 00:00 Jan 2. At 23:30 Jan 1 the Christmas rule still applies.
    const e = evaluateSchedule(zonedTime(2027, 1, 1, 23, 30, TZ), settings, rules, [], sun);
    expect(e.scheduledOn).toBe(true);
    expect(e.rule?.id).toBe('christmas');
  });
  it('falls back to the fallback look', () => {
    const e = evaluateSchedule(zonedTime(2026, 6, 10, 21, 0, TZ), settings, rules, [], sun);
    expect(e.rule).toBeNull();
    expect(e.target).toEqual({ kind: 'look', id: 'warm' });
  });
  it('lets a trigger outrank dates', () => {
    const e = evaluateSchedule(zonedTime(2026, 12, 5, 19, 0, TZ), settings, rules, ['game-day'], sun);
    expect(e.rule?.id).toBe('game');
  });
});

describe('morning lights', () => {
  const morning = { ...settings, morning: { enabled: true, on: '06:00', sunriseOffsetMinutes: 0 } };
  const sunriseAt = (h: number, m: number) => ({ sunset, sunrise: (noon: Date) => new Date(noon.getTime() - ((12 - h) * 60 - m) * 60000) });

  it('turns on at 6:00 and off at sunrise', () => {
    const before = evaluateSchedule(zonedTime(2026, 11, 28, 5, 0, TZ), morning, rules, [], sun);
    expect(before.scheduledOn).toBe(false);
    expect(before.night.kind).toBe('morning');
    expect(localParts(before.nextEdge, TZ)).toMatchObject({ day: 28, hour: 6, minute: 0 });

    const during = evaluateSchedule(zonedTime(2026, 11, 28, 6, 30, TZ), morning, rules, [], sun);
    expect(during.scheduledOn).toBe(true);
    expect(during.night.kind).toBe('morning');
    expect(localParts(during.nextEdge, TZ)).toMatchObject({ day: 28, hour: 7, minute: 20 });
    // The morning shows the look for its own date.
    expect(during.ruleDate).toEqual({ year: 2026, month: 11, day: 28 });
    expect(during.rule?.id).toBe('christmas');

    const after = evaluateSchedule(zonedTime(2026, 11, 28, 7, 20, TZ), morning, rules, [], sun);
    expect(after.scheduledOn).toBe(false);
    expect(after.night.kind).toBe('evening');
    expect(localParts(after.nextEdge, TZ)).toMatchObject({ day: 28, hour: 17 });
  });

  it('stays off when sunrise is before the on time', () => {
    const early = sunriseAt(5, 50);
    expect(morningWindow({ year: 2026, month: 6, day: 10 }, morning, early.sunrise)).toBeNull();
    const e = evaluateSchedule(zonedTime(2026, 6, 10, 6, 10, TZ), morning, rules, [], early);
    expect(e.scheduledOn).toBe(false);
    expect(e.night.kind).toBe('evening');
  });

  it('applies the sunrise offset', () => {
    const late = { ...morning, morning: { ...morning.morning, sunriseOffsetMinutes: 30 } };
    const w = morningWindow({ year: 2026, month: 11, day: 28 }, late, sun.sunrise);
    expect(localParts(w!.off, TZ)).toMatchObject({ hour: 7, minute: 50 });
    // 5:45 sunrise + 30 minutes is still after 6:00.
    expect(morningWindow({ year: 2026, month: 6, day: 10 }, late, sunriseAt(5, 45).sunrise)).not.toBeNull();
  });

  it('is off in the morning when mornings are disabled', () => {
    const e = evaluateSchedule(zonedTime(2026, 11, 28, 6, 30, TZ), settings, rules, [], sun);
    expect(e.scheduledOn).toBe(false);
    expect(e.night.kind).toBe('evening');
  });

  it('runs a late night straight into the morning without an off edge', () => {
    const lateNight = { ...morning, offTime: '06:30', offTimeWeekend: null };
    const e = evaluateSchedule(zonedTime(2026, 11, 26, 6, 15, TZ), lateNight, rules, [], sun);
    expect(e.scheduledOn).toBe(true);
    expect(localParts(e.nextEdge, TZ)).toMatchObject({ day: 26, hour: 7, minute: 20 });
  });
});

describe('yearSpans', () => {
  it('splits a new-year-wrapping rule into two spans', () => {
    const spans = yearSpans(rules[0].match, 2026);
    expect(spans).toHaveLength(2);
    expect(spans[0].start).toBe(0);
    expect(spans[1].end).toBe(1);
  });
});

describe('playlistPosition', () => {
  const p: Playlist = {
    id: 'p',
    name: 'Fall rotation',
    steps: [
      { lookId: 'harvest', duration: 600 },
      { lookId: 'game', duration: 300 },
      { lookId: 'warm', duration: 300 },
    ],
    order: 'in-order',
    transition: 2,
    end: 'repeat',
  };
  const t0 = new Date('2026-11-28T00:00:00Z');
  const at = (s: number) => new Date(t0.getTime() + s * 1000);
  it('walks through steps and repeats', () => {
    expect(playlistPosition(p, t0, at(0))?.lookId).toBe('harvest');
    expect(playlistPosition(p, t0, at(650))?.lookId).toBe('game');
    expect(playlistPosition(p, t0, at(950))?.lookId).toBe('warm');
    expect(playlistPosition(p, t0, at(1250))?.lookId).toBe('harvest');
    expect(playlistPosition(p, t0, at(650))?.stepEndsAt?.getTime()).toBe(at(900).getTime());
  });
  it('holds the last look', () => {
    const pos = playlistPosition({ ...p, end: 'hold-last' }, t0, at(5000));
    expect(pos).toMatchObject({ lookId: 'warm', finished: true, stepEndsAt: null });
  });
  it('shuffles deterministically, every step once per cycle', () => {
    const s = { ...p, order: 'shuffle' as const };
    const seen = [0, 650, 950].map((t) => playlistPosition(s, t0, at(t))!.stepIndex);
    expect(new Set(seen).size).toBeGreaterThanOrEqual(2);
    expect(playlistPosition(s, t0, at(100))).toEqual(playlistPosition(s, t0, at(100)));
  });
});
