import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { defaultSegmentLook, simulateSegment, type EffectMeta, type SegmentLook } from '@roofline/shared';
import { useSnap, useStore } from '../store.tsx';
import { Field, LiveHouse, Segmented, Slider255, SubTabs, usePreviewCtx } from '../components/common.tsx';
import { segmentStops, type PreviewContext } from '../lib/preview.ts';

const CATEGORIES: Record<string, number[]> = {
  Calm: [0, 2, 12, 65, 63, 67, 110],
  Moving: [3, 13, 15, 28, 37, 52, 54, 76, 41, 10],
  Sparkly: [17, 20, 21, 49, 51, 74, 80, 81, 87, 106],
};
const DEFAULT_FAVORITES = [0, 28, 2, 3, 17, 65, 76, 20];
export const DRAFT_KEY = 'roofline-draft-segment';

function useFavorites() {
  const [fav, setFav] = useState<number[]>(() => {
    try {
      return JSON.parse(localStorage.getItem('roofline-fx-favorites') ?? '') as number[];
    } catch {
      return DEFAULT_FAVORITES;
    }
  });
  const toggle = (id: number) => {
    const next = fav.includes(id) ? fav.filter((x) => x !== id) : [...fav, id];
    setFav(next);
    localStorage.setItem('roofline-fx-favorites', JSON.stringify(next));
  };
  return { fav, toggle };
}

