// Map review (design/MapReview.dc.html): scanned pixels on the house photo, unseen-pixel
// warning, nudging points and naming sections. Also the plain "Map" page when no scan is pending.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import type { MapPoint, Section } from '@roofline/shared';
import { request, useSnap, useStore } from '../store.tsx';
import { Segmented, useMapData } from '../components/common.tsx';
import { House, ROOFLINE_MAP_COLORS } from '../components/House.tsx';
import { totalLeds } from '../lib/preview.ts';
import { SCAN_BASE_KEY, SCAN_RESULT_KEY, type StoredScanResult } from '../lib/camera.ts';

type Mode = 'nudge' | 'section';

function readScanResult(): StoredScanResult | null {
  try {
    const raw = sessionStorage.getItem(SCAN_RESULT_KEY);
    return raw ? (JSON.parse(raw) as StoredScanResult) : null;
  } catch {
    return null;
  }
}

export function MapReview() {
  const snap = useSnap();
  const { showError } = useStore();
  const navigate = useNavigate();
  const loc = useLocation();
  const { data, reload } = useMapData();
  const review = new URLSearchParams(loc.search).get('review') === '1';
  const scan = useMemo(() => (review ? readScanResult() : null), [review]);

  const [points, setPoints] = useState<MapPoint[] | null>(null);
  const [sections, setSections] = useState<Section[] | null>(null);
  const [dirty, setDirty] = useState(false);
  const [mode, setMode] = useState<Mode>('nudge');
  const [selection, setSelection] = useState<{ first: number; last: number } | null>(null);
  const [sectionName, setSectionName] = useState('');
  const [saving, setSaving] = useState(false);

  // Adopt server data (or the unsaved scan) once; keep local edits after that.
  useEffect(() => {
    if (!data) return;
    if (points === null) {
      setPoints(scan ? scan.points : data.points);
      if (scan) setDirty(true);
    }
    if (sections === null) setSections(data.sections);
  }, [data, scan, points, sections]);

  const rooflines = useMemo(() => [...snap.rooflines].sort((a, b) => a.order - b.order), [snap.rooflines]);
  const ledCount = totalLeds(snap.rooflines, snap.controller.ledCount);
  const rooflineOf = useCallback((index: number) => snap.rooflines.find((r) => index >= r.start && index < r.start + r.count) ?? null, [snap.rooflines]);
  const pts = points ?? [];
  const hasPoints = pts.length > 0;
  const estimated = pts.filter((p) => p.estimated);
  const photo = data?.photo ?? null;

  // Which roofline holds most of the unseen lights, for the warning copy.
  const unseenWhere = useMemo(() => {
    const counts = new Map<string, number>();
    for (const p of estimated) {
      const r = rooflineOf(p.index);
      if (r) counts.set(r.name, (counts.get(r.name) ?? 0) + 1);
    }
    const names = [...counts.keys()];
    if (names.length === 0) return '';
    if (names.length === 1) return `on the ${names[0].toLowerCase()} roofline`;
    return `on the ${names.map((n) => n.toLowerCase()).join(' and ')} rooflines`;
  }, [estimated, rooflineOf]);

  // ---------- pointer interaction ----------

  const drag = useRef<{ kind: 'point'; index: number; x0: number; y0: number; dx: number; dy: number; moved: boolean } | { kind: 'range'; from: number } | null>(null);
  const aspect = photo ? photo.width / photo.height : 2;

  const nearest = (x: number, y: number, maxDist: number, only?: { start: number; count: number }): number | null => {
    let best: number | null = null;
    let bestD = maxDist;
    for (const p of pts) {
      if (only && (p.index < only.start || p.index >= only.start + only.count)) continue;
      // Distance in units of the canvas width, so "2 % of the width" is the same both ways.
      const d = Math.hypot(p.x - x, (p.y - y) / aspect);
      if (d < bestD) {
        bestD = d;
        best = p.index;
      }
    }
    return best;
  };

  const onPointer = (kind: 'down' | 'move' | 'up', x: number, y: number) => {
    if (!hasPoints) return;
    if (kind === 'down') {
      const i = nearest(x, y, 0.02);
      if (i === null) {
        drag.current = null;
        return;
      }
      if (mode === 'nudge') {
        const p = pts.find((q) => q.index === i)!;
        // Keep the grab offset so the light does not jump under the finger.
        drag.current = { kind: 'point', index: i, x0: x, y0: y, dx: p.x - x, dy: p.y - y, moved: false };
      }
      else {
        drag.current = { kind: 'range', from: i };
        setSelection({ first: i, last: i });
      }
      return;
    }
    const d = drag.current;
    if (!d) return;
    if (d.kind === 'point') {
      // A tap is not a drag: only move once the pointer has really moved.
      if (!d.moved && Math.hypot(x - d.x0, (y - d.y0) / aspect) > 0.004) d.moved = true;
      if (d.moved && (kind === 'move' || kind === 'up')) {
        const cx = Math.max(0, Math.min(1, x + d.dx));
        const cy = Math.max(0, Math.min(1, y + d.dy));
        setPoints((prev) => (prev ?? []).map((p) => (p.index === d.index ? { ...p, x: cx, y: cy, estimated: false } : p)));
        setDirty(true);
      }
    } else {
      // Keep a section inside one roofline: only look at that roofline's lights.
      const r = rooflineOf(d.from);
      const i = nearest(x, y, 0.05, r ?? undefined);
      if (i !== null) {
        const clamped = r ? Math.max(r.start, Math.min(r.start + r.count - 1, i)) : i;
        setSelection({ first: Math.min(d.from, clamped), last: Math.max(d.from, clamped) });
      }
    }
    if (kind === 'up') drag.current = null;
  };

  const highlight = useMemo(() => {
    if (!selection) return undefined;
    const s = new Set<number>();
    for (let i = selection.first; i <= selection.last; i++) s.add(i);
    return s;
  }, [selection]);

  const addSection = () => {
    if (!selection || !sectionName.trim()) return;
    const r = rooflineOf(selection.first);
    if (!r) return;
    setSections((prev) => [...(prev ?? []), { id: '', rooflineId: r.id, name: sectionName.trim(), first: selection.first, last: selection.last }]);
    setSelection(null);
    setSectionName('');
    setDirty(true);
  };

  const removeSection = (idx: number) => {
    setSections((prev) => (prev ?? []).filter((_, i) => i !== idx));
    setDirty(true);
  };

  const save = async () => {
    setSaving(true);
    try {
      await request('PUT', '/api/map', { points: pts, sections: sections ?? [] });
      sessionStorage.removeItem(SCAN_RESULT_KEY);
      setDirty(false);
      reload();
      navigate('/');
    } catch (e) {
      showError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const colorOf = (rooflineId: string) => {
    const i = rooflines.findIndex((r) => r.id === rooflineId);
    return ROOFLINE_MAP_COLORS[Math.max(0, i) % ROOFLINE_MAP_COLORS.length];
  };

  return (
    <div className="page">
      <main>
        <div className="row between" style={{ alignItems: 'flex-end' }}>
          <div className="stack" style={{ gap: 6 }}>
            {scan && <span className="step">Step 3 of 3</span>}
            <h1>{scan ? 'Check the map' : 'Map'}</h1>
          </div>
          {!scan && (
            <Link to="/scan" className="btn sm">
              {hasPoints ? 'Scan the house again' : 'Scan the house'}
            </Link>
          )}
        </div>
        {scan && (
          <p className="hint" style={{ fontSize: 14 }}>
            {scan.added !== undefined
              ? `Placed ${scan.added} more ${scan.added === 1 ? 'light' : 'lights'} from the second spot (${scan.common} seen from both lined the scans up). ${scan.seen} of ${pts.length} lights are now placed from a scan.`
              : `Found ${scan.seen} of ${pts.length} lights.`}
            {scan.outliers.length > 0 && ` ${scan.outliers.length} stray reading${scan.outliers.length === 1 ? ' was' : 's were'} ignored.`}
          </p>
        )}
        {hasPoints && (
          <Segmented<Mode>
            value={mode}
            options={[
              ['nudge', 'Nudge lights'],
              ['section', 'Name a section'],
            ]}
            onChange={(m) => {
              setMode(m);
              setSelection(null);
            }}
            label="Map tool"
          />
        )}
        <House
          source={() => null}
          rooflines={snap.rooflines}
          ledCount={ledCount}
          points={hasPoints ? pts : null}
          photo={photo}
          silhouette={!photo && hasPoints}
          mode="map"
          highlight={highlight}
          onPointer={hasPoints ? onPointer : undefined}
          ariaLabel="Map of every light on the house"
          maxHeight={560}
        />
        <div className="row" style={{ gap: '8px 24px', color: '#B6BEC9', fontSize: 14 }}>
          {rooflines.map((r) => (
            <span key={r.id} className="row" style={{ gap: 8 }}>
              <span className="dot" style={{ width: 10, height: 10, background: colorOf(r.id) }} />
              {r.name} roofline
            </span>
          ))}
          <span className="row" style={{ gap: 8 }}>
            <span className="dot" style={{ width: 10, height: 10, background: '#FF6B6B' }} />
            Not seen, filled in
          </span>
        </div>
        {selection && mode === 'section' && (
          <form
            className="panel"
            style={{ gap: 12 }}
            onSubmit={(e) => {
              e.preventDefault();
              addSection();
            }}
          >
            <span className="muted">
              Lights {selection.first} to {selection.last} on the {rooflineOf(selection.first)?.name.toLowerCase() ?? ''} roofline ({selection.last - selection.first + 1} lights)
            </span>
            <div className="row" style={{ alignItems: 'flex-end' }}>
              <div className="field" style={{ flex: '1 1 220px' }}>
                <label htmlFor="sec-name" className="label">
                  Section name
                </label>
                <input id="sec-name" className="input" autoFocus value={sectionName} placeholder="Front peak" onChange={(e) => setSectionName(e.target.value)} />
              </div>
              <button type="button" className="btn sm" onClick={() => setSelection(null)}>
                Cancel
              </button>
              <button type="submit" className="btn sm primary" disabled={!sectionName.trim()}>
                Add section
              </button>
            </div>
          </form>
        )}
        <p className="hint">
          {hasPoints
            ? 'Drag any light to nudge it. Switch to "Name a section" and drag across a stretch of lights to name it.'
            : 'No map yet, so each roofline is drawn as a straight row. Scan the house from your phone after dark to place every light where it really is.'}
        </p>
        {dirty && <p className="hint" style={{ color: '#F5B544' }}>Unsaved changes</p>}
      </main>
      <aside>
        {estimated.length > 0 && (
          <section className="panel" style={{ gap: 12, borderColor: '#4A2A2A', background: '#1F1717' }}>
            <h2 style={{ fontSize: 18 }}>
              {estimated.length} {estimated.length === 1 ? 'light was' : 'lights were'} not seen
            </h2>
            <p style={{ margin: 0, color: '#D7C3C3', fontSize: 14, lineHeight: 1.5 }}>
              {estimated.length === 1 ? 'A light' : 'Some lights'} {unseenWhere} {estimated.length === 1 ? 'was' : 'were'} hidden from the camera. Their positions are estimated from the lights on either side.
              Scan again from a spot where you can see them to place them properly; your photo and the other lights stay as they are.
            </p>
            <button
              className="btn sm danger"
              onClick={() => {
                sessionStorage.setItem(SCAN_BASE_KEY, JSON.stringify(pts));
                navigate('/scan?add=1');
              }}
            >
              Rescan from another spot
            </button>
          </section>
        )}
        <section className="panel" style={{ gap: 4 }}>
          <div className="row between" style={{ marginBottom: 8 }}>
            <h2 style={{ fontSize: 18 }}>Sections</h2>
            <button
              className="btn sm"
              disabled={!hasPoints}
              onClick={() => {
                setMode('section');
                setSelection(null);
              }}
            >
              Add section
            </button>
          </div>
          {(sections ?? []).length === 0 && <p className="hint">No sections yet. Name stretches like a gable or the porch so looks can color them on their own later.</p>}
          {(sections ?? []).map((s, i) => {
            const r = snap.rooflines.find((x) => x.id === s.rooflineId);
            return (
              <div key={`${s.id}-${i}`} className="row" style={{ gap: 10, minHeight: 44, borderBottom: '1px solid #262D37' }}>
                <span className="dot" style={{ width: 10, height: 10, background: colorOf(s.rooflineId) }} />
                <button
                  className="btn link"
                  style={{ color: '#E8EAED', fontWeight: 500 }}
                  onClick={() => {
                    setMode('section');
                    setSelection({ first: s.first, last: s.last });
                    setSectionName('');
                  }}
                  title="Show on the map"
                >
                  {s.name}
                </button>
                <span className="muted" style={{ marginLeft: 'auto', fontSize: 13 }}>
                  {r?.name ?? ''}
                </span>
                <button className="icon-btn" aria-label={`Delete section ${s.name}`} onClick={() => removeSection(i)}>
                  ✕
                </button>
              </div>
            );
          })}
          <p className="hint" style={{ marginTop: 10 }}>
            Looks can color a section on its own, such as a different color on each peak.
          </p>
        </section>
        <div className="row" style={{ gap: 10 }}>
          <Link to="/scan" className="btn grow">
            {hasPoints ? 'Scan again' : 'Scan the house'}
          </Link>
          <button className="btn primary grow" disabled={!dirty || saving || !hasPoints} onClick={() => void save()}>
            {saving ? 'Saving…' : 'Save map'}
          </button>
        </div>
      </aside>
    </div>
  );
}
