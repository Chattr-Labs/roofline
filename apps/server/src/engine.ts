// The engine decides what every roofline shows, pushes complete state to WLED, runs the
// schedule and playlists, and notices changes made outside Roofline.

import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import {
  compileState,
  diffAgainstDevice,
  evaluateSchedule,
  frameRGB,
  makeScanPlan,
  masterBrightness,
  parseFxData,
  playlistPosition,
  resolveLookSegment,
  type AppSnapshot,
  type EffectMeta,
  type Look,
  type Roofline,
  type ScanPlan,
  type ScanStatus,
  type SegmentLook,
  type Runtime,
  type ShowingEntry,
  type SunTimes,
  type TargetRef,
  type WledInfo,
  type WledStateIn,
  type WledStateOut,
} from '@roofline/shared';
import type { Db } from './db.ts';
import type { Logger } from './log.ts';
import type { WledClient } from './wled-client.ts';
import { syncPalettes } from './palette-sync.ts';

// suncalc is CommonJS with ES-style typings; load it through require.
const SunCalc = createRequire(import.meta.url)('suncalc') as typeof import('suncalc');

export interface EngineEvents {
  change: [];
  live: [Uint8Array];
  scan: [ScanStatus];
}

export interface DeviceCatalog {
  version: string;
  effects: EffectMeta[];
  paletteNames: string[];
  paletteColors: Record<string, unknown>;
}

interface TryOut {
  until: number;
  label: string;
  segments: Record<string, SegmentLook>;
  /** sectionId -> own look, for the look being tried. */
  sections: Record<string, SegmentLook>;
  timer: NodeJS.Timeout;
  /** Power fields to put back when the try ends (the try may have switched the lights on). */
  restore: Pick<Runtime, 'power' | 'powerOverride' | 'powerOverrideUntil'> | null;
}

export interface EngineOptions {
  db: Db;
  client: WledClient;
  log: Logger;
  mock: boolean;
  now?: () => Date;
  /** Apply on start (and on reconnect) so the lights match Roofline. */
  applyOnStart?: boolean;
}

const sunTimes = (lat: number, lon: number): SunTimes => {
  const at = (noon: Date, which: 'sunset' | 'sunrise', fallbackHours: number) => {
    const t = SunCalc.getTimes(noon, lat, lon)[which];
    // Polar edge case: no sunset or sunrise; fall back to six hours either side of noon.
    return !t || Number.isNaN(t.getTime()) ? new Date(noon.getTime() + fallbackHours * 3600_000) : t;
  };
  return { sunset: (noon) => at(noon, 'sunset', 6), sunrise: (noon) => at(noon, 'sunrise', -6) };
};

export class Engine extends EventEmitter<EngineEvents> {
  readonly db: Db;
  readonly client: WledClient;
  readonly log: Logger;
  readonly mock: boolean;
  private now: () => Date;
  private applyOnStart: boolean;

  lastSent: WledStateOut | null = null;
  private lastSentAt = 0;
  outside: { changed: boolean; details: string[] } = { changed: false, details: [] };
  warnings: string[] = [];
  catalog: DeviceCatalog | null = null;
  /** Set by the MQTT bridge. */
  mqtt = { configured: false, connected: false };
  info: WledInfo | null = null;
  private tryOut: TryOut | null = null;
  private tickTimer: NodeJS.Timeout | null = null;
  private edgeTimer: NodeJS.Timeout | null = null;
  private lastScheduledOn: boolean | null = null;
  private lastLightsOn: boolean | null = null;
  private liveSubscribers = 0;
  private applying: Promise<void> = Promise.resolve();
  private stopped = false;

  // scan
  private scan: {
    plan: ScanPlan;
    frame: number;
    seq: number;
    timer: NodeJS.Timeout | null;
    resends: NodeJS.Timeout[];
    idle: NodeJS.Timeout | null;
    level: number;
  } | null = null;

  constructor(opts: EngineOptions) {
    super();
    this.db = opts.db;
    this.client = opts.client;
    this.log = opts.log;
    this.mock = opts.mock;
    this.now = opts.now ?? (() => new Date());
    this.applyOnStart = opts.applyOnStart ?? true;
  }

  // ---------- lifecycle ----------

