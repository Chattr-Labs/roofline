import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { NavLink } from 'react-router';
import { resolveLookSegment, type MapPoint, type Section, type SegmentLook } from '@roofline/shared';
import { request, useSnap, useStore } from '../store.tsx';
import { simulateFrame, totalLeds, type PreviewContext } from '../lib/preview.ts';
import { House, type FrameSource } from './House.tsx';
import { fxPreview, previewSegments } from '../lib/fxPreview.ts';

/** A block of LEDs on the shared WebAssembly strip, for as long as the component is mounted. */
export function useFxSlot(leds: number) {
  const [id, setId] = useState(0);
  const [ready, setReady] = useState(fxPreview.ready);
  useEffect(() => {
    const slotId = fxPreview.register(leds);
    setId(slotId);
    const off = fxPreview.onReady(() => setReady(true));
    return () => {
      off();
      fxPreview.unregister(slotId);
    };
  }, [leds]);
  return { id, ready };
}

export function usePreviewCtx(): PreviewContext {
  const { snap, catalog } = useStore();
  return useMemo(
    () => ({ palettes: snap?.palettes ?? [], builtins: catalog?.builtinPalettes ?? [], effects: catalog?.effects ?? [] }),
    [snap?.palettes, catalog],
  );
}

/**
 * The owner's favorite effects (stored on the server, so every device agrees), with a toggle.
 * Stars set on this device before favorites were synced are merged in once.
 */
export function useFavorites() {
  const { snap, setSnap, call, showError } = useStore();
  const favorites = snap?.settings.favoriteEffects ?? [];
  const save = useCallback(
    (next: number[]) => {
      if (!snap) return;
      setSnap({ ...snap, settings: { ...snap.settings, favoriteEffects: next } });
      call('PUT', '/api/settings', { favoriteEffects: next }).catch((e: Error) => showError(e.message));
    },
    [snap, setSnap, call, showError],
  );
  useEffect(() => {
    const legacy = localStorage.getItem('roofline-fx-favorites');
    if (!legacy || !snap) return;
    localStorage.removeItem('roofline-fx-favorites');
    try {
      const ids = (JSON.parse(legacy) as number[]).filter((n) => Number.isInteger(n));
      const merged = [...new Set([...favorites, ...ids])];
      if (merged.length !== favorites.length) save(merged);
    } catch {
      /* ignore */
    }
  }, [snap, favorites, save]);
  const toggle = useCallback((id: number) => save(favorites.includes(id) ? favorites.filter((x) => x !== id) : [...favorites, id]), [favorites, save]);
  return { favorites, isFavorite: (id: number) => favorites.includes(id), toggle };
}

/** Starred WLED built-in palettes (stored on the server), with a toggle. */
export function useFavoritePalettes() {
  const { snap, setSnap, call, showError } = useStore();
  const favorites = snap?.settings.favoritePalettes ?? [];
  const toggle = useCallback(
    (id: number) => {
      if (!snap) return;
      const next = favorites.includes(id) ? favorites.filter((x) => x !== id) : [...favorites, id];
      setSnap({ ...snap, settings: { ...snap.settings, favoritePalettes: next } });
      call('PUT', '/api/settings', { favoritePalettes: next }).catch((e: Error) => showError(e.message));
    },
    [snap, favorites, setSnap, call, showError],
  );
  return { favorites, toggle };
}

/** Favorites first (in the order they were starred), then the rest in WLED order. */
export function favoritesFirst<T extends { id: number }>(items: T[], favorites: number[]): T[] {
  const rank = new Map(favorites.map((id, i) => [id, i]));
  return [...items].sort((a, b) => (rank.get(a.id) ?? 1e6 + a.id) - (rank.get(b.id) ?? 1e6 + b.id));
}

export interface MapData {
  points: MapPoint[];
  photo: { url: string; width: number; height: number } | null;
  sections: Section[];
}

export function useMapData() {
  const snap = useSnap();
  const [data, setData] = useState<MapData | null>(null);
  const key = `${snap.map.hasMap}|${snap.map.photo?.url ?? ''}|${snap.sections.length}`;
  const reload = useCallback(() => {
    request<MapData>('GET', '/api/map').then(setData).catch(() => {});
  }, []);
  useEffect(reload, [key, reload]);
  return { data, reload, setData };
}

