// SQLite storage. One file in the data directory; nested config lives in JSON columns.

import Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import type {
  Controller,
  Look,
  MapPoint,
  Palette,
  Playlist,
  Roofline,
  Runtime,
  ScheduleRule,
  Section,
  SegmentLook,
  Settings,
} from '@roofline/shared';

const MIGRATIONS: string[] = [
  `
  CREATE TABLE controller (id TEXT PRIMARY KEY, host TEXT NOT NULL, version TEXT, led_count INTEGER, rgbw INTEGER NOT NULL DEFAULT 0,
    max_segments INTEGER NOT NULL DEFAULT 32, last_seen TEXT);
  CREATE TABLE roofline (id TEXT PRIMARY KEY, name TEXT NOT NULL, start INTEGER NOT NULL, count INTEGER NOT NULL, ord INTEGER NOT NULL);
  CREATE TABLE section (id TEXT PRIMARY KEY, roofline_id TEXT NOT NULL, name TEXT NOT NULL, first INTEGER NOT NULL, last INTEGER NOT NULL);
  CREATE TABLE map_point (led_index INTEGER PRIMARY KEY, x REAL NOT NULL, y REAL NOT NULL, estimated INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE photo (id INTEGER PRIMARY KEY CHECK (id = 1), path TEXT NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL, taken_at TEXT NOT NULL);
  CREATE TABLE palette (id TEXT PRIMARY KEY, name TEXT NOT NULL, stops TEXT NOT NULL, device_slot INTEGER, synced INTEGER NOT NULL DEFAULT 0, ord INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE look (id TEXT PRIMARY KEY, name TEXT NOT NULL, segments TEXT NOT NULL, same_as TEXT NOT NULL, ord INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE playlist (id TEXT PRIMARY KEY, name TEXT NOT NULL, steps TEXT NOT NULL, order_mode TEXT NOT NULL, transition REAL NOT NULL, end_behavior TEXT NOT NULL);
  CREATE TABLE schedule_rule (id TEXT PRIMARY KEY, priority INTEGER NOT NULL, target TEXT NOT NULL, match TEXT NOT NULL, enabled INTEGER NOT NULL, color TEXT NOT NULL);
  CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `,
  `ALTER TABLE look ADD COLUMN sections TEXT NOT NULL DEFAULT '{}';`,
];

export type Db = ReturnType<typeof openDb>;

export const DEFAULT_SETTINGS: Settings = {
  onTime: { kind: 'sunset', offsetMinutes: 0 },
  offTime: '23:00',
  offTimeWeekend: '00:00',
  morning: { enabled: false, on: '06:00', sunriseOffsetMinutes: 0 },
  // Set LATITUDE / LONGITUDE / TZ in the environment, or change them in Settings.
  latitude: Number(process.env.LATITUDE ?? 39.8),
  longitude: Number(process.env.LONGITUDE ?? -98.6),
  timeZone: process.env.TZ || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
  powerOwner: 'app',
  fallbackLookId: null,
  brightnessCap: 255,
  transition: 0.7,
  scanBrightness: 40,
  // A starter set; the owner stars their own in the look editor.
  favoriteEffects: [0, 2, 3, 17, 20, 28, 65, 76, 80],
  // A starter set of WLED palettes (Jul, C9, C9 New, Fire, Icefire); the owner stars their own.
  favoritePalettes: [31, 48, 53, 35, 36],
};

export const DEFAULT_RUNTIME: Runtime = {
  power: false,
  brightness: 60,
  manual: null,
  manualSince: null,
  dark: [],
  triggers: [],
  powerOverride: null,
};

/** Looks saved before grouping existed have no grp/spc/of: they were sent as 1, 0, 0. */
function withGeometry(segs: Record<string, SegmentLook>): Record<string, SegmentLook> {
  const out: Record<string, SegmentLook> = {};
  for (const [k, v] of Object.entries(segs)) out[k] = { ...v, grp: v.grp ?? 1, spc: v.spc ?? 0, of: v.of ?? 0 };
  return out;
}