  async start() {
    this.client.on('state', (s, info) => this.onDeviceState(s, info));
    this.client.on('live', (rgb) => this.emit('live', rgb));
    this.client.on('online', (on) => {
      this.log.info(`WLED controller ${on ? 'online' : 'offline'}`);
      if (on) void this.onReconnect();
      this.emit('change');
    });
    this.client.connect();
    await this.refreshDevice().catch((e) => this.log.warn(`WLED not reachable at start: ${(e as Error).message}`));
    this.evaluateEdges();
    if (this.applyOnStart && this.client.online) await this.apply('start');
    this.tickTimer = setInterval(() => void this.tick(), 60_000);
    this.scheduleNextWake();
  }

  /** Resolves when no apply is in flight. */
  idle() {
    return this.applying;
  }

  stop() {
    this.stopped = true;
    if (this.recheckTimer) clearTimeout(this.recheckTimer);
    if (this.tickTimer) clearInterval(this.tickTimer);
    if (this.edgeTimer) clearTimeout(this.edgeTimer);
    if (this.tryOut) clearTimeout(this.tryOut.timer);
    this.stopScan(false);
  }

  private async onReconnect() {
    await this.refreshDevice().catch(() => {});
    // Back after being unreachable (often a power cut): the controller may be on its boot preset.
    if (this.applyOnStart) await this.apply('reconnect', true);
  }

  /** Read controller info, cache effect and palette metadata per firmware version, sync palettes. */
  async refreshDevice() {
    const info = await this.client.getInfo();
    this.info = info;
    const existing = this.db.getController();
    this.db.saveController({
      id: existing?.id ?? 'main',
      host: this.client.host,
      version: info.ver,
      ledCount: info.leds.count,
      rgbw: !!info.leds.rgbw,
      maxSegments: info.leds.maxseg ?? 32,
      lastSeen: this.now().toISOString(),
    });
    const cacheKey = `catalog:${info.ver}:${info.vid}`;
    let cat = this.db.getKv<DeviceCatalog | null>(cacheKey, null);
    if (!cat) {
      const [names, fxdata, paletteNames] = await Promise.all([this.client.getEffects(), this.client.getFxData(), this.client.getPaletteNames()]);
      const paletteColors = await this.client.getPaletteColors();
      cat = { version: info.ver, effects: parseFxData(names, fxdata), paletteNames, paletteColors };
      this.db.setKv(cacheKey, cat);
    }
    this.catalog = cat;
    if (this.db.listRooflines().length === 0) await this.seedRooflines(info);
    await this.syncPalettes();
  }

  private syncing: Promise<boolean> = Promise.resolve(false);
  /** Serialised: a reconnect and a reboot can both ask for a sync at the same time. */
  syncPalettes(): Promise<boolean> {
    this.syncing = this.syncing
      .catch(() => false)
      .then(async () => {
        const changed = await syncPalettes(this.db, this.client, this.log, this.info?.ver ?? null);
        if (changed) this.emit('change');
        return changed;
      });
    return this.syncing;
  }

  /** First run: suggest rooflines from the segments WLED has now. Editable in Setup. */
  private async seedRooflines(info: WledInfo) {
    let segs: Array<{ start: number; stop: number; n?: string }> = [];
    try {
      segs = (await this.client.getState()).seg.filter((s) => s.stop > s.start);
    } catch {
      /* ignore */
    }
    if (segs.length === 0) segs = [{ start: 0, stop: info.leds.count }];
    const named = segs.map((s, i) => {
      const n = (s.n ?? '').toLowerCase();
      const name = /top|upper/.test(n) ? 'Upper' : /bottom|lower/.test(n) ? 'Lower' : segs.length === 1 ? 'Roofline' : `Roofline ${i + 1}`;
      return { name, start: s.start, count: s.stop - s.start };
    });
    // Show Upper first.
    const rank = (n: string) => (n === 'Upper' ? 0 : n === 'Lower' ? 1 : 2);
    const sorted = [...named].sort((a, b) => rank(a.name) - rank(b.name) || a.start - b.start);
    const rooflines: Roofline[] = sorted.map((r, i) => ({ id: r.name === 'Upper' ? 'upper' : r.name === 'Lower' ? 'lower' : this.db.newId(), name: r.name, start: r.start, count: r.count, order: i }));
    this.db.replaceRooflines(rooflines);
    this.log.info(`Created rooflines from controller segments: ${rooflines.map((r) => `${r.name} ${r.start}+${r.count}`).join(', ')}`);
  }