export function Nav() {
  const { snap, connected } = useStore();
  const online = connected && snap?.controller.online;
  const status = !connected
    ? 'Roofline server unreachable'
    : !snap?.controller.online
      ? 'WLED controller offline'
      : snap.controller.mock
        ? 'Mock controller online'
        : 'WLED controller online';
  const link = (to: string, label: string, also: string[] = []) => (
    <NavLink to={to} className={({ isActive }) => (isActive || also.some((p) => location.pathname.startsWith(p)) ? 'active' : '')} end={to === '/'}>
      {label}
    </NavLink>
  );
  return (
    <nav className="nav">
      <span className="brand">Roofline</span>
      <div className="nav-links">
        {link('/', 'Tonight')}
        {link('/looks', 'Looks', ['/playlists'])}
        {link('/schedule', 'Schedule')}
        {link('/map', 'Map', ['/scan'])}
        {link('/setup', 'Setup')}
      </div>
      <span className="nav-status">
        <span className="dot" style={{ background: online ? '#5BD68A' : '#FF6B6B' }} />
        {status}
      </span>
    </nav>
  );
}

export function SubTabs({ current }: { current: 'looks' | 'playlists' }) {
  const item = (id: typeof current, to: string, label: string) =>
    current === id ? (
      <span style={{ padding: '10px 0', fontWeight: 600 }}>{label}</span>
    ) : (
      <NavLink to={to}>{label}</NavLink>
    );
  return (
    <div className="subtabs">
      {item('looks', '/looks', 'Looks')}
      {item('playlists', '/playlists', 'Playlists')}
    </div>
  );
}

export function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: Array<[T, string]>; onChange: (v: T) => void; label?: string }) {
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {options.map(([v, l]) => (
        <button key={v} type="button" role="radio" aria-checked={value === v} className={value === v ? 'on' : ''} onClick={() => onChange(v)}>
          {l}
        </button>
      ))}
    </div>
  );
}

let fieldSeq = 0;
export function useId(prefix = 'f') {
  const ref = useRef<string>('');
  if (!ref.current) ref.current = `${prefix}-${++fieldSeq}`;
  return ref.current;
}

export function Field({ label, children, id }: { label: string; children: (id: string) => ReactNode; id?: string }) {
  const auto = useId();
  const fid = id ?? auto;
  return (
    <div className="field">
      <label htmlFor={fid} className="label">
        {label}
      </label>
      {children(fid)}
    </div>
  );
}

/** A 0..255 WLED value shown as 0..100. */
export function Slider255({ label, value, onChange }: { label: string; value: number; onChange: (v: number) => void }) {
  return (
    <Field label={label}>
      {(id) => (
        <input id={id} type="range" min={0} max={100} value={Math.round((value / 255) * 100)} onChange={(e) => onChange(Math.round((Number(e.target.value) / 100) * 255))} />
      )}
    </Field>
  );
}

export function Toast() {
  const { error, showError } = useStore();
  if (!error) return null;
  return (
    <div className="toast" role="alert" onClick={() => showError(null)}>
      {error}
    </div>
  );
}

/**
 * House preview fed by WLED's live stream. When the lights are off (or the controller is
 * unreachable) it simulates what will show, dimmed, and says so.
 */
