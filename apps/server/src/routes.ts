import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { isIP } from 'node:net';
import { hostname } from 'node:os';
import { WebSocketServer, type WebSocket } from 'ws';
import {
  isValidMatch,
  normalizeStops,
  resolveLookSegment,
  type BuiltinPalette,
  type Look,
  type MapPoint,
  type Palette,
  type PaletteStop,
  type Playlist,
  type Roofline,
  type ScheduleRule,
  type Section,
  type SegmentLook,
  type ServerMessage,
  type Settings,
  type TargetRef,
} from '@roofline/shared';
import type { Engine } from './engine.ts';
import { releaseSlot } from './palette-sync.ts';
import type { Auth } from './auth.ts';

export interface RouteOptions {
  /** If set, only these Host header values are served (defends against DNS rebinding). */
  allowedHosts?: string[];
  engine: Engine;
  dataDir: string;
  /** Mock controller base URL, for the fake camera. */
  mockUrl: string | null;
  /** Optional password (ROOFLINE_PASSWORD). Without it, or with no password set, nothing is locked. */
  auth?: Auth;
}

/** API paths that work without signing in: nothing in them is private. */
const PUBLIC_API = new Set(['/api/health', '/api/auth', '/api/login', '/api/logout']);

class HttpError extends Error {
  status: number;
  constructor(status: number, msg: string) {
    super(msg);
    this.status = status;
  }
}

const str = (v: unknown, name: string, max = 200): string => {
  if (typeof v !== 'string' || !v.trim()) throw new HttpError(400, `${name} is required`);
  return v.trim().slice(0, max);
};
const num = (v: unknown, name: string, min = -Infinity, max = Infinity): number => {
  const n = Number(v);
  if (!Number.isFinite(n)) throw new HttpError(400, `${name} must be a number`);
  return Math.max(min, Math.min(max, n));
};

function isTarget(t: unknown): t is TargetRef {
  const x = t as TargetRef;
  return !!x && (x.kind === 'look' || x.kind === 'playlist') && typeof x.id === 'string';
}

function cleanSegment(raw: unknown): SegmentLook {
  const s = (raw ?? {}) as Partial<SegmentLook>;
  const byte = (v: unknown, d: number) => Math.max(0, Math.min(255, Math.round(Number.isFinite(Number(v)) ? Number(v) : d)));
  const rgb = (c: unknown): [number, number, number] => {
    const a = Array.isArray(c) ? c : [0, 0, 0];
    return [byte(a[0], 0), byte(a[1], 0), byte(a[2], 0)];
  };
  const src = s.source as SegmentLook['source'] | undefined;
  let source: SegmentLook['source'] = { kind: 'colors' };
  if (src?.kind === 'palette' && typeof src.paletteId === 'string') source = { kind: 'palette', paletteId: src.paletteId };
  else if (src?.kind === 'builtin') source = { kind: 'builtin', pal: byte(src.pal, 0) };
  const cols = Array.isArray(s.colors) ? s.colors : [];
  return {
    on: s.on !== false,
    fx: Math.max(0, Math.round(Number(s.fx) || 0)),
    sx: byte(s.sx, 128),
    ix: byte(s.ix, 128),
    c1: byte(s.c1, 128),
    c2: byte(s.c2, 128),
    c3: Math.max(0, Math.min(31, Math.round(Number(s.c3 ?? 16)))),
    o1: !!s.o1,
    o2: !!s.o2,
    o3: !!s.o3,
    source,
    colors: [rgb(cols[0]), rgb(cols[1]), rgb(cols[2])],
    bri: byte(s.bri, 255),
    rev: !!s.rev,
    mi: !!s.mi,
    grp: Math.max(1, byte(s.grp, 1)),
    spc: byte(s.spc, 0),
    of: Math.max(-65535, Math.min(65535, Math.round(Number.isFinite(Number(s.of)) ? Number(s.of) : 0))),
  };
}