  // ---------- what should be showing ----------

  private scheduleEval() {
    const s = this.db.getSettings();
    return evaluateSchedule(this.now(), s, this.db.listRules(), this.db.getRuntime().triggers, sunTimes(s.latitude, s.longitude));
  }

  /** Should the lights be on right now? */
  lightsOn(): boolean {
    const rt = this.db.getRuntime();
    const s = this.db.getSettings();
    const overrideLive = rt.powerOverride !== null && (!rt.powerOverrideUntil || this.now() < new Date(rt.powerOverrideUntil));
    if (overrideLive) return rt.powerOverride as boolean;
    if (s.powerOwner === 'home-assistant') return rt.power;
    return this.scheduleEval().scheduledOn;
  }

  showing(): Record<string, ShowingEntry & { segment: SegmentLook | null }> {
    const rooflines = this.db.listRooflines();
    const looks = new Map(this.db.listLooks().map((l) => [l.id, l]));
    const playlists = new Map(this.db.listPlaylists().map((p) => [p.id, p]));
    const rt = this.db.getRuntime();
    const ev = this.scheduleEval();
    const now = this.now();
    const out: Record<string, ShowingEntry & { segment: SegmentLook | null }> = {};
    for (const r of rooflines) {
      if (this.tryOut && this.tryOut.segments[r.id]) {
        out[r.id] = { target: null, lookId: null, source: 'try', segment: this.tryOut.segments[r.id] };
        continue;
      }
      let target: TargetRef | null = rt.manual?.[r.id] ?? null;
      let source: ShowingEntry['source'] = target ? 'manual' : 'none';
      const since = rt.manualSinceBy?.[r.id] ?? rt.manualSince;
      let epoch = since ? new Date(since) : now;
      if (!target) {
        target = ev.target;
        source = ev.rule ? 'schedule' : target ? 'fallback' : 'none';
        epoch = ev.scheduledOn ? ev.night.on : this.scheduleEpoch(target);
      }
      let look: Look | undefined;
      let playlist: ShowingEntry['playlist'];
      if (target?.kind === 'look') look = looks.get(target.id);
      else if (target?.kind === 'playlist') {
        const p = playlists.get(target.id);
        const pos = p ? playlistPosition(p, epoch, now) : null;
        if (pos) {
          look = looks.get(pos.lookId);
          playlist = { stepIndex: pos.stepIndex, stepEndsAt: pos.stepEndsAt?.toISOString() ?? null };
        }
      }
      // Nothing scheduled and no fallback: use the first look so the lights still show something.
      if (!look && !target) look = [...looks.values()][0];
      const dark = (rt.dark ?? []).includes(r.id);
      out[r.id] = {
        target,
        lookId: look?.id ?? null,
        source,
        playlist,
        segment: look && !dark ? resolveLookSegment(look, r.id, rooflines) : null,
      };
    }
    return out;
  }

  /**
   * Start time for a scheduled playlist when the lights are on outside the app's own window
   * (Home Assistant or a hand switch turned them on): remembered from when it first showed.
   */
  private epochFor: { key: string; since: Date } | null = null;
  private scheduleEpoch(target: TargetRef | null): Date {
    const key = JSON.stringify(target);
    if (!this.epochFor || this.epochFor.key !== key) this.epochFor = { key, since: this.now() };
    return this.epochFor.since;
  }

