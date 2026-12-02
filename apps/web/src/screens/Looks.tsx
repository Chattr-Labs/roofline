import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { paletteCss, resolveLookSegment, simulateSegment, type Look, type Palette, type Roofline } from '@roofline/shared';
import { useSnap } from '../store.tsx';
import { SubTabs, useFavoritePalettes, useFxSlot, usePreviewCtx } from '../components/common.tsx';
import { PaletteEditor } from '../components/PaletteEditor.tsx';
import { BrowsePalettes } from '../components/BrowsePalettes.tsx';
import { lookSegments, lookSummary, segmentStops, segmentSwatch } from '../lib/preview.ts';
import { CARD_LEDS, cardSegment, fxPreview } from '../lib/fxPreview.ts';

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
      {browse && <BrowsePalettes builtins={ctx.builtins} favorites={favorites} onToggle={toggle} onClose={() => setBrowse(false)} />}
    </div>
  );
}

/**
 * One bar per roofline, running WLED's real effects on the same short strip as the effect cards
 * in the look editor, so a look reads here the way it did when its effect was picked. (At a
 * roofline's real length, hundreds of LEDs squeezed into a small bar, most effects look nothing
 * like their card.) A card only takes room on the shared preview strip while it is on screen
 * (WLED allows 32 segments in all); a card that does not fit runs the approximation instead.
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
  const segments = useMemo(() => lookSegments(look, snap.rooflines), [look, snap.rooflines]);
  const lit = ordered.filter((r) => segments[r.id]?.on);
  const slot = useFxSlot(visible ? lit.length * CARD_LEDS : 0);
  useEffect(() => fxPreview.setPalettes(snap.palettes), [snap.palettes, slot.ready]);
  useEffect(() => {
    if (!slot.id) return;
    fxPreview.setSegments(
      slot.id,
      lit.map((r, i) => ({ ...cardSegment(CARD_LEDS, segments[r.id]!, snap.palettes), start: i * CARD_LEDS, stop: (i + 1) * CARD_LEDS })),
    );
  });

  const state = useRef({ segments, lit, ctx, slot: slot.id });
  state.current = { segments, lit, ctx, slot: slot.id };
  useEffect(() => {
    if (!visible) return;
    let raf = 0;
    const buf = new Uint8Array(CARD_LEDS * 3);
    const draw = (now: number) => {
      raf = requestAnimationFrame(draw);
      const st = state.current;
      const wasm = st.slot ? fxPreview.read(st.slot, now) : null;
      st.lit.forEach((r, idx) => {
        const c = canvases.current.get(r.id);
        if (!c) return;
        let px: Uint8Array;
        if (wasm) px = wasm.subarray(idx * CARD_LEDS * 3, (idx + 1) * CARD_LEDS * 3);
        else {
          const seg = st.segments[r.id]!;
          simulateSegment({ fx: seg.fx, sx: seg.sx, ix: seg.ix, colors: seg.colors, stops: segmentStops(seg, st.ctx), bri: 1, on: true }, CARD_LEDS, now / 1000, buf, 0);
          px = buf;
        }
        const g = c.getContext('2d')!;
        const w = c.width / CARD_LEDS;
        g.fillStyle = '#000';
        g.fillRect(0, 0, c.width, c.height);
        for (let i = 0; i < CARD_LEDS; i++) {
          g.fillStyle = `rgb(${px[i * 3]},${px[i * 3 + 1]},${px[i * 3 + 2]})`;
          g.fillRect(Math.round(i * w), 0, Math.ceil(w) - 1, c.height);
        }
      });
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
            width={240}
            height={12}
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