export function LiveHouse({
  sparse,
  maxHeight,
  preview,
  previewSections,
  onFrame,
  label: labelOverride,
}: {
  sparse?: boolean;
  maxHeight?: number;
  /** Show these segments simulated instead of the live lights. */
  preview?: Record<string, SegmentLook | null | undefined> | null;
  /** sectionId -> own look, for the previewed look. */
  previewSections?: Record<string, SegmentLook> | null;
  /** Called with every frame drawn (RGB bytes for the whole strip). */
  onFrame?: (px: Uint8Array) => void;
  /** Overrides the corner label. */
  label?: string;
}) {
  const { snap, liveRef, liveAt, subscribeLive } = useStore();
  const ctx = usePreviewCtx();
  const { data } = useMapData();
  useEffect(() => subscribeLive(), [subscribeLive]);
  const s = snap!;
  const ledCount = totalLeds(s.rooflines, s.controller.ledCount);
  const { scheduled, scheduledSections } = useMemo(() => {
    const out: Record<string, SegmentLook | null> = {};
    const secs: Record<string, SegmentLook> = {};
    for (const r of s.rooflines) {
      const look = s.looks.find((l) => l.id === s.showing[r.id]?.lookId);
      out[r.id] = look ? resolveLookSegment(look, r.id, s.rooflines) : null;
      if (s.runtime.dark?.includes(r.id)) out[r.id] = null;
      for (const sec of s.sections) if (sec.rooflineId === r.id && look?.sections?.[sec.id]) secs[sec.id] = look.sections[sec.id];
    }
    return { scheduled: out, scheduledSections: secs };
  }, [s]);
  const buf = useRef<Uint8Array | undefined>(undefined);
  // WLED's real effects (WebAssembly) render the preview; the approximation is a fallback.
  const slot = useFxSlot(ledCount);
  const simulated = preview ?? scheduled;
  useEffect(() => fxPreview.setPalettes(s.palettes), [s.palettes, slot.ready]);
  useEffect(() => {
    const secs = preview ? (previewSections ?? {}) : scheduledSections;
    if (slot.id) fxPreview.setSegments(slot.id, previewSegments(simulated, s.rooflines, s.palettes, s.sections, secs));
  }, [slot.id, slot.ready, simulated, s.rooflines, s.palettes, s.sections, preview, previewSections, scheduledSections]);
  const stateRef = useRef({ preview, scheduled, ctx, s, ledCount, slot: slot.id, onFrame });
  stateRef.current = { preview, scheduled, ctx, s, ledCount, slot: slot.id, onFrame };
  const frameOf = useCallback(
    (t: number): Uint8Array => {
      const st = stateRef.current;
      if (!st.preview) {
        const fresh = performance.now() - liveAt.current < 2000;
        const live = liveRef.current;
        if (st.s.lightsOn && st.s.controller.online && fresh && live) {
          // On long strips WLED streams only every nth LED; spread it over the whole strip.
          const n = live.length / 3;
          if (n >= st.ledCount) return live;
          const step = Math.ceil(st.ledCount / n);
          const out = buf.current && buf.current.length === st.ledCount * 3 ? buf.current : new Uint8Array(st.ledCount * 3);
          for (let i = 0; i < st.ledCount; i++) {
            const j = Math.min(n - 1, Math.floor(i / step)) * 3;
            out[i * 3] = live[j];
            out[i * 3 + 1] = live[j + 1];
            out[i * 3 + 2] = live[j + 2];
          }
          return (buf.current = out);
        }
      }
      const wasm = st.slot ? fxPreview.read(st.slot, t * 1000) : null;
      if (wasm) return wasm;
      if (fxPreview.held && buf.current) return buf.current;
      return (buf.current = simulateFrame(st.preview ?? st.scheduled, st.s.rooflines, st.ledCount, t, st.ctx, buf.current));
    },
    [liveAt, liveRef],
  );
  const source: FrameSource = useCallback(
    (t) => {
      const px = frameOf(t);
      stateRef.current.onFrame?.(px);
      return px;
    },
    [frameOf],
  );
  const usingLive = !preview && s.lightsOn && s.controller.online;
  const label = labelOverride ? labelOverride : preview ? 'Preview, not on the lights' : usingLive ? (s.controller.mock ? 'Live from the mock controller' : 'Live') : 'Lights are off: preview of tonight';
  return (
    <House
      source={source}
      rooflines={s.rooflines}
      ledCount={ledCount}
      points={data?.points.length ? data.points : null}
      photo={data?.photo ?? null}
      silhouette={!data?.photo && !!data?.points.length}
      sparse={sparse}
      dim={!usingLive && !preview}
      maxHeight={maxHeight}
      overlay={<span className="overlay">{label}</span>}
    />
  );
}

export function Dialog({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <div className="dialog-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog panel" role="dialog" aria-modal="true" aria-label={title}>
        <div className="row between">
          <h2 style={{ fontSize: 18 }}>{title}</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