  compile(): { state: WledStateOut; warnings: string[] } {
    const settings = this.db.getSettings();
    const rt = this.db.getRuntime();
    const showing = this.showing();
    const segments: Record<string, SegmentLook | null> = {};
    for (const [id, s] of Object.entries(showing)) segments[id] = s.segment;
    // Sections with their own look in whatever look their roofline shows.
    const sections = this.db.listSections();
    const looks = new Map(this.db.listLooks().map((l) => [l.id, l]));
    const sectionSegments: Record<string, SegmentLook> = {};
    for (const sec of sections) {
      const sh = showing[sec.rooflineId];
      const own = !sh?.segment ? undefined : sh.source === 'try' ? this.tryOut?.sections[sec.id] : looks.get(sh.lookId ?? '')?.sections?.[sec.id];
      if (own) sectionSegments[sec.id] = own;
    }
    const controller = this.db.getController();
    const transition = this.currentTransition(settings.transition);
    return compileState({
      rooflines: this.db.listRooflines(),
      segments,
      palettes: this.db.listPalettes(),
      power: this.lightsOn(),
      brightness: masterBrightness(rt.brightness, settings.brightnessCap),
      transition,
      maxSegments: controller?.maxSegments ?? 32,
      wledVersion: controller?.version ?? null,
      sections,
      sectionSegments,
    });
  }

  /** Playlists use their own fade between steps (only when a playlist is actually showing). */
  private currentTransition(fallback: number): number {
    const playlists = this.db.listPlaylists();
    for (const sh of Object.values(this.showing())) {
      const t = sh.target;
      if (t?.kind === 'playlist') {
        const p = playlists.find((x) => x.id === t.id);
        if (p) return p.transition;
      }
    }
    return fallback;
  }

  /** Compile and send. Serialised so two applies never interleave. */
  apply(reason: string, force = false): Promise<void> {
    this.applying = this.applying.then(() => this.doApply(reason, force)).catch((e) => this.log.warn(`apply failed: ${(e as Error).message}`));
    return this.applying;
  }

  private async doApply(reason: string, force: boolean) {
    if (this.scan || this.stopped) return;
    if (this.db.listRooflines().length === 0) return;
    try {
      // Power intent, not the compiled "on": all rooflines dark or brightness 0 is not "lights off".
      const intended = this.lightsOn();
      if (this.lastLightsOn === true && !intended) this.onLightsWentOff();
      if (!intended) this.epochFor = null;
      this.lastLightsOn = intended;
      const { state, warnings } = this.compile();
      this.warnings = warnings;
      const same = this.lastSent && JSON.stringify(this.lastSent) === JSON.stringify(state);
      // Unchanged desired state is not re-sent, even after an outside change: no fighting in a loop.
      if (same && !force) return;
      this.log.info(`apply (${reason}): on=${state.on} bri=${state.bri}`);
      this.lastSentAt = Date.now();
      this.pendingSent = state;
      try {
        await this.client.postState(state);
        this.lastSent = state;
      } finally {
        this.pendingSent = null;
      }
      this.outside = { changed: false, details: [] };
    } finally {
      // Always tell clients (web, MQTT): runtime may have changed even if the controller is unreachable.
      this.emit('change');
      this.scheduleNextWake();
    }
  }

  /** "Picking a look by hand holds until the lights next turn off." */
  private onLightsWentOff() {
    const rt = this.db.getRuntime();
    if (rt.manual || rt.dark?.length) {
      this.log.info('lights turned off: manual pick cleared, back to the schedule');
      this.db.saveRuntime({ ...rt, manual: null, manualSince: null, manualSinceBy: {}, dark: [] });
    }
  }

  private recheckTimer: NodeJS.Timeout | null = null;
  /** The state being sent right now (compare pushes against it, not the previous one). */
  private pendingSent: WledStateOut | null = null;
  private lastUptime = -1;
  private lastUptimeAt = 0;