export function openDb(path: string) {
  const db = new Database(path);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  const version = db.pragma('user_version', { simple: true }) as number;
  for (let v = version; v < MIGRATIONS.length; v++) {
    db.exec('BEGIN');
    db.exec(MIGRATIONS[v]);
    db.pragma(`user_version = ${v + 1}`);
    db.exec('COMMIT');
  }

  const kvGet = <T>(key: string, fallback: T): T => {
    const row = db.prepare('SELECT value FROM kv WHERE key = ?').get(key) as { value: string } | undefined;
    return row ? { ...fallback, ...JSON.parse(row.value) } : fallback;
  };
  const kvSet = (key: string, value: unknown) =>
    db.prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value));

  const id = () => randomUUID().slice(0, 8);

  return {
    raw: db,
    newId: id,
    transaction: <T>(fn: () => T) => db.transaction(fn)(),

    // ----- controller -----
    getController(): Controller | null {
      const r = db.prepare('SELECT * FROM controller LIMIT 1').get() as Record<string, unknown> | undefined;
      if (!r) return null;
      return {
        id: String(r.id),
        host: String(r.host),
        version: (r.version as string) ?? null,
        ledCount: (r.led_count as number) ?? null,
        rgbw: !!r.rgbw,
        maxSegments: Number(r.max_segments),
        lastSeen: (r.last_seen as string) ?? null,
      };
    },
    saveController(c: Controller) {
      db.prepare(
        `INSERT INTO controller (id, host, version, led_count, rgbw, max_segments, last_seen) VALUES (@id, @host, @version, @ledCount, @rgbw, @maxSegments, @lastSeen)
         ON CONFLICT(id) DO UPDATE SET host=excluded.host, version=excluded.version, led_count=excluded.led_count, rgbw=excluded.rgbw, max_segments=excluded.max_segments, last_seen=excluded.last_seen`,
      ).run({ ...c, rgbw: c.rgbw ? 1 : 0 });
    },

    // ----- rooflines & sections -----
    listRooflines(): Roofline[] {
      return (db.prepare('SELECT * FROM roofline ORDER BY ord, start').all() as Array<Record<string, unknown>>).map((r) => ({
        id: String(r.id),
        name: String(r.name),
        start: Number(r.start),
        count: Number(r.count),
        order: Number(r.ord),
      }));
    },
    replaceRooflines(list: Roofline[]) {
      db.transaction(() => {
        db.prepare('DELETE FROM roofline').run();
        const ins = db.prepare('INSERT INTO roofline (id, name, start, count, ord) VALUES (?, ?, ?, ?, ?)');
        for (const r of list) ins.run(r.id, r.name, r.start, r.count, r.order);
      })();
    },
    listSections(): Section[] {
      return (db.prepare('SELECT * FROM section ORDER BY first').all() as Array<Record<string, unknown>>).map((r) => ({
        id: String(r.id),
        rooflineId: String(r.roofline_id),
        name: String(r.name),
        first: Number(r.first),
        last: Number(r.last),
      }));
    },
    replaceSections(list: Section[]) {
      db.transaction(() => {
        db.prepare('DELETE FROM section').run();
        const ins = db.prepare('INSERT INTO section (id, roofline_id, name, first, last) VALUES (?, ?, ?, ?, ?)');
        for (const s of list) ins.run(s.id, s.rooflineId, s.name, s.first, s.last);
      })();
    },

    // ----- map -----
    listMapPoints(): MapPoint[] {
      return (db.prepare('SELECT * FROM map_point ORDER BY led_index').all() as Array<Record<string, unknown>>).map((r) => ({
        index: Number(r.led_index),
        x: Number(r.x),
        y: Number(r.y),
        estimated: !!r.estimated,
      }));
    },
    replaceMapPoints(points: MapPoint[]) {
      db.transaction(() => {
        db.prepare('DELETE FROM map_point').run();
        const ins = db.prepare('INSERT INTO map_point (led_index, x, y, estimated) VALUES (?, ?, ?, ?)');
        for (const p of points) ins.run(p.index, p.x, p.y, p.estimated ? 1 : 0);
      })();
    },
    getPhoto(): { path: string; width: number; height: number; takenAt: string } | null {
      const r = db.prepare('SELECT * FROM photo WHERE id = 1').get() as Record<string, unknown> | undefined;
      return r ? { path: String(r.path), width: Number(r.width), height: Number(r.height), takenAt: String(r.taken_at) } : null;
    },
    setPhoto(p: { path: string; width: number; height: number; takenAt: string } | null) {
      db.prepare('DELETE FROM photo').run();
      if (p) db.prepare('INSERT INTO photo (id, path, width, height, taken_at) VALUES (1, ?, ?, ?, ?)').run(p.path, p.width, p.height, p.takenAt);
    },

    // ----- palettes -----
    listPalettes(): Palette[] {
      return (db.prepare('SELECT * FROM palette ORDER BY ord, name').all() as Array<Record<string, unknown>>).map((r) => ({
        id: String(r.id),
        name: String(r.name),
        stops: JSON.parse(String(r.stops)),
        deviceSlot: r.device_slot === null ? null : Number(r.device_slot),
        synced: !!r.synced,
      }));
    },
    savePalette(p: Palette) {
      const ord = (db.prepare('SELECT COALESCE(MAX(ord), 0) + 1 AS n FROM palette').get() as { n: number }).n;
      db.prepare(
        `INSERT INTO palette (id, name, stops, device_slot, synced, ord) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET name=excluded.name, stops=excluded.stops, device_slot=excluded.device_slot, synced=excluded.synced`,
      ).run(p.id, p.name, JSON.stringify(p.stops), p.deviceSlot, p.synced ? 1 : 0, ord);
    },
    deletePalette(id: string) {
      db.prepare('DELETE FROM palette WHERE id = ?').run(id);
    },

    // ----- looks -----
    listLooks(): Look[] {
      return (db.prepare('SELECT * FROM look ORDER BY ord, name').all() as Array<Record<string, unknown>>).map((r) => ({
        id: String(r.id),
        name: String(r.name),
        segments: withGeometry(JSON.parse(String(r.segments))),
        sameAs: JSON.parse(String(r.same_as)),
        sections: withGeometry(JSON.parse(String(r.sections ?? '{}'))),
      }));
    },
    saveLook(l: Look) {
      const ord = (db.prepare('SELECT COALESCE(MAX(ord), 0) + 1 AS n FROM look').get() as { n: number }).n;
      db.prepare(
        `INSERT INTO look (id, name, segments, same_as, sections, ord) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET name=excluded.name, segments=excluded.segments, same_as=excluded.same_as, sections=excluded.sections`,
      ).run(l.id, l.name, JSON.stringify(l.segments), JSON.stringify(l.sameAs), JSON.stringify(l.sections ?? {}), ord);
    },
    deleteLook(id: string) {
      db.prepare('DELETE FROM look WHERE id = ?').run(id);
    },

    // ----- playlists -----
    listPlaylists(): Playlist[] {
      return (db.prepare('SELECT * FROM playlist ORDER BY name').all() as Array<Record<string, unknown>>).map((r) => ({
        id: String(r.id),
        name: String(r.name),
        steps: JSON.parse(String(r.steps)),
        order: r.order_mode as Playlist['order'],
        transition: Number(r.transition),
        end: r.end_behavior as Playlist['end'],
      }));
    },
    savePlaylist(p: Playlist) {
      db.prepare(
        `INSERT INTO playlist (id, name, steps, order_mode, transition, end_behavior) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET name=excluded.name, steps=excluded.steps, order_mode=excluded.order_mode, transition=excluded.transition, end_behavior=excluded.end_behavior`,
      ).run(p.id, p.name, JSON.stringify(p.steps), p.order, p.transition, p.end);
    },
    deletePlaylist(id: string) {
      db.prepare('DELETE FROM playlist WHERE id = ?').run(id);
    },

    // ----- schedule -----
    listRules(): ScheduleRule[] {
      return (db.prepare('SELECT * FROM schedule_rule ORDER BY priority').all() as Array<Record<string, unknown>>).map((r) => ({
        id: String(r.id),
        priority: Number(r.priority),
        target: JSON.parse(String(r.target)),
        match: JSON.parse(String(r.match)),
        enabled: !!r.enabled,
        color: String(r.color),
      }));
    },
    saveRule(r: ScheduleRule) {
      db.prepare(
        `INSERT INTO schedule_rule (id, priority, target, match, enabled, color) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET priority=excluded.priority, target=excluded.target, match=excluded.match, enabled=excluded.enabled, color=excluded.color`,
      ).run(r.id, r.priority, JSON.stringify(r.target), JSON.stringify(r.match), r.enabled ? 1 : 0, r.color);
    },
    deleteRule(id: string) {
      db.prepare('DELETE FROM schedule_rule WHERE id = ?').run(id);
    },

    // ----- settings & runtime -----
    getSettings: (): Settings => kvGet('settings', DEFAULT_SETTINGS),
    saveSettings: (s: Settings) => kvSet('settings', s),
    getRuntime: (): Runtime => kvGet('runtime', DEFAULT_RUNTIME),
    saveRuntime: (r: Runtime) => kvSet('runtime', r),
    getKv: <T>(key: string, fallback: T): T => {
      const row = db.prepare('SELECT value FROM kv WHERE key = ?').get(key) as { value: string } | undefined;
      return row ? (JSON.parse(row.value) as T) : fallback;
    },
    setKv: kvSet,
    close: () => db.close(),
  };
}
