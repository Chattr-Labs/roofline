// Public effect gallery: the look editor's controls on a sample house, running WLED's own effect
// code (compiled to WebAssembly) in the browser. No server, no lights. Favorites and starred
// palettes are kept per browser; the URL holds the whole setup so it can be shared.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  sampleHousePositions,
  type EffectMeta,
  type MapPoint,
  type Roofline,
  type SegmentLook,
} from '@roofline/shared';
import { House, type FrameSource } from '../components/House.tsx';
import { CLOSE_UP, CloseUp, ColorsPanel, EffectPanel, MotionPanel, segmentLine, withEffect } from '../components/LookControls.tsx';
import { cardSegment, fxPreview, previewSegments } from '../lib/fxPreview.ts';
import { useFxSlot } from '../lib/useFxSlot.ts';
import { simulateFrame, type PreviewContext } from '../lib/preview.ts';
import { BUILTINS, HOLIDAY_PALETTES, PRESETS } from './data.ts';
import { lookHash, parseLookHash } from './url.ts';

const WLED_VERSION = '16.0.1';
const REPO_URL = 'https://github.com/rschuetzler/roofline';

// A sample house with two rooflines, like the one Roofline was built for.
const LOWER = 442;
const UPPER = 387;
const HOUSE_LEDS = LOWER + UPPER;
const ROOFLINES: Roofline[] = [
  { id: 'upper', name: 'Upper', start: LOWER, count: UPPER, order: 0 },
  { id: 'lower', name: 'Lower', start: 0, count: LOWER, order: 1 },
];
const HOUSE_POINTS: MapPoint[] = sampleHousePositions([LOWER, UPPER], 2, 1).map((p, i) => ({ index: i, x: p.x / 2, y: p.y, estimated: false }));

// ---------- per-browser stars ----------

const FAV_KEY = 'roofline-gallery-favorites';
const PAL_KEY = 'roofline-gallery-palettes';
const STARTER_PALETTES = ['Party', 'Ocean', 'Lava', 'Forest', 'Sunset', 'Rainbow'];

function loadIds(key: string, fallback: number[]): number[] {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return fallback;
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((n) => Number.isInteger(n)) : fallback;
  } catch {
    return fallback;
  }
}

function useStars(key: string, fallback: number[]) {
  const [ids, setIds] = useState(() => loadIds(key, fallback));
  const toggle = useCallback(
    (id: number) =>
      setIds((old) => {
        const next = old.includes(id) ? old.filter((x) => x !== id) : [...old, id];
        localStorage.setItem(key, JSON.stringify(next));
        return next;
      }),
    [key],
  );
  return [ids, toggle] as const;
}

// ---------- page ----------