  private onDeviceState(s: WledStateIn, info: WledInfo | null) {
    if (info) {
      // Uptime going backwards means the controller rebooted into its own boot preset:
      // put Roofline's state back (this is not someone else's change, so it is not "fighting").
      // Compare with the uptime we expect now (the last reading may be hours old).
      const up = Number(info.uptime ?? -1);
      const expected = this.lastUptime >= 0 ? this.lastUptime + (Date.now() - this.lastUptimeAt) / 1000 : -1;
      const rebooted = expected >= 0 && up >= 0 && up + 30 < expected;
      if (up >= 0) {
        this.lastUptime = up;
        this.lastUptimeAt = Date.now();
      }
      this.info = info;
      if (rebooted && !this.scan) {
        this.log.info('controller restarted; applying Roofline state again');
        void this.refreshDevice()
          .catch(() => {})
          .then(() => this.apply('controller restarted', true));
        return;
      }
    }
    if (this.scan || !this.lastSent) return;
    if (info?.live) return; // realtime data is not a state change
    const intended = this.pendingSent ?? this.lastSent;
    const details = diffAgainstDevice(intended, s as unknown as { on: boolean; bri: number; seg: Array<Record<string, unknown>> });
    // Right after our own write a push can still show the state before it: look again shortly
    // instead of trusting it (and instead of ignoring a real change made in that moment).
    if (details.length > 0 && Date.now() - this.lastSentAt < 1500) {
      if (this.recheckTimer) clearTimeout(this.recheckTimer);
      this.recheckTimer = setTimeout(() => {
        this.recheckTimer = null;
        if (this.stopped) return;
        this.client.getState().then((st) => this.onDeviceState(st, null)).catch(() => {});
      }, 1600);
      return;
    }
    const changed = details.length > 0;
    if (changed !== this.outside.changed || details.join() !== this.outside.details.join()) {
      if (changed) this.log.info(`changed outside Roofline: ${details.join('; ')}`);
      this.outside = { changed, details };
      this.emit('change');
    }
  }

  /** Detect schedule on/off edges and clear overrides at them. */
  private evaluateEdges() {
    const ev = this.scheduleEval();
    if (this.lastScheduledOn !== null && ev.scheduledOn !== this.lastScheduledOn) {
      const rt = this.db.getRuntime();
      this.log.info(`schedule edge: lights ${ev.scheduledOn ? 'on' : 'off'}`);
      this.db.saveRuntime({ ...rt, powerOverride: null, powerOverrideUntil: null });
    }
    this.lastScheduledOn = ev.scheduledOn;
  }

  async tick() {
    this.evaluateEdges();
    await this.apply('tick');
  }

  /** Wake exactly at the next schedule edge or playlist step change. */
  private scheduleNextWake() {
    if (this.edgeTimer) clearTimeout(this.edgeTimer);
    if (this.stopped) return;
    const now = this.now().getTime();
    const times: number[] = [this.scheduleEval().nextEdge.getTime()];
    for (const s of Object.values(this.showing())) if (s.playlist?.stepEndsAt) times.push(new Date(s.playlist.stepEndsAt).getTime());
    if (this.tryOut) times.push(this.tryOut.until);
    const next = Math.min(...times.filter((t) => t > now));
    if (!Number.isFinite(next)) return;
    const delay = Math.min(Math.max(250, next - now + 50), 60_000);
    this.edgeTimer = setTimeout(() => void this.tick(), delay);
  }

  // ---------- user actions ----------

  private updateRuntime(patch: Partial<ReturnType<Db['getRuntime']>>) {
    const rt = this.db.getRuntime();
    this.db.saveRuntime({ ...rt, ...patch });
  }

  /** Show a look or playlist by hand on some or all rooflines. */
  async show(target: TargetRef, rooflineIds?: string[]) {
    const rooflines = this.db.listRooflines();
    const ids = rooflineIds?.length ? rooflineIds : rooflines.map((r) => r.id);
    const current = this.showing();
    const manual: Record<string, TargetRef> = {};
    for (const r of rooflines) {
      if (ids.includes(r.id)) manual[r.id] = target;
      else {
        // Keep what the other rooflines show now.
        const prev = this.db.getRuntime().manual?.[r.id] ?? current[r.id]?.target ?? null;
        if (prev) manual[r.id] = prev;
      }
    }
    this.cancelTry(false);
    // When Home Assistant owns on/off, a pick only decides what shows when the lights are on.
    const turnOn = !this.lightsOn() && this.db.getSettings().powerOwner === 'app';
    const nowIso = this.now().toISOString();
    const prevRt = this.db.getRuntime();
    const manualSinceBy: Record<string, string> = {};
    for (const r of rooflines) {
      const same = prevRt.manual?.[r.id] && JSON.stringify(prevRt.manual[r.id]) === JSON.stringify(manual[r.id]);
      manualSinceBy[r.id] = ids.includes(r.id) || !same ? nowIso : (prevRt.manualSinceBy?.[r.id] ?? prevRt.manualSince ?? nowIso);
    }
    this.updateRuntime({ manual, manualSince: nowIso, manualSinceBy, ...(turnOn ? this.powerPatch(true) : {}) });
    await this.apply('show', true);
  }