/** Animated mini strips for every visible card, drawn in one animation loop. */
function useStrips(canvases: React.RefObject<Map<number, HTMLCanvasElement>>, segFor: (fx: number) => SegmentLook, ctx: PreviewContext) {
  const ref = useRef({ segFor, ctx });
  ref.current = { segFor, ctx };
  useEffect(() => {
    let raf = 0;
    const N = 48;
    const buf = new Uint8Array(N * 3);
    const draw = (now: number) => {
      raf = requestAnimationFrame(draw);
      const t = now / 1000;
      for (const [fx, c] of canvases.current!) {
        const seg = ref.current.segFor(fx);
        simulateSegment({ fx, sx: seg.sx, ix: seg.ix, colors: seg.colors, stops: segmentStops(seg, ref.current.ctx), bri: 1, on: true }, N, t, buf, 0);
        const g = c.getContext('2d')!;
        const w = c.width / N;
        for (let i = 0; i < N; i++) {
          g.fillStyle = `rgb(${buf[i * 3]},${buf[i * 3 + 1]},${buf[i * 3 + 2]})`;
          g.fillRect(Math.floor(i * w), 0, Math.ceil(w), c.height);
        }
      }
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [canvases]);
}

export function Effects() {
  const snap = useSnap();
  const { act } = useStore();
  const ctx = usePreviewCtx();
  const navigate = useNavigate();
  const { fav, toggle } = useFavorites();
  const [filter, setFilter] = useState('Favorites');
  const [q, setQ] = useState('');
  const ordered = [...snap.rooflines].sort((a, b) => a.order - b.order);
  const [target, setTarget] = useState('all');
  const [seg, setSeg] = useState<SegmentLook>(() =>
    defaultSegmentLook({ fx: 28, sx: 90, ix: 128, source: snap.palettes[0] ? { kind: 'palette', paletteId: snap.palettes[0].id } : { kind: 'colors' }, colors: [[255, 59, 48], [255, 255, 255], [0, 0, 0]] }),
  );
  const canvases = useRef(new Map<number, HTMLCanvasElement>());
  useStrips(canvases, (fx) => ({ ...seg, fx, sx: fx === seg.fx ? seg.sx : 110, ix: fx === seg.fx ? seg.ix : 128 }), ctx);

  const effects: EffectMeta[] = useMemo(() => ctx.effects.filter((e) => !e.hidden && !(e.flags.includes('2') && !e.flags.includes('1'))), [ctx.effects]);
  const shown = effects.filter((e) => {
    if (q.trim()) return e.name.toLowerCase().includes(q.trim().toLowerCase());
    if (filter === 'Favorites') return fav.includes(e.id);
    if (filter === 'All effects') return true;
    return CATEGORIES[filter]?.includes(e.id);
  });
  const meta = ctx.effects[seg.fx];
  const pick = (e: EffectMeta) => {
    const d = e.defaults;
    setSeg({ ...seg, fx: e.id, sx: d.sx ?? 128, ix: d.ix ?? 128, c1: d.c1 ?? 128, c2: d.c2 ?? 128, c3: d.c3 ?? 16, o1: !!d.o1, o2: !!d.o2, o3: !!d.o3 });
  };
  const paletteName = seg.source.kind === 'palette' ? snap.palettes.find((p) => p.id === (seg.source as { paletteId: string }).paletteId)?.name : seg.source.kind === 'colors' ? 'your colors' : 'a WLED palette';
  const ids = target === 'all' ? ordered.map((r) => r.id) : [target];
  const previewSegs = Object.fromEntries(ordered.map((r) => [r.id, ids.includes(r.id) ? seg : null]));

  return (
    <div className="page">
      <main style={{ gap: 18 }}>
        <SubTabs current="effects" />
        <div className="row between" style={{ gap: 12 }}>
          <h1>Effects</h1>
          <div className="field">
            <label htmlFor="fx-q" className="label">
              Search effects
            </label>
            <input id="fx-q" type="search" className="input on-panel" style={{ width: 240, maxWidth: '100%' }} value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
        </div>
        <div className="row">
          {['Favorites', 'Calm', 'Moving', 'Sparkly', 'All effects'].map((f) => (
            <button key={f} className={`chip solid ${filter === f && !q ? 'on' : ''}`} onClick={() => setFilter(f)}>
              {f}
            </button>
          ))}
        </div>
        <p className="hint" style={{ color: 'var(--faint)' }}>
          Every preview plays in the palette you have picked, here {paletteName}. Previews are close but not exact until WLED's own effect code runs in the browser.
        </p>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))', gap: 14 }}>
          {shown.map((e) => (
            <div key={e.id} className={`look-card ${e.id === seg.fx ? 'on' : ''}`} style={{ position: 'relative', padding: 0 }}>
              <button onClick={() => pick(e)} style={{ all: 'unset', cursor: 'pointer', padding: 14, display: 'flex', flexDirection: 'column', gap: 12 }} aria-pressed={e.id === seg.fx}>
                <canvas
                  className="fx-strip"
                  width={240}
                  height={18}
                  ref={(c) => {
                    if (c) canvases.current.set(e.id, c);
                    else canvases.current.delete(e.id);
                  }}
                />
                <span className="strong">{e.name}</span>
              </button>
              <button
                onClick={() => toggle(e.id)}
                aria-label={fav.includes(e.id) ? `Remove ${e.name} from favorites` : `Add ${e.name} to favorites`}
                style={{ position: 'absolute', right: 6, bottom: 4, width: 40, height: 40, border: 0, background: 'transparent', color: fav.includes(e.id) ? 'var(--accent)' : 'var(--faint)', fontSize: 18 }}
              >
                {fav.includes(e.id) ? '★' : '☆'}
              </button>
            </div>
          ))}
        </div>
        {shown.length === 0 && <p className="hint">{effects.length ? 'No effects match.' : 'Effect list loads once the controller has been reached.'}</p>}
      </main>
      <aside>
        <div className="panel">
          <div className="row between" style={{ alignItems: 'baseline' }}>
            <h2 style={{ fontSize: 20 }}>{meta?.name ?? 'Effect'}</h2>
            <span className="label">On your house</span>
          </div>
          <LiveHouse sparse preview={previewSegs} />
          {ordered.length > 1 && <Segmented value={target} onChange={setTarget} options={[['all', ordered.length === 2 ? 'Both' : 'All'], ...ordered.map((r) => [r.id, r.name] as [string, string])]} />}
          {meta?.usesPalette !== false && (
            <Field label="Palette">
              {(fid) => (
                <select
                  id={fid}
                  className="select"
                  value={seg.source.kind === 'palette' ? seg.source.paletteId : 'colors'}
                  onChange={(e) => setSeg({ ...seg, source: e.target.value === 'colors' ? { kind: 'colors' } : { kind: 'palette', paletteId: e.target.value } })}
                >
                  {snap.palettes.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                  <option value="colors">Just colors</option>
                </select>
              )}
            </Field>
          )}
          {(['sx', 'ix', 'c1', 'c2', 'c3'] as const).map((k, i) => {
            const label = meta?.sliders[i] ?? (i < 2 ? ['Speed', 'Intensity'][i] : null);
            if (!label) return null;
            const max = k === 'c3' ? 31 : 255;
            return <Slider255 key={k} label={label} value={(seg[k] / max) * 255} onChange={(n) => setSeg({ ...seg, [k]: Math.round((n / 255) * max) })} />;
          })}
          <div className="row" style={{ gap: 10 }}>
            <button className="btn grow" onClick={() => act('POST', '/api/try', { segment: seg, rooflineIds: ids, label: meta?.name ?? 'Effect' })}>
              Try on the real lights
            </button>
            <button
              className="btn grow primary"
              onClick={() => {
                sessionStorage.setItem(DRAFT_KEY, JSON.stringify(seg));
                navigate('/looks/new');
              }}
            >
              Use in look
            </button>
          </div>
          <p className="hint">The preview never touches the lights. Only Try on the real lights does, and it puts the current look back after 20 seconds.</p>
        </div>
      </aside>
    </div>
  );
}
