import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { paletteCss, resolveLookSegment, type Look, type Palette, type Roofline } from '@roofline/shared';
import { useSnap } from '../store.tsx';
import { SubTabs, useFavoritePalettes, useFxSlot, usePreviewCtx } from '../components/common.tsx';
import { PaletteEditor } from '../components/PaletteEditor.tsx';
import { BrowsePalettes } from '../components/BrowsePalettes.tsx';
import { lookSegments, lookSummary, segmentSwatch, simulateFrame, totalLeds } from '../lib/preview.ts';
import { fxPreview, previewSegments } from '../lib/fxPreview.ts';

const ANIMATE_KEY = 'roofline-animate-looks';

/** Whether look cards animate (this device only). */
function useAnimateLooks() {
  const [on, setOn] = useState(() => localStorage.getItem(ANIMATE_KEY) === '1');
  const set = (v: boolean) => {
    setOn(v);
    localStorage.setItem(ANIMATE_KEY, v ? '1' : '0');
  };
  return [on, set] as const;
}

/** Looks and palettes. A look opens in its own editor page (LookEditor). */
export function Looks() {
  const snap = useSnap();
  const navigate = useNavigate();
  const ctx = usePreviewCtx();
  const { favorites, toggle } = useFavoritePalettes();
  const [paletteEdit, setPaletteEdit] = useState<Palette | 'new' | null>(null);
  const [browse, setBrowse] = useState(false);
  const [animate, setAnimate] = useAnimateLooks();
  const ordered = [...snap.rooflines].sort((a, b) => a.order - b.order);
  const starred = favorites.map((id) => ctx.builtins.find((b) => b.id === id)).filter((b) => !!b?.stops);

  const usage = (p: Palette) =>
    snap.looks.filter((l) =>
      [...Object.entries(l.segments).filter(([rid]) => !l.sameAs[rid]).map(([, s]) => s), ...Object.values(l.sections ?? {})].some(
        (s) => s.source.kind === 'palette' && s.source.paletteId === p.id,
      ),
    ).length;

  return (
    <div className="page">
      <main style={{ gap: 28 }}>
        <div style={{ marginBottom: -10 }}>
          <SubTabs current="looks" />
        </div>
        <section className="stack" style={{ gap: 14 }}>
          <div className="row between">
            <h1>Looks</h1>
            <div className="row" style={{ gap: 16 }}>
              <label className="row label" style={{ gap: 6, cursor: 'pointer' }}>
                <input type="checkbox" checked={animate} onChange={(e) => setAnimate(e.target.checked)} />
                Animate
              </label>
              <button className="btn sm primary" onClick={() => navigate('/looks/new')}>
                New look
              </button>
            </div>
          </div>
          <div className="look-grid">
            {snap.looks.map((l) => (
              <button key={l.id} className="look-card" onClick={() => navigate(`/looks/${l.id}`)}>
                {animate ? (
                  <AnimatedBars look={l} ordered={ordered} />
                ) : (
                  ordered.map((r) => (
                    <span key={r.id} className="swatch bar" style={{ background: segmentSwatch(resolveLookSegment(l, r.id, snap.rooflines), ctx) }} />
                  ))
                )}
                <span className="strong">{l.name}</span>
                <span className="label">{lookSummary(l, snap.rooflines, ctx)}</span>
              </button>
            ))}
          </div>
          {snap.looks.length === 0 && <p className="hint">No looks yet. A look says exactly what each roofline does.</p>}
        </section>

        <section className="stack" style={{ gap: 14 }}>
          <div className="row between">
            <h2>My palettes</h2>
            <button className="btn sm" onClick={() => setPaletteEdit('new')}>
              New palette
            </button>
          </div>
          <div className="list">
            {snap.palettes.map((p) => {
              const n = usage(p);
              return (
                <button key={p.id} className="list-row" onClick={() => setPaletteEdit(p)}>
                  <span className="swatch" style={{ width: 120, background: paletteCss(p.stops) }} />
                  <span style={{ fontWeight: 500 }}>{p.name}</span>
                  <span className="label" style={{ marginLeft: 'auto' }}>
                    {!p.synced && <span style={{ color: 'var(--accent)', marginRight: 12 }}>Not on the controller yet</span>}
                    {n === 0 ? 'Not used yet' : `Used in ${n} look${n === 1 ? '' : 's'}`}
                  </span>
                </button>
              );
            })}
            {snap.palettes.length === 0 && <div className="list-row hint">No palettes yet.</div>}
          </div>
        </section>

        <section className="stack" style={{ gap: 14 }}>
          <div className="row between">
            <h2>Starred WLED palettes</h2>
            <button className="btn sm" onClick={() => setBrowse(true)}>
              Browse WLED palettes
            </button>
          </div>
          <p className="hint">WLED's built-in palettes stay out of the way unless you star them. Starred ones show up next to yours when you pick a palette for a look.</p>
          <div className="list">
            {starred.map((b) => (
              <div key={b!.id} className="list-row">
                <span className="swatch" style={{ width: 120, background: paletteCss(b!.stops!) }} />
                <span style={{ fontWeight: 500 }}>{b!.name}</span>
                <button className="btn link" style={{ marginLeft: 'auto', minHeight: 32 }} onClick={() => toggle(b!.id)}>
                  Unstar
                </button>
              </div>
            ))}
            {starred.length === 0 && <div className="list-row hint">{ctx.builtins.length ? 'None starred yet.' : 'The palette list loads once the controller has been reached.'}</div>}
          </div>
        </section>
      </main>
      {paletteEdit && <PaletteEditor palette={paletteEdit === 'new' ? null : paletteEdit} onClose={() => setPaletteEdit(null)} />}
      {browse && <BrowsePalettes builtins={ctx.builtins} onClose={() => setBrowse(false)} />}
    </div>
  );
}