  private powerPatch(on: boolean) {
    const s = this.db.getSettings();
    return s.powerOwner === 'home-assistant'
      ? { power: on, powerOverride: null, powerOverrideUntil: null }
      : { powerOverride: on, powerOverrideUntil: this.scheduleEval().nextEdge.toISOString() };
  }

  async setPower(on: boolean) {
    if (this.tryOut) this.tryOut.restore = null; // a hand switch wins over the try's restore
    this.updateRuntime(this.powerPatch(on));
    if (!on) this.onLightsWentOff();
    await this.apply('power', true);
  }

  async setBrightness(percent: number) {
    this.updateRuntime({ brightness: Math.max(0, Math.min(100, Math.round(percent))) });
    await this.apply('brightness');
  }

  async followSchedule() {
    this.cancelTry(false);
    this.updateRuntime({ manual: null, manualSince: null, manualSinceBy: {}, powerOverride: null });
    await this.apply('follow schedule', true);
  }

  async setTrigger(name: string, on: boolean) {
    const rt = this.db.getRuntime();
    const set = new Set(rt.triggers);
    if (on) set.add(name);
    else set.delete(name);
    this.updateRuntime({ triggers: [...set] });
    await this.apply(`trigger ${name}`);
  }

  /** Switch one roofline off (or back on) without changing what it shows. */
  async setRooflineDark(id: string, dark: boolean) {
    const rt = this.db.getRuntime();
    const set = new Set(rt.dark ?? []);
    if (dark) set.add(id);
    else set.delete(id);
    const patch: Partial<ReturnType<Db['getRuntime']>> = { dark: [...set] };
    if (!dark && !this.lightsOn()) Object.assign(patch, this.powerPatch(true));
    this.updateRuntime(patch);
    await this.apply(`roofline ${id} ${dark ? 'off' : 'on'}`, true);
  }

  /** Stop following the schedule: pin what is showing now as a manual pick. */
  async holdCurrent() {
    const showing = this.showing();
    const manual: Record<string, TargetRef> = {};
    for (const [id, s] of Object.entries(showing)) if (s.target) manual[id] = s.target;
    this.updateRuntime({ manual, manualSince: this.now().toISOString() });
    await this.apply('hold current');
  }

  async reapply() {
    await this.apply('re-apply', true);
  }

  /** "Try on the real lights": show temporarily, restore after `seconds`. */
  async tryOn(label: string, segments: Record<string, SegmentLook>, seconds = 20, sections: Record<string, SegmentLook> = {}) {
    this.cancelTry(false);
    const timer = setTimeout(() => !this.stopped && this.cancelTry(true), seconds * 1000);
    const rt = this.db.getRuntime();
    let restore: TryOut['restore'] = null;
    if (!this.lightsOn()) {
      restore = { power: rt.power, powerOverride: rt.powerOverride, powerOverrideUntil: rt.powerOverrideUntil ?? null };
      this.updateRuntime(this.powerPatch(true));
    }
    this.tryOut = { until: Date.now() + seconds * 1000, label, segments, sections, timer, restore };
    await this.apply('try on', true);
  }

  cancelTry(apply = true) {
    if (!this.tryOut) return;
    clearTimeout(this.tryOut.timer);
    if (this.tryOut.restore) this.updateRuntime(this.tryOut.restore);
    this.tryOut = null;
    if (apply) void this.apply('try ended', true);
  }

  // ---------- live preview ----------

  subscribeLive() {
    this.liveSubscribers++;
    if (this.liveSubscribers === 1) this.client.setLive(true);
  }
  unsubscribeLive() {
    this.liveSubscribers = Math.max(0, this.liveSubscribers - 1);
    if (this.liveSubscribers === 0) this.client.setLive(false);
  }

  // ---------- scan ----------

  scanStatus(): ScanStatus {
    return this.scan
      ? { active: true, frame: this.scan.frame, totalFrames: this.scan.plan.frames.length, seq: this.scan.seq }
      : { active: false, frame: -1, totalFrames: 0, seq: 0 };
  }