export function registerRoutes(app: FastifyInstance, opts: RouteOptions) {
  const { engine, dataDir, auth } = opts;
  const db = engine.db;
  const targetExists = (t: TargetRef) =>
    t.kind === 'look' ? db.listLooks().some((l) => l.id === t.id) : db.listPlaylists().some((p) => p.id === t.id);
  const photosDir = join(dataDir, 'photos');
  mkdirSync(photosDir, { recursive: true });

  app.setErrorHandler((err: Error & { status?: number; statusCode?: number }, _req, reply) => {
    const status = err.status ?? err.statusCode ?? 500;
    if (status >= 500) engine.log.error(err.stack ?? err.message);
    reply.status(status).send({ error: err.message });
  });

  const ok = async (reply: FastifyReply) => reply.send(engine.snapshot());

  // Browsers send Origin on cross-site requests. Refuse writes and WebSockets from other sites,
  // so a web page someone visits cannot drive the lights.
  const sameOrigin = (origin: string | undefined, host: string | undefined) => {
    if (!origin) return true;
    try {
      return new URL(origin).host === host;
    } catch {
      return false;
    }
  };
  const hostAllowed = (host: string | undefined) => {
    if (!host) return false;
    const name = host.replace(/:\d+$/, '').replace(/^\[|\]$/g, '').toLowerCase();
    if (opts.allowedHosts?.length) return opts.allowedHosts.map((h) => h.toLowerCase()).includes(name);
    return defaultHostAllowed(name);
  };
  app.addHook('onRequest', async (req, reply) => {
    if (!hostAllowed(req.headers.host)) return reply.status(421).send({ error: 'Unknown host' });
    if (req.method !== 'GET' && req.method !== 'HEAD' && !sameOrigin(req.headers.origin, req.headers.host)) {
      return reply.status(403).send({ error: 'Cross-origin request refused' });
    }
    // The web app's files are public (they hold no data); everything under /api is locked.
    // Decide on the route the router matched, not the raw URL: the router decodes "%61pi" to
    // "api", so a check on the URL text could be walked around. Unmatched /api paths stay locked.
    if (auth?.required && !auth.isSignedIn(req.headers.cookie)) {
      const route = req.routeOptions.url;
      let locked = true;
      if (route) locked = route.startsWith('/api/') && !PUBLIC_API.has(route);
      else {
        try {
          locked = /^\/api\//i.test(decodeURIComponent(req.url.split('?')[0]).replace(/\/{2,}/g, '/'));
        } catch {
          /* undecodable: stays locked */
        }
      }
      if (locked) return reply.status(401).send({ error: 'Sign in first' });
    }
  });

  // ---------- password (optional) ----------

  const secure = (req: FastifyRequest) => req.protocol === 'https' || String(req.headers['x-forwarded-proto'] ?? '').startsWith('https');
  app.get('/api/health', async () => ({ ok: true }));
  app.get('/api/auth', async (req) => ({ required: !!auth?.required, signedIn: !auth?.required || auth.isSignedIn(req.headers.cookie) }));
  app.post('/api/login', async (req, reply) => {
    if (!auth?.required) return { ok: true };
    const r = auth.signIn((req.body as { password?: unknown } | null)?.password, req.ip);
    if (r.ok) return reply.header('set-cookie', r.cookie(secure(req))).send({ ok: true });
    if (r.retryAfter) {
      const wait = r.retryAfter < 60 ? 'a few seconds' : `${Math.ceil(r.retryAfter / 60)} minutes`;
      return reply.status(429).header('retry-after', String(r.retryAfter)).send({ error: `Too many sign-in attempts. Try again in ${wait}.` });
    }
    engine.log.warn(`wrong password from ${req.ip}`);
    return reply.status(401).send({ error: 'Wrong password' });
  });
  app.post('/api/logout', async (req, reply) => {
    if (auth?.required) reply.header('set-cookie', auth.signOutCookie(secure(req)));
    return reply.send({ ok: true });
  });

  // ---------- read ----------

  app.get('/api/snapshot', async () => engine.snapshot());

  app.get('/api/catalog', async () => {
    const cat = engine.catalog;
    const builtins: BuiltinPalette[] = (cat?.paletteNames ?? []).map((name, id) => {
      const raw = cat?.paletteColors[String(id)];
      const slotBased = id >= 2 && id <= 5;
      let stops: PaletteStop[] | null = null;
      if (Array.isArray(raw) && Array.isArray(raw[0])) stops = (raw as number[][]).map(([pos, r, g, b]) => ({ pos, color: [r, g, b] }));
      return { id, name, stops, slotBased };
    });
    return { version: cat?.version ?? null, effects: cat?.effects ?? [], builtinPalettes: builtins };
  });

  // ---------- Tonight ----------

  app.post('/api/show', async (req, reply) => {
    const body = req.body as { target?: unknown; rooflineIds?: unknown };
    if (!isTarget(body.target)) throw new HttpError(400, 'target is required');
    if (!targetExists(body.target)) throw new HttpError(404, 'That look or playlist does not exist');
    const ids = Array.isArray(body.rooflineIds) ? body.rooflineIds.filter((x): x is string => typeof x === 'string') : undefined;
    await engine.show(body.target, ids);
    return ok(reply);
  });
  app.post('/api/power', async (req, reply) => {
    await engine.setPower(!!(req.body as { on?: boolean }).on);
    return ok(reply);
  });
  app.post('/api/brightness', async (req, reply) => {
    await engine.setBrightness(num((req.body as { percent?: number }).percent, 'percent', 0, 100));
    return ok(reply);
  });
  app.post('/api/follow', async (_req, reply) => {
    await engine.followSchedule();
    return ok(reply);
  });
  app.post('/api/reapply', async (_req, reply) => {
    await engine.reapply();
    return ok(reply);
  });
  app.post('/api/trigger', async (req, reply) => {
    const b = req.body as { name?: string; on?: boolean };
    const name = str(b.name, 'name', 40);
    if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(name)) throw new HttpError(400, 'Trigger names use lower case letters, digits and dashes');
    await engine.setTrigger(name, !!b.on);
    return ok(reply);
  });

  /** Try a look (saved or unsaved) on the real lights for a few seconds. */
  app.post('/api/try', async (req, reply) => {
    const b = req.body as { label?: string; lookId?: string; look?: Look; segment?: SegmentLook; rooflineIds?: string[]; seconds?: number };
    const rooflines = db.listRooflines();
    const ids = b.rooflineIds?.length ? b.rooflineIds : rooflines.map((r) => r.id);
    const segments: Record<string, SegmentLook> = {};
    const look = b.look ?? (b.lookId ? db.listLooks().find((l) => l.id === b.lookId) : undefined);
    for (const id of ids) {
      if (b.segment) segments[id] = cleanSegment(b.segment);
      else if (look) segments[id] = cleanSegment(resolveLookSegment(look, id, rooflines));
    }
    if (Object.keys(segments).length === 0) throw new HttpError(400, 'Nothing to try');
    // Section looks of the tried look, for the rooflines being tried.
    const sections: Record<string, SegmentLook> = {};
    if (look && !b.segment) {
      for (const sec of db.listSections()) {
        const own = look.sections?.[sec.id];
        if (own && ids.includes(sec.rooflineId)) sections[sec.id] = cleanSegment(own);
      }
    }
    await engine.tryOn(b.label ?? look?.name ?? 'Preview', segments, num(b.seconds ?? 20, 'seconds', 3, 120), sections);
    return ok(reply);
  });
  app.post('/api/try/cancel', async (_req, reply) => {
    engine.cancelTry(true);
    return ok(reply);
  });

  // ---------- looks ----------

  app.post('/api/looks', async (req, reply) => {
    const b = req.body as Partial<Look>;
    const rooflineIds = new Set(db.listRooflines().map((r) => r.id));
    const segments: Record<string, SegmentLook> = {};
    for (const [k, v] of Object.entries(b.segments ?? {})) if (rooflineIds.has(k)) segments[k] = cleanSegment(v);
    const sameAs: Record<string, string> = {};
    for (const [k, v] of Object.entries(b.sameAs ?? {})) if (rooflineIds.has(k) && rooflineIds.has(v) && k !== v) sameAs[k] = v;
    if (Object.keys(segments).length === 0) throw new HttpError(400, 'A look needs at least one roofline');
    const sectionIds = new Set(db.listSections().map((x) => x.id));
    const sections: Record<string, SegmentLook> = {};
    for (const [k, v] of Object.entries(b.sections ?? {})) if (sectionIds.has(k)) sections[k] = cleanSegment(v);
    const look: Look = { id: typeof b.id === 'string' && b.id ? b.id : db.newId(), name: str(b.name, 'name', 80), segments, sameAs, sections };
    db.saveLook(look);
    await engine.apply('look saved');
    return reply.send({ look, snapshot: engine.snapshot() });
  });
  app.delete('/api/looks/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const uses = [
      ...db.listPlaylists().filter((p) => p.steps.some((s) => s.lookId === id)).map((p) => `playlist "${p.name}"`),
      ...db.listRules().filter((r) => r.target.kind === 'look' && r.target.id === id).map(() => 'the schedule'),
    ];
    if (uses.length) throw new HttpError(409, `This look is used in ${[...new Set(uses)].join(' and ')}. Remove it there first.`);
    db.deleteLook(id);
    const s = db.getSettings();
    if (s.fallbackLookId === id) db.saveSettings({ ...s, fallbackLookId: null });
    const rt = db.getRuntime();
    if (rt.manual && Object.values(rt.manual).some((t) => t.kind === 'look' && t.id === id)) db.saveRuntime({ ...rt, manual: null, manualSince: null });
    await engine.apply('look deleted');
    return ok(reply);
  });

  // ---------- palettes ----------

  app.post('/api/palettes', async (req, reply) => {
    const b = req.body as Partial<Palette>;
    const stops = normalizeStops(
      (Array.isArray(b.stops) ? b.stops : []).slice(0, 16).map((s) => ({
        pos: num(s.pos, 'pos', 0, 255),
        color: [num(s.color?.[0], 'r', 0, 255), num(s.color?.[1], 'g', 0, 255), num(s.color?.[2], 'b', 0, 255)] as [number, number, number],
      })),
    );
    const existing = db.listPalettes().find((p) => p.id === b.id);
    const changedStops = !existing || JSON.stringify(existing.stops) !== JSON.stringify(stops);
    const palette: Palette = {
      id: existing?.id ?? db.newId(),
      name: str(b.name, 'name', 60),
      stops,
      deviceSlot: existing?.deviceSlot ?? null,
      synced: existing ? existing.synced && !changedStops : false,
    };
    db.savePalette(palette);
    await engine.syncPalettes().catch(() => {});
    await engine.apply('palette saved', changedStops);
    return reply.send({ palette: db.listPalettes().find((p) => p.id === palette.id), snapshot: engine.snapshot() });
  });
  app.delete('/api/palettes/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const p = db.listPalettes().find((x) => x.id === id);
    if (!p) throw new HttpError(404, 'No such palette');
    const users = db
      .listLooks()
      .filter((l) => [...Object.values(l.segments), ...Object.values(l.sections ?? {})].some((s) => s.source.kind === 'palette' && s.source.paletteId === id));
    if (users.length) throw new HttpError(409, `Used in ${users.map((l) => `"${l.name}"`).join(', ')}. Change those looks first.`);
    db.deletePalette(id);
    releaseSlot(db, p.deviceSlot);
    return ok(reply);
  });
  app.post('/api/palettes/sync', async (_req, reply) => {
    await engine.syncPalettes();
    await engine.apply('palettes synced', true);
    return ok(reply);
  });

  // ---------- playlists ----------

  app.post('/api/playlists', async (req, reply) => {
    const b = req.body as Partial<Playlist>;
    const lookIds = new Set(db.listLooks().map((l) => l.id));
    const steps = (Array.isArray(b.steps) ? b.steps : [])
      .filter((s) => lookIds.has(s.lookId))
      .map((s) => ({ lookId: s.lookId, duration: num(s.duration, 'duration', 5, 86400) }));
    const playlist: Playlist = {
      id: typeof b.id === 'string' && b.id ? b.id : db.newId(),
      name: str(b.name, 'name', 80),
      steps,
      order: b.order === 'shuffle' ? 'shuffle' : 'in-order',
      transition: num(b.transition ?? 2, 'transition', 0, 60),
      end: b.end === 'hold-last' ? 'hold-last' : 'repeat',
    };
    db.savePlaylist(playlist);
    await engine.apply('playlist saved');
    return reply.send({ playlist, snapshot: engine.snapshot() });
  });
  app.delete('/api/playlists/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    if (db.listRules().some((r) => r.target.kind === 'playlist' && r.target.id === id))
      throw new HttpError(409, 'This playlist is on the schedule. Remove it there first.');
    db.deletePlaylist(id);
    const rt = db.getRuntime();
    if (rt.manual && Object.values(rt.manual).some((t) => t.kind === 'playlist' && t.id === id)) db.saveRuntime({ ...rt, manual: null, manualSince: null });
    await engine.apply('playlist deleted');
    return ok(reply);
  });

  // ---------- schedule ----------

  app.post('/api/rules', async (req, reply) => {
    const b = req.body as Partial<ScheduleRule>;
    if (!isTarget(b.target)) throw new HttpError(400, 'target is required');
    const m = b.match;
    if (!isValidMatch(m)) throw new HttpError(400, 'The dates are not valid (months 1-12, days 1-31, trigger names in lower case letters, digits and dashes)');
    if (!targetExists(b.target)) throw new HttpError(400, 'That look or playlist does not exist');
    const rules = db.listRules();
    const rule: ScheduleRule = {
      id: typeof b.id === 'string' && b.id ? b.id : db.newId(),
      priority: Number.isFinite(b.priority) ? Number(b.priority) : rules.length,
      target: b.target,
      match: m,
      enabled: b.enabled !== false,
      color: typeof b.color === 'string' ? b.color.slice(0, 20) : '#F5B544',
    };
    db.saveRule(rule);
    await engine.apply('rule saved');
    return ok(reply);
  });
  app.post('/api/rules/order', async (req, reply) => {
    const ids = (req.body as { ids?: string[] }).ids ?? [];
    const rules = db.listRules();
    db.transaction(() => ids.forEach((id, i) => {
      const r = rules.find((x) => x.id === id);
      if (r) db.saveRule({ ...r, priority: i });
    }));
    await engine.apply('rules reordered');
    return ok(reply);
  });
  app.delete('/api/rules/:id', async (req, reply) => {
    db.deleteRule((req.params as { id: string }).id);
    await engine.apply('rule deleted');
    return ok(reply);
  });

  app.put('/api/settings', async (req, reply) => {
    const b = req.body as Partial<Settings>;
    const s = db.getSettings();
    const hm = (v: unknown, d: string) => (typeof v === 'string' && /^([01]?\d|2[0-3]):[0-5]\d$/.test(v) ? v : d);
    const next: Settings = {
      ...s,
      onTime:
        b.onTime?.kind === 'time'
          ? { kind: 'time', at: hm(b.onTime.at, '17:00') }
          : b.onTime?.kind === 'sunset'
            ? { kind: 'sunset', offsetMinutes: num(b.onTime.offsetMinutes ?? 0, 'offset', -180, 180) }
            : s.onTime,
      offTime: hm(b.offTime, s.offTime),
      offTimeWeekend: b.offTimeWeekend === undefined ? s.offTimeWeekend : b.offTimeWeekend === null ? null : hm(b.offTimeWeekend, s.offTimeWeekend ?? s.offTime),
      morning:
        b.morning && typeof b.morning === 'object'
          ? {
              enabled: typeof b.morning.enabled === 'boolean' ? b.morning.enabled : s.morning.enabled,
              on: hm(b.morning.on, s.morning.on),
              sunriseOffsetMinutes:
                b.morning.sunriseOffsetMinutes !== undefined ? num(b.morning.sunriseOffsetMinutes, 'sunriseOffsetMinutes', -180, 180) : s.morning.sunriseOffsetMinutes,
            }
          : s.morning,
      latitude: b.latitude !== undefined ? num(b.latitude, 'latitude', -90, 90) : s.latitude,
      longitude: b.longitude !== undefined ? num(b.longitude, 'longitude', -180, 180) : s.longitude,
      timeZone: typeof b.timeZone === 'string' && isTimeZone(b.timeZone) ? b.timeZone : s.timeZone,
      powerOwner: b.powerOwner === 'home-assistant' ? 'home-assistant' : b.powerOwner === 'app' ? 'app' : s.powerOwner,
      fallbackLookId:
        b.fallbackLookId === undefined
          ? s.fallbackLookId
          : b.fallbackLookId === null
            ? null
            : db.listLooks().some((l) => l.id === b.fallbackLookId)
              ? b.fallbackLookId
              : s.fallbackLookId,
      brightnessCap: b.brightnessCap !== undefined ? num(b.brightnessCap, 'brightnessCap', 1, 255) : s.brightnessCap,
      transition: b.transition !== undefined ? num(b.transition, 'transition', 0, 60) : s.transition,
      scanBrightness: b.scanBrightness !== undefined ? num(b.scanBrightness, 'scanBrightness', 1, 255) : s.scanBrightness,
      favoriteEffects: Array.isArray(b.favoriteEffects)
        ? [...new Set(b.favoriteEffects.map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n <= 255))].slice(0, 80)
        : s.favoriteEffects,
      favoritePalettes: Array.isArray(b.favoritePalettes)
        ? [...new Set(b.favoritePalettes.map(Number).filter((n) => Number.isInteger(n) && n >= 6 && n <= 255))].slice(0, 80)
        : s.favoritePalettes,
    };
    db.saveSettings(next);
    await engine.apply('settings');
    return ok(reply);
  });

  // ---------- setup ----------

  app.put('/api/rooflines', async (req, reply) => {
    const list = (req.body as { rooflines?: Roofline[] }).rooflines ?? [];
    const ledCount = db.getController()?.ledCount ?? Infinity;
    const clean = list.map((r, i) => ({
      id: typeof r.id === 'string' && r.id ? r.id : db.newId(),
      name: str(r.name, 'name', 40),
      start: Math.round(num(r.start, 'start', 0, ledCount)),
      count: Math.round(num(r.count, 'count', 1, ledCount)),
      order: i,
    }));
    const sorted = [...clean].sort((a, b) => a.start - b.start);
    for (let i = 1; i < sorted.length; i++) {
      if (sorted[i].start < sorted[i - 1].start + sorted[i - 1].count) throw new HttpError(400, `${sorted[i - 1].name} and ${sorted[i].name} overlap`);
    }
    for (const r of clean) if (r.start + r.count > ledCount) throw new HttpError(400, `${r.name} goes past the last LED (${ledCount})`);
    if (clean.length === 0) throw new HttpError(400, 'At least one roofline is needed');
    db.replaceRooflines(clean);
    await engine.apply('rooflines changed', true);
    return ok(reply);
  });

  // ---------- map & photo ----------

  app.get('/api/map', async () => {
    const photo = db.getPhoto();
    return {
      points: db.listMapPoints(),
      photo: photo ? { url: `/api/photo?t=${encodeURIComponent(photo.takenAt)}`, width: photo.width, height: photo.height } : null,
      sections: db.listSections(),
    };
  });
  app.put('/api/map', async (req, reply) => {
    const b = req.body as { points?: MapPoint[]; sections?: Section[] };
    if (Array.isArray(b.points)) {
      db.replaceMapPoints(
        b.points.map((p) => ({ index: Math.round(num(p.index, 'index', 0)), x: num(p.x, 'x', 0, 1), y: num(p.y, 'y', 0, 1), estimated: !!p.estimated })),
      );
    }
    if (Array.isArray(b.sections)) {
      const rl = new Set(db.listRooflines().map((r) => r.id));
      db.replaceSections(
        b.sections
          .filter((s) => rl.has(s.rooflineId))
          .map((s) => ({ id: s.id || db.newId(), rooflineId: s.rooflineId, name: str(s.name, 'name', 40), first: Math.round(num(s.first, 'first', 0)), last: Math.round(num(s.last, 'last', 0)) })),
      );
    }
    engine.emit('change');
    return ok(reply);
  });
  app.addContentTypeParser(['image/jpeg', 'image/png', 'image/webp'], { parseAs: 'buffer', bodyLimit: 15 * 1024 * 1024 }, (_req, body, done) => done(null, body));
  app.post('/api/photo', async (req, reply) => {
    const q = req.query as { w?: string; h?: string };
    const buf = req.body as Buffer;
    if (!Buffer.isBuffer(buf) || buf.length === 0) throw new HttpError(400, 'Send the photo as the request body');
    const ext = String(req.headers['content-type']).split('/')[1] ?? 'jpeg';
    const path = join(photosDir, `house.${ext}`);
    writeFileSync(path, buf);
    db.setPhoto({ path, width: Math.round(num(q.w, 'w', 1)), height: Math.round(num(q.h, 'h', 1)), takenAt: new Date().toISOString() });
    engine.emit('change');
    return ok(reply);
  });
  app.get('/api/photo', async (_req, reply) => {
    const p = db.getPhoto();
    if (!p || !existsSync(p.path)) throw new HttpError(404, 'No photo yet');
    const ext = p.path.split('.').pop();
    return reply.type(`image/${ext}`).header('cache-control', 'max-age=31536000, immutable').send(readFileSync(p.path));
  });

  // ---------- scan ----------

  // The latest scan's camera frames, kept for troubleshooting the decoder against real captures.
  // Bounded so nothing on the network can fill the disk through it: frames of the scan started
  // in the last 15 minutes only, at most 64 MB in all.
  const scanDebugDir = join(dataDir, 'scan-debug');
  const SCAN_DEBUG_MAX_BYTES = 64 * 1024 * 1024;
  let scanDebug: { frames: number; startedAt: number; bytes: number } | null = null;
  const recentScan = () => {
    if (!scanDebug || Date.now() - scanDebug.startedAt > 15 * 60_000) throw new HttpError(409, 'No recent scan');
    return scanDebug;
  };
  const takeScanDebug = (bytes: number) => {
    const debug = recentScan();
    if (debug.bytes + bytes > SCAN_DEBUG_MAX_BYTES) throw new HttpError(413, 'Scan frames are over the size limit');
    debug.bytes += bytes;
  };
  app.post('/api/scan/start', async (req) => {
    const passes = num((req.body as { passes?: number })?.passes ?? 4, 'passes', 1, 8);
    const plan = engine.startScan(passes);
    rmSync(scanDebugDir, { recursive: true, force: true });
    mkdirSync(scanDebugDir, { recursive: true });
    scanDebug = { frames: plan.frames.length, startedAt: Date.now(), bytes: 0 };
    return { ledCount: plan.ledCount, passes: plan.passes, bits: plan.bits, totalBits: plan.totalBits, frames: plan.frames.length };
  });
  app.post('/api/scan/frame', async (req) => {
    const status = engine.scanStatus();
    if (!status.active) throw new HttpError(409, 'No scan in progress');
    const k = Math.round(num((req.body as { frame?: number }).frame, 'frame', -1, status.totalFrames - 1));
    return engine.showScanFrame(k);
  });
  app.post('/api/scan/stop', async () => {
    engine.stopScan(true);
    return { ok: true };
  });
  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: 16 * 1024 * 1024 }, (_req, body, done) => done(null, body));
  /** One captured frame: 8-bit luma of a crop (x, y, w, h in frame pixels, every `step`th pixel), maybe gzipped. */
  app.post('/api/scan/debug/frame', async (req) => {
    const q = req.query as Record<string, string | undefined>;
    const buf = req.body as Buffer;
    if (!Buffer.isBuffer(buf) || buf.length === 0) throw new HttpError(400, 'Send the frame as the request body');
    const { frames } = recentScan();
    const k = Number(q.k);
    if (!Number.isInteger(k) || k < -1 || k >= frames) throw new HttpError(400, 'k is not a frame of this scan');
    const int = (v: string | undefined, name: string, min: number) => Math.round(num(v, name, min, 10_000));
    const crop = { k, x: int(q.x, 'x', 0), y: int(q.y, 'y', 0), w: int(q.w, 'w', 1), h: int(q.h, 'h', 1), step: int(q.step ?? '1', 'step', 1), gz: q.gz === '1' };
    const warp = (q.warp ?? '').split(',').map(Number);
    const file = `frame-${k}.gray${crop.gz ? '.gz' : ''}`;
    const line = JSON.stringify({ ...crop, ...(warp.length === 6 && warp.every(Number.isFinite) ? { warp } : {}), file }) + '\n';
    takeScanDebug(buf.length + Buffer.byteLength(line));
    mkdirSync(scanDebugDir, { recursive: true });
    writeFileSync(join(scanDebugDir, file), buf);
    appendFileSync(join(scanDebugDir, 'frames.jsonl'), line);
    return { ok: true };
  });
  app.post('/api/scan/debug/meta', async (req) => {
    const json = JSON.stringify(req.body ?? {}, null, 2);
    takeScanDebug(Buffer.byteLength(json));
    mkdirSync(scanDebugDir, { recursive: true });
    writeFileSync(join(scanDebugDir, 'meta.json'), json);
    return { ok: true };
  });

  /** Simulated camera for development against the mock controller. */
  app.get('/api/dev/camera', async (req, reply) => {
    if (!opts.mockUrl) throw new HttpError(404, 'Only available with the mock controller');
    const q = req.query as { w?: string; h?: string };
    const r = await fetch(`${opts.mockUrl}/camera?w=${Number(q.w) || 320}&h=${Number(q.h) || 160}`);
    return reply
      .type('application/octet-stream')
      .header('x-width', r.headers.get('x-width') ?? '')
      .header('x-height', r.headers.get('x-height') ?? '')
      .send(Buffer.from(await r.arrayBuffer()));
  });

  // ---------- websocket ----------

  const wss = new WebSocketServer({ noServer: true });
  const clients = new Set<WebSocket>();
  const liveClients = new Set<WebSocket>();
  const send = (ws: WebSocket, m: ServerMessage) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(m));
  let pending: NodeJS.Timeout | null = null;
  let closed = false;
  app.addHook('preClose', async () => {
    closed = true;
    if (pending) clearTimeout(pending);
    for (const c of clients) c.terminate();
    wss.close();
  });
  engine.on('change', () => {
    if (pending || closed) return;
    pending = setTimeout(() => {
      pending = null;
      try {
        const snap = engine.snapshot();
        for (const c of clients) send(c, { type: 'snapshot', snapshot: snap });
      } catch (e) {
        engine.log.error(`snapshot failed: ${(e as Error).stack ?? e}`);
      }
    }, 30);
  });
  engine.on('scan', (status) => {
    for (const c of clients) send(c, { type: 'scan', status });
  });
  let lastLive = 0;
  engine.on('live', (rgb) => {
    const now = Date.now();
    if (now - lastLive < 50) return;
    lastLive = now;
    const msg: ServerMessage = { type: 'live', rgb: Buffer.from(rgb).toString('base64'), n: rgb.length / 3 };
    for (const c of liveClients) send(c, msg);
  });
  app.server.on('upgrade', (req, socket, head) => {
    if (!req.url?.startsWith('/api/ws')) return;
    if (!hostAllowed(req.headers.host) || !sameOrigin(req.headers.origin, req.headers.host)) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }
    if (auth?.required && !auth.isSignedIn(req.headers.cookie)) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      clients.add(ws);
      send(ws, { type: 'snapshot', snapshot: engine.snapshot() });
      ws.on('message', (raw) => {
        try {
          const m = JSON.parse(String(raw)) as { live?: boolean };
          if (m.live === true && !liveClients.has(ws)) {
            liveClients.add(ws);
            engine.subscribeLive();
          } else if (m.live === false && liveClients.delete(ws)) engine.unsubscribeLive();
        } catch {
          /* ignore */
        }
      });
      ws.on('close', () => {
        clients.delete(ws);
        if (liveClients.delete(ws)) engine.unsubscribeLive();
      });
    });
  });
}

/**
 * Without ALLOWED_HOSTS: IP addresses, localhost, this machine's name and local network names
 * (.local, .lan, .home.arpa, Tailscale .ts.net). A DNS-rebinding attacker's domain is refused.
 */
export function defaultHostAllowed(name: string): boolean {
  if (isIP(name)) return true;
  const me = hostname().toLowerCase();
  if (name === 'localhost' || name === me || name === me.split('.')[0]) return true;
  return /\.(local|lan|home\.arpa|ts\.net|localhost)$/.test(name) || !name.includes('.');
}

function isTimeZone(tz: string) {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}