/**
 * One bar per roofline, running WLED's real effects at the roofline's real length. A card only
 * takes room on the shared preview strip while it is on screen (WLED allows 32 segments in all);
 * a card that does not fit runs the approximation instead.
 */
function AnimatedBars({ look, ordered }: { look: Look; ordered: Roofline[] }) {
  const snap = useSnap();
  const ctx = usePreviewCtx();
  const wrap = useRef<HTMLSpanElement>(null);
  const canvases = useRef(new Map<string, HTMLCanvasElement>());
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setVisible(e.isIntersecting));
    io.observe(el);
    return () => io.disconnect();
  }, []);
  const ledCount = totalLeds(snap.rooflines, snap.controller.ledCount);
  const slot = useFxSlot(visible ? ledCount : 0);
  const segments = useMemo(() => lookSegments(look, snap.rooflines), [look, snap.rooflines]);
  useEffect(() => fxPreview.setPalettes(snap.palettes), [snap.palettes, slot.ready]);
  useEffect(() => {
    if (slot.id) fxPreview.setSegments(slot.id, previewSegments(segments, snap.rooflines, snap.palettes, snap.sections, look.sections ?? {}));
  }, [slot.id, slot.ready, segments, snap.rooflines, snap.palettes, snap.sections, look.sections]);

  const state = useRef({ segments, ordered, rooflines: snap.rooflines, ledCount, ctx, slot: slot.id });
  state.current = { segments, ordered, rooflines: snap.rooflines, ledCount, ctx, slot: slot.id };
  useEffect(() => {
    if (!visible) return;
    let raf = 0;
    let buf: Uint8Array | undefined;
    const draw = (now: number) => {
      raf = requestAnimationFrame(draw);
      const st = state.current;
      const px = (st.slot ? fxPreview.read(st.slot, now) : null) ?? (buf = simulateFrame(st.segments, st.rooflines, st.ledCount, now / 1000, st.ctx, buf));
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      for (const r of st.ordered) {
        const c = canvases.current.get(r.id);
        if (!c) continue;
        const w = Math.round(c.clientWidth * dpr);
        const h = Math.round(c.clientHeight * dpr);
        if (!w || !h) continue;
        if (c.width !== w || c.height !== h) {
          c.width = w;
          c.height = h;
        }
        const g = c.getContext('2d')!;
        g.fillStyle = '#000';
        g.fillRect(0, 0, w, h);
        const n = r.count;
        const step = w / n;
        for (let i = 0; i < n; i++) {
          const j = (r.start + i) * 3;
          g.fillStyle = `rgb(${px[j] ?? 0},${px[j + 1] ?? 0},${px[j + 2] ?? 0})`;
          // Leave a hairline between LEDs only when they are wide enough to see it.
          g.fillRect(i * step, 0, step > 3 * dpr ? step - dpr : step + 0.5, h);
        }
      }
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [visible]);

  return (
    <span ref={wrap} className="stack" style={{ gap: 10 }}>
      {ordered.map((r) =>
        segments[r.id]?.on ? (
          <canvas
            key={r.id}
            className="swatch bar"
            aria-hidden="true"
            ref={(c) => {
              if (c) canvases.current.set(r.id, c);
              else canvases.current.delete(r.id);
            }}
          />
        ) : (
          <span key={r.id} className="swatch bar" style={{ background: segmentSwatch(segments[r.id], ctx) }} />
        ),
      )}
    </span>
  );
}