  startScan(passes = 4): ScanPlan {
    const controller = this.db.getController();
    const ledCount = controller?.ledCount ?? this.db.listRooflines().reduce((a, r) => Math.max(a, r.start + r.count), 0);
    const settings = this.db.getSettings();
    this.stopScan(false);
    this.cancelTry(false);
    const plan = makeScanPlan(ledCount, passes);
    const level = Math.max(1, Math.min(settings.scanBrightness, settings.brightnessCap));
    this.scan = { plan, frame: -1, seq: 0, timer: null, resends: [], idle: null, level };
    this.log.info(`scan started: ${ledCount} LEDs, ${plan.frames.length} frames, level ${level}`);
    this.touchScan();
    this.emit('scan', this.scanStatus());
    return plan;
  }

  /** Show frame k on the lights (or k = -1 for all dark). Re-sent every second so WLED keeps realtime mode. */
  showScanFrame(k: number) {
    if (!this.scan) throw new Error('No scan in progress');
    const scan = this.scan;
    scan.frame = k;
    scan.seq++;
    const rgb = k < 0 ? new Uint8Array(scan.plan.ledCount * 3) : frameRGB(scan.plan, scan.plan.frames[k], scan.level);
    this.client.sendDdp(rgb);
    if (scan.timer) clearInterval(scan.timer);
    for (const t of scan.resends) clearTimeout(t);
    // Wi-Fi drops a UDP packet now and then, which would leave part of the strip on the previous
    // pattern for a whole second. Send each new pattern again shortly after.
    scan.resends = [40, 120].map((ms) => setTimeout(() => this.client.sendDdp(rgb), ms));
    scan.timer = setInterval(() => this.client.sendDdp(rgb), 1000);
    this.touchScan();
    this.emit('scan', this.scanStatus());
    return this.scanStatus();
  }

  private touchScan() {
    if (!this.scan) return;
    if (this.scan.idle) clearTimeout(this.scan.idle);
    this.scan.idle = setTimeout(() => {
      this.log.warn('scan idle for 90 s, stopping');
      this.stopScan(true);
    }, 90_000);
  }

  stopScan(restore = true) {
    if (!this.scan) return;
    if (this.scan.timer) clearInterval(this.scan.timer);
    for (const t of this.scan.resends) clearTimeout(t);
    if (this.scan.idle) clearTimeout(this.scan.idle);
    this.scan = null;
    this.emit('scan', this.scanStatus());
    if (restore && !this.stopped) setTimeout(() => void this.apply('scan finished', true), 500);
  }

  // ---------- snapshot for the web app ----------

  snapshot(): AppSnapshot {
    const controller = this.db.getController();
    const ev = this.scheduleEval();
    const showing = this.showing();
    const photo = this.db.getPhoto();
    const pub: AppSnapshot['showing'] = {};
    for (const [id, s] of Object.entries(showing)) {
      const { segment: _segment, ...rest } = s;
      pub[id] = rest;
    }
    return {
      controller: {
        ...(controller ?? { id: 'main', host: this.client.host, version: null, ledCount: null, rgbw: false, maxSegments: 32, lastSeen: null }),
        online: this.client.online,
        error: this.client.lastError,
        mock: this.mock,
      },
      rooflines: this.db.listRooflines(),
      sections: this.db.listSections(),
      looks: this.db.listLooks(),
      palettes: this.db.listPalettes(),
      playlists: this.db.listPlaylists(),
      rules: this.db.listRules(),
      settings: this.db.getSettings(),
      runtime: this.db.getRuntime(),
      showing: pub,
      lightsOn: this.lightsOn(),
      schedule: {
        scheduledOn: ev.scheduledOn,
        window: ev.night.kind,
        onAt: ev.night.on.toISOString(),
        offAt: ev.night.off.toISOString(),
        nextEdge: ev.nextEdge.toISOString(),
        ruleId: ev.rule?.id ?? null,
      },
      outside: this.outside,
      tryOut: this.tryOut ? { until: new Date(this.tryOut.until).toISOString(), label: this.tryOut.label } : null,
      warnings: this.warnings,
      map: {
        hasMap: this.db.listMapPoints().length > 0,
        photo: photo ? { url: `/api/photo?t=${encodeURIComponent(photo.takenAt)}`, width: photo.width, height: photo.height } : null,
      },
      mqtt: this.mqtt,
    };
  }
}
