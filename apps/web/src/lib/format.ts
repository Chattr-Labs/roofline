import type { AppSnapshot, Settings } from '@roofline/shared';

export function formatTime(iso: string | Date, timeZone: string, seconds = false): string {
  const d = typeof iso === 'string' ? new Date(iso) : iso;
  return new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', second: seconds ? '2-digit' : undefined, timeZone }).format(d);
}

/** "11:00 PM" from "23:00". */
export function formatHM(hm: string): string {
  const [h, m] = hm.split(':').map(Number);
  if (h === 0 && m === 0) return 'midnight';
  const ampm = h >= 12 ? 'PM' : 'AM';
  const hh = h % 12 === 0 ? 12 : h % 12;
  return `${hh}:${String(m).padStart(2, '0')} ${ampm}`;
}

export function onTimeLabel(s: Settings): string {
  if (s.onTime.kind === 'time') return `at ${formatHM(s.onTime.at)}`;
  const o = s.onTime.offsetMinutes;
  if (o === 0) return 'at sunset';
  return o < 0 ? `${-o} minutes before sunset` : `${o} minutes after sunset`;
}

export function sunriseLabel(offsetMinutes: number): string {
  if (offsetMinutes === 0) return 'at sunrise';
  return offsetMinutes < 0 ? `${-offsetMinutes} minutes before sunrise` : `${offsetMinutes} minutes after sunrise`;
}

/** "On at sunset (4:58 PM), off at 11:00 PM"; for a morning, "On at 6:00 AM, off at sunrise (7:21 AM)". */
export function onOffSummary(snap: AppSnapshot): string {
  const s = snap.settings;
  if (s.powerOwner === 'home-assistant') return 'Home Assistant turns the lights on and off';
  const tz = s.timeZone;
  const on = formatTime(snap.schedule.onAt, tz);
  const off = formatTime(snap.schedule.offAt, tz);
  if (snap.schedule.window === 'morning') {
    return `${snap.schedule.scheduledOn ? 'On since' : 'On at'} ${on}, off ${sunriseLabel(s.morning.sunriseOffsetMinutes)} (${off})`;
  }
  const prefix = snap.schedule.scheduledOn ? `On since ${on}` : `On ${onTimeLabel(s)} (${on})`;
  return `${prefix}, off at ${off}`;
}

export function minutesLabel(seconds: number): string {
  if (seconds % 3600 === 0 && seconds >= 3600) return `${seconds / 3600} hour${seconds === 3600 ? '' : 's'}`;
  if (seconds % 60 === 0) return `${seconds / 60} minute${seconds === 60 ? '' : 's'}`;
  return `${seconds} seconds`;
}

/** Favorites first (in the order they were starred), then the rest in WLED order. */
export function favoritesFirst<T extends { id: number }>(items: T[], favorites: number[]): T[] {
  const rank = new Map(favorites.map((id, i) => [id, i]));
  return [...items].sort((a, b) => (rank.get(a.id) ?? 1e6 + a.id) - (rank.get(b.id) ?? 1e6 + b.id));
}