export function Gallery() {
  const initial = useMemo(() => parseLookHash(location.hash), []);
  const [seg, setSeg] = useState<SegmentLook>(initial.seg);
  const [effects, setEffects] = useState<EffectMeta[]>([]);
  const [failed, setFailed] = useState(false);
  const [paused, setPaused] = useState(false);
  const [copied, setCopied] = useState(false);
  const [favorites, toggleFavorite] = useStars(FAV_KEY, []);
  const [favoritePalettes, togglePalette] = useStars(
    PAL_KEY,
    STARTER_PALETTES.map((n) => BUILTINS.findIndex((b) => b.name === n)).filter((id) => id > 5),
  );
  const ctx: PreviewContext = useMemo(() => ({ palettes: HOLIDAY_PALETTES, builtins: BUILTINS, effects }), [effects]);
  const update = useCallback((patch: Partial<SegmentLook>) => setSeg((s) => ({ ...s, ...patch })), []);

  // WLED's effect list comes from the WebAssembly build itself.
  const needsDefaults = useRef(!initial.hasSliders);
  useEffect(() => {
    void fxPreview.load().then((engine) => {
      if (!engine) return setFailed(true);
      const list = engine.effects();
      setEffects(list);
      if (needsDefaults.current) {
        needsDefaults.current = false;
        setSeg((s) => withEffect(s, list[s.fx], s.fx));
      }
    });
  }, []);

  useEffect(() => history.replaceState(null, '', lookHash(seg)), [seg]);

  // The house: both rooflines show the look being edited.
  const slot = useFxSlot(HOUSE_LEDS);
  const houseSegs = useMemo(() => ({ upper: seg, lower: seg }), [seg]);
  useEffect(() => fxPreview.setPalettes(HOLIDAY_PALETTES), [slot.ready]);
  useEffect(() => {
    if (slot.id) fxPreview.setSegments(slot.id, previewSegments(houseSegs, ROOFLINES, HOLIDAY_PALETTES));
  }, [slot.id, slot.ready, houseSegs]);
  const frameRef = useRef<Uint8Array | null>(null);
  const buf = useRef<Uint8Array | undefined>(undefined);
  const live = useRef({ slot: slot.id, houseSegs, ctx });
  live.current = { slot: slot.id, houseSegs, ctx };
  const source: FrameSource = useCallback((t) => {
    const st = live.current;
    let px = st.slot ? fxPreview.read(st.slot, t * 1000) : null;
    // Until WLED has loaded (or if it can't), an approximation.
    if (!px) px = fxPreview.held && buf.current ? buf.current : (buf.current = simulateFrame(st.houseSegs, ROOFLINES, HOUSE_LEDS, t, st.ctx, buf.current));
    frameRef.current = px;
    return px;
  }, []);

  // What to send to a WLED segment to get the same look.
  const apiJson = useMemo(() => {
    const s = cardSegment(UPPER, seg, HOLIDAY_PALETTES);
    const { fx, sx, ix, c1, c2, c3, o1, o2, o3, pal, col, bri, grp, spc, of } = s;
    return JSON.stringify({ seg: { fx, sx, ix, c1, c2, c3, o1, o2, o3, pal, col, bri, grp, spc, of } });
  }, [seg]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(apiJson);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard unavailable */
    }
  };
  const holidayName = seg.source.kind === 'palette' ? HOLIDAY_PALETTES.find((p) => seg.source.kind === 'palette' && p.id === seg.source.paletteId)?.name : null;

  return (
    <>
      <nav className="nav">
        <span className="brand">Roofline</span>
        <span className="muted">Effect gallery</span>
        <span className="nav-status">Runs WLED {WLED_VERSION}'s own effect code in your browser</span>
        <a href={REPO_URL} style={{ fontSize: 13, fontWeight: 500 }}>
          Roofline on GitHub
        </a>
      </nav>
      <div className="le-page">
        <div className="le-head">
          <div className="le-title gallery-title">
            <h1>Every WLED effect, in your colors</h1>
            <p className="hint">
              These previews run the real effect code from WLED {WLED_VERSION}, compiled to WebAssembly, so they move the way your lights will. Pick an effect, see how it
              uses your palette and colors, and space the lights out the way your roofline is. Nothing here talks to any lights.
            </p>
          </div>
          <div className="le-actions">
            <button className="btn" onClick={copy}>
              {copied ? 'Copied' : 'Copy WLED JSON'}
            </button>
          </div>
        </div>
        {failed && (
          <div className="banner" style={{ marginBottom: 16 }}>
            <div className="grow">Could not start WLED's effect engine in this browser, so the previews are approximate.</div>
          </div>
        )}

        <div className="le-grid">
          <section className="le-stage" aria-label="Preview">
            <div className="le-house">
              <House
                source={source}
                rooflines={ROOFLINES}
                ledCount={HOUSE_LEDS}
                points={HOUSE_POINTS}
                silhouette
                sparse
                ariaLabel={`${segmentLine(seg, ctx)} on a sample house`}
                overlay={<span className="overlay">{effects.length ? 'On a sample house' : 'Loading WLED…'}</span>}
              />
              {paused && <span className="le-paused">Paused while you set the speed</span>}
            </div>
            <CloseUp frameRef={frameRef} start={ROOFLINES[0].start} count={CLOSE_UP} />
            <p className="hint le-closeup-label">Close-up: the first {CLOSE_UP} lights of the upper roofline, so you can see each pixel, the dark gaps and the colors one by one.</p>
            <div className="le-summary">
              <div className="on">
                <span className="dot" style={{ background: 'linear-gradient(#6cb6ff 50%, #c79bff 50%)' }} />
                <span>
                  Both rooflines: <b>{segmentLine(seg, ctx)}</b>
                </span>
              </div>
            </div>
          </section>

          <section className="le-ed">
            <EffectPanel
              seg={seg}
              ctx={ctx}
              onPick={(fx) => update(withEffect(seg, effects[fx], fx))}
              favorites={favorites}
              onToggleFavorite={toggleFavorite}
              emptyText="Loading WLED's effects…"
            />
            <ColorsPanel
              seg={seg}
              ctx={ctx}
              onChange={update}
              favoritePalettes={favoritePalettes}
              onTogglePalette={togglePalette}
              palettesLabel="Holiday palettes"
              paletteKind="Holiday palette"
            >
              <span className="label">Color ideas</span>
              <div className="row" style={{ gap: 6 }}>
                {PRESETS.map((p) => (
                  <button key={p.name} className="chip le-chip" onClick={() => update({ colors: p.colors })}>
                    {p.name}
                  </button>
                ))}
              </div>
            </ColorsPanel>
            <MotionPanel seg={seg} ctx={ctx} onChange={update} onPause={setPaused} />
            <div className="panel le-panel">
              <h2>Send it to WLED</h2>
              <p className="hint">These settings for one segment, for WLED's JSON API (POST to /json/state).</p>
              <code className="gallery-json">{apiJson}</code>
              {holidayName && <p className="hint">{holidayName} is a custom palette: upload it to WLED first, or pick one of WLED's own.</p>}
              <button className="btn sm" style={{ alignSelf: 'flex-start' }} onClick={copy}>
                {copied ? 'Copied' : 'Copy JSON'}
              </button>
            </div>
            <p className="hint">
              Star the effects and palettes you like; they stay at the top on this device, and the address bar always holds what you set up, ready to share. Sound reactive
              effects use WLED's simulated sound here. 2D matrix effects are left out. <a href={REPO_URL}>Roofline</a> is a self-hosted companion app for WLED and is not an
              official WLED project; WLED is licensed under the EUPL.
            </p>
          </section>
        </div>
      </div>
    </>
  );
}
