import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import {
  EFFECT_COLOR_KINDS,
  EFFECT_GROUPS,
  effectUsesPalette,
  slotLabel,
  defaultSegmentLook,
  effectColorKind,
  paletteCss,
  resolveLookSegment,
  simulateSegment,
  stripEffects,
  visibleColorSlots,
  type EffectColorKind,
  type EffectMeta,
  type Look,
  type RGB,
  type Roofline,
  type Section,
  type SegmentLook,
} from '@roofline/shared';
import { useSnap, useStore } from '../store.tsx';
import { LiveHouse, Segmented, favoritesFirst, useFavoritePalettes, useFavorites, useFxSlot, usePreviewCtx } from '../components/common.tsx';
import { ColorInput, PaletteEditor } from '../components/PaletteEditor.tsx';
import { BrowsePalettes } from '../components/BrowsePalettes.tsx';
import { lookSegments, segmentStops, segmentSwatch, type PreviewContext } from '../lib/preview.ts';
import { cardSegment, fxPreview } from '../lib/fxPreview.ts';

type Target = { kind: 'roofline'; id: string } | { kind: 'section'; id: string };

const DOTS = ['#6cb6ff', '#c79bff', '#5bd68a', '#ff9f6b'];
const SECTION_DOT = '#f5b544';
const ROWS = 6;
const MAX_COLS = 4;
const CARD_LEDS = 48;
const CLOSE_UP = 40;
const KIND_CLASS: Record<EffectColorKind, string> = { palette: 'pal', 'palette-colors': 'palc', colors: 'col', own: 'own' };
const kindLabel = (k: EffectColorKind) => EFFECT_COLOR_KINDS.find((x) => x.kind === k)!.label;

/** Stand-in metadata until the controller's effect list has loaded. */
function metaFor(ctx: PreviewContext, fx: number): EffectMeta {
  return (
    ctx.effects[fx] ?? {
      id: fx,
      name: fx === 0 ? 'Solid' : `Effect ${fx}`,
      sliders: fx === 0 ? [null, null, null, null, null, null, null, null] : ['Speed', 'Intensity', null, null, null, null, null, null],
      colors: fx === 0 ? ['Foreground', null, null] : ['Foreground', 'Background', null],
      usesPalette: fx !== 0,
      flags: '',
      defaults: {},
      hidden: false,
    }
  );
}

/** Start from the effect's own defaults, then store every value explicitly. */
function withEffect(seg: SegmentLook, meta: EffectMeta | undefined, fx: number): SegmentLook {
  const d = meta?.defaults ?? {};
  return { ...seg, fx, sx: d.sx ?? 128, ix: d.ix ?? 128, c1: d.c1 ?? 128, c2: d.c2 ?? 128, c3: d.c3 ?? 16, o1: !!d.o1, o2: !!d.o2, o3: !!d.o3 };
}

function sourceName(seg: SegmentLook, ctx: PreviewContext): string {
  if (seg.source.kind === 'palette') {
    const id = seg.source.paletteId;
    return ctx.palettes.find((p) => p.id === id)?.name ?? 'a missing palette';
  }
  if (seg.source.kind === 'builtin') {
    const pal = seg.source.pal;
    return ctx.builtins.find((b) => b.id === pal)?.name ?? `WLED palette ${pal}`;
  }
  return 'your colors';
}

/** What a segment shows, in a few words: "Chase · Candy cane". */
function segmentLine(seg: SegmentLook, ctx: PreviewContext): string {
  if (!seg.on) return 'Off';
  const meta = metaFor(ctx, seg.fx);
  const kind = effectColorKind(meta);
  const colors = kind === 'own' ? 'own colors' : effectUsesPalette(meta) ? sourceName(seg, ctx) : 'your colors';
  return `${meta.name} · ${colors}`;
}

function patternHint(seg: SegmentLook): string {
  const n = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`;
  const shift = seg.of > 0 ? ` Shifted along by ${n(seg.of, 'light', 'lights')}.` : '';
  if (seg.spc === 0 && seg.grp === 1) return `Every light shows the effect.${shift}`;
  if (seg.spc === 0) return `The effect moves in blocks of ${seg.grp} lights.${shift}`;
  return `${n(seg.grp, 'light', 'lights')} lit, then ${seg.spc} dark, repeating.${shift}`;
}

export function LookEditor() {
  const snap = useSnap();
  const { id } = useParams();
  const isNew = id === 'new';
  const look = isNew ? null : (snap.looks.find((l) => l.id === id) ?? null);
  const rooflines = useMemo(() => [...snap.rooflines].sort((a, b) => a.order - b.order), [snap.rooflines]);
  if (!isNew && !look) {
    return (
      <div className="page">
        <main>
          <Link to="/looks">← Looks</Link>
          <p className="hint">That look no longer exists.</p>
        </main>
      </div>
    );
  }
  if (rooflines.length === 0) {
    return (
      <div className="page">
        <main>
          <Link to="/looks">← Looks</Link>
          <p className="hint">
            Set up your rooflines first, on the <Link to="/setup">Setup</Link> page.
          </p>
        </main>
      </div>
    );
  }
  return <Editor key={id} look={look} rooflines={rooflines} />;
}

function Editor({ look, rooflines }: { look: Look | null; rooflines: Roofline[] }) {
  const snap = useSnap();
  const { call, act, showError } = useStore();
  const navigate = useNavigate();
  const ctx = usePreviewCtx();
  const first = rooflines[0];
  const initial = useMemo<Look>(() => {
    if (look) {
      // Fill in every roofline so the editor has something to show.
      const segments: Record<string, SegmentLook> = {};
      for (const r of rooflines) segments[r.id] = look.segments[r.id] ?? resolveLookSegment(look, r.id, rooflines);
      return { ...look, segments, sections: { ...(look.sections ?? {}) } };
    }
    const segments: Record<string, SegmentLook> = {};
    const sameAs: Record<string, string> = {};
    for (const r of rooflines) {
      segments[r.id] = defaultSegmentLook();
      if (r.id !== first.id) sameAs[r.id] = first.id;
    }
    return { id: '', name: '', segments, sameAs, sections: {} };
  }, [look, rooflines, first]);
  const [draft, setDraft] = useState<Look>(initial);
  const [target, setTarget] = useState<Target>({ kind: 'roofline', id: first.id });
  const [paused, setPaused] = useState(false);
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial);

  const multi = rooflines.length > 1;
  const linked = multi && rooflines.slice(1).every((r) => draft.sameAs[r.id] === first.id);
  const sectionsOf = (rid: string) => snap.sections.filter((s) => s.rooflineId === rid);
  const ownSections = snap.sections.filter((s) => draft.sections?.[s.id]);
  // A target that no longer exists (section removed, rooflines linked) falls back to the first roofline.
  const t: Target =
    target.kind === 'section'
      ? draft.sections?.[target.id]
        ? target
        : { kind: 'roofline', id: first.id }
      : linked || !rooflines.some((r) => r.id === target.id)
        ? { kind: 'roofline', id: first.id }
        : target;
  const targetRoof = t.kind === 'roofline' ? rooflines.find((r) => r.id === t.id)! : null;
  const targetSection = t.kind === 'section' ? snap.sections.find((s) => s.id === t.id)! : null;
  const copiesOther = targetRoof && !linked && draft.sameAs[targetRoof.id];
  const seg = t.kind === 'section' ? draft.sections![t.id] : draft.segments[t.id];

  const update = (patch: Partial<SegmentLook>) =>
    setDraft((d) =>
      t.kind === 'section'
        ? { ...d, sections: { ...(d.sections ?? {}), [t.id]: { ...d.sections![t.id], ...patch } } }
        : { ...d, segments: { ...d.segments, [t.id]: { ...d.segments[t.id], ...patch } } },
    );
  const setLinked = (on: boolean) =>
    setDraft((d) => {
      const sameAs: Record<string, string> = {};
      const segments = { ...d.segments };
      for (const r of rooflines.slice(1)) {
        if (on) sameAs[r.id] = first.id;
        else segments[r.id] = { ...segments[first.id] };
      }
      return { ...d, sameAs, segments };
    });
  const ownLook = (sec: Section) => {
    setDraft((d) => ({ ...d, sections: { ...(d.sections ?? {}), [sec.id]: { ...resolveLookSegment(d, sec.rooflineId, rooflines) } } }));
    setTarget({ kind: 'section', id: sec.id });
  };
  const followAgain = (sec: Section) => {
    setDraft((d) => {
      const sections = { ...(d.sections ?? {}) };
      delete sections[sec.id];
      return { ...d, sections };
    });
    setTarget({ kind: 'roofline', id: sec.rooflineId });
  };
  const unlinkOne = (rid: string) =>
    setDraft((d) => {
      const sameAs = { ...d.sameAs };
      const segments = { ...d.segments, [rid]: { ...resolveLookSegment(d, rid, rooflines) } };
      delete sameAs[rid];
      return { ...d, sameAs, segments };
    });

  const save = async () => {
    if (!draft.name.trim()) return showError('Give the look a name');
    const body: Partial<Look> = { ...draft, id: draft.id || undefined };
    // Rooflines that copy another need no config of their own.
    const segments: Record<string, SegmentLook> = {};
    for (const [rid, s] of Object.entries(draft.segments)) if (!draft.sameAs[rid]) segments[rid] = s;
    body.segments = segments;
    body.sections = draft.sections ?? {};
    try {
      await call<{ look: Look }>('POST', '/api/looks', body);
      navigate('/looks');
    } catch (e) {
      showError((e as Error).message);
    }
  };
  const remove = async () => {
    if (!look || !confirm(`Delete "${look.name}"?`)) return;
    if (await act('DELETE', `/api/looks/${look.id}`)) navigate('/looks');
  };

  // Close-up of the first lights of whatever is being edited, drawn from the preview's frames.
  const frameRef = useRef<Uint8Array | null>(null);
  const onFrame = useCallback((px: Uint8Array) => {
    frameRef.current = px;
  }, []);
  const closeStart = targetSection ? targetSection.first : (targetRoof ?? first).start;
  const closeCount = Math.max(1, Math.min(CLOSE_UP, targetSection ? targetSection.last - targetSection.first + 1 : (targetRoof ?? first).count));
  const whereName = targetSection ? targetSection.name.toLowerCase() : linked ? `the ${first.name.toLowerCase()} roofline` : `the ${(targetRoof ?? first).name.toLowerCase()} roofline`;

  const previewSegs = useMemo(() => lookSegments(draft, rooflines), [draft, rooflines]);
  const tabName = (r: Roofline) => `${r.name} roofline`;
  const dotOf = (rid: string) => DOTS[Math.max(0, rooflines.findIndex((r) => r.id === rid)) % DOTS.length];
  const editingLabel = targetSection
    ? `${targetSection.name} (lights ${targetSection.first + 1}–${targetSection.last + 1})`
    : linked
      ? `${rooflines.length === 2 ? 'both' : 'all'} rooflines`
      : `the ${targetRoof!.name.toLowerCase()} roofline (${targetRoof!.count} lights)`;
  const followers = (linked ? snap.sections : targetRoof ? sectionsOf(targetRoof.id) : []).filter((s) => !draft.sections?.[s.id]);

  return (
    <div className="le-page">
      <div className="le-head">
        <div className="le-title">
          <Link to="/looks" className="back">
            ← Looks
          </Link>
          <h1>{look ? 'Edit look' : 'New look'}</h1>
        </div>
        <div className="field le-name">
          <label htmlFor="look-name" className="label">
            Name
          </label>
          <input id="look-name" className="input" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder="Candy cane over warm white" />
        </div>
        <div className="le-actions">
          <span className="hint">{dirty ? 'Unsaved changes' : ''}</span>
          <button className="btn" onClick={() => act('POST', '/api/try', { look: draft, label: draft.name || 'New look' })}>
            Try on the real lights
          </button>
          <button className="btn primary" onClick={save}>
            Save look
          </button>
        </div>
      </div>

      <div className="le-grid">
        <section className="le-stage" aria-label="Preview">
          <div className="le-house">
            <LiveHouse preview={previewSegs} previewSections={draft.sections} onFrame={onFrame} label="Preview, not on the lights" />
            {paused && <span className="le-paused">Paused while you set the speed</span>}
          </div>
          <CloseUp frameRef={frameRef} start={closeStart} count={closeCount} />
          <p className="hint le-closeup-label">
            Close-up: first {closeCount} lights of {whereName}. Previews run WLED's own effect code in your browser and never touch the lights; Try on the real lights puts the
            current look back after 20 seconds.
          </p>
          <div className="le-summary">
            {(linked ? [first] : rooflines).map((r) => {
              const on = t.kind === 'roofline' && (linked || t.id === r.id);
              return (
                <div key={r.id} className={on ? 'on' : ''}>
                  <span className="dot" style={{ background: linked ? `linear-gradient(${DOTS[0]} 50%, ${DOTS[1]} 50%)` : dotOf(r.id) }} />
                  <span>
                    {linked ? (rooflines.length === 2 ? 'Both' : 'All') : r.name}: <b>{segmentLine(resolveLookSegment(draft, r.id, rooflines), ctx)}</b>
                  </span>
                </div>
              );
            })}
            {ownSections.map((s) => (
              <div key={s.id} className={t.kind === 'section' && t.id === s.id ? 'on' : ''}>
                <span className="dot" style={{ background: SECTION_DOT }} />
                <span>
                  {s.name}: <b>{segmentLine(draft.sections![s.id], ctx)}</b>
                </span>
              </div>
            ))}
          </div>
        </section>

        <section className="le-ed">
          <div className="panel le-panel">
            <div className="row between">
              <h2>Rooflines</h2>
              {multi && (
                <Segmented
                  label="Upper and lower"
                  value={linked ? 'same' : 'different'}
                  onChange={(v) => setLinked(v === 'same')}
                  options={[
                    ['same', rooflines.length === 2 ? 'Same on both' : 'Same on all'],
                    ['different', 'Different for each'],
                  ]}
                />
              )}
            </div>
            <div className="le-tabs" role="tablist">
              {linked || !multi ? (
                <span className="le-tab on" style={{ color: DOTS[0] }}>
                  <span className="sw" style={{ background: segmentSwatch(draft.segments[first.id], ctx) }} />
                  <span>{multi ? (rooflines.length === 2 ? 'Both rooflines' : 'All rooflines') : tabName(first)}</span>
                </span>
              ) : null}
              {rooflines.map((r) => {
                if (linked || !multi) return null;
                const resolved = resolveLookSegment(draft, r.id, rooflines);
                const items = [
                  <button
                    key={r.id}
                    role="tab"
                    aria-selected={t.kind === 'roofline' && t.id === r.id}
                    className={`le-tab ${t.kind === 'roofline' && t.id === r.id ? 'on' : ''}`}
                    style={t.kind === 'roofline' && t.id === r.id ? { color: dotOf(r.id) } : undefined}
                    onClick={() => setTarget({ kind: 'roofline', id: r.id })}
                  >
                    <span className="sw" style={{ background: segmentSwatch(resolved, ctx) }} />
                    <span>{tabName(r)}</span>
                  </button>,
                ];
                return items;
              })}
              {ownSections.map((s) => (
                <button
                  key={s.id}
                  role="tab"
                  aria-selected={t.kind === 'section' && t.id === s.id}
                  className={`le-tab ${t.kind === 'section' && t.id === s.id ? 'on' : ''}`}
                  style={t.kind === 'section' && t.id === s.id ? { color: SECTION_DOT } : undefined}
                  onClick={() => setTarget({ kind: 'section', id: s.id })}
                >
                  <span className="sw" style={{ background: segmentSwatch(draft.sections![s.id], ctx) }} />
                  <span>↳ {s.name}</span>
                </button>
              ))}
              {!copiesOther && (
                <label className="check le-lit">
                  <input type="checkbox" checked={seg.on} onChange={(e) => update({ on: e.target.checked })} />
                  Lit
                </label>
              )}
            </div>
            {targetSection ? (
              <p className="hint">
                {targetSection.name} has its own look.{' '}
                <button className="btn link inline" onClick={() => followAgain(targetSection)}>
                  Follow the {rooflines.find((r) => r.id === targetSection.rooflineId)?.name.toLowerCase()} roofline again
                </button>
              </p>
            ) : (
              <p className="hint">
                Everything below sets {editingLabel}.
                {followers.map((s) => (
                  <span key={s.id}>
                    {' '}
                    <button className="btn link inline" onClick={() => ownLook(s)}>
                      Give {s.name} its own look
                    </button>
                  </span>
                ))}
              </p>
            )}
          </div>

          {copiesOther ? (
            <div className="panel le-panel">
              <p className="hint">
                The {targetRoof!.name.toLowerCase()} roofline copies the {rooflines.find((r) => r.id === draft.sameAs[targetRoof!.id])?.name.toLowerCase()} roofline.
              </p>
              <button className="btn sm" style={{ alignSelf: 'flex-start' }} onClick={() => unlinkOne(targetRoof!.id)}>
                Give it its own settings
              </button>
            </div>
          ) : seg.on ? (
            <>
              <EffectPanel seg={seg} ctx={ctx} onPick={(fx) => update(withEffect(seg, ctx.effects[fx], fx))} />
              <ColorsPanel seg={seg} ctx={ctx} onChange={update} />
              <MotionPanel seg={seg} ctx={ctx} onChange={update} onPause={setPaused} />
            </>
          ) : (
            <div className="panel le-panel">
              <p className="hint">This part of the house stays dark in this look.</p>
            </div>
          )}
          {look && (
            <button className="btn link" style={{ color: 'var(--danger)', alignSelf: 'flex-end' }} onClick={remove}>
              Delete look
            </button>
          )}
        </section>
      </div>
    </div>
  );
}

// ---------- close-up ----------

function CloseUp({ frameRef, start, count }: { frameRef: React.RefObject<Uint8Array | null>; start: number; count: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const pos = useRef({ start, count });
  pos.current = { start, count };
  useEffect(() => {
    let raf = 0;
    const draw = () => {
      raf = requestAnimationFrame(draw);
      const c = ref.current;
      const px = frameRef.current;
      if (!c || !px) return;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = Math.round(c.clientWidth * dpr);
      const h = Math.round(c.clientHeight * dpr);
      if (!w || !h) return;
      if (c.width !== w || c.height !== h) {
        c.width = w;
        c.height = h;
      }
      const g = c.getContext('2d')!;
      g.clearRect(0, 0, w, h);
      const { start: s0, count: n } = pos.current;
      const step = w / CLOSE_UP;
      const r = Math.min(step * 0.3, h * 0.2);
      for (let i = 0; i < n; i++) {
        const j = (s0 + i) * 3;
        const R = px[j] ?? 0;
        const G = px[j + 1] ?? 0;
        const B = px[j + 2] ?? 0;
        const x = step * (i + 0.5);
        const y = h / 2;
        if (R + G + B < 12) {
          g.strokeStyle = '#39424f';
          g.lineWidth = dpr;
          g.beginPath();
          g.arc(x, y, r, 0, Math.PI * 2);
          g.stroke();
          continue;
        }
        g.fillStyle = `rgba(${R},${G},${B},0.25)`;
        g.beginPath();
        g.arc(x, y, r * 2, 0, Math.PI * 2);
        g.fill();
        g.fillStyle = `rgb(${R},${G},${B})`;
        g.beginPath();
        g.arc(x, y, r, 0, Math.PI * 2);
        g.fill();
      }
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [frameRef]);
  return <canvas ref={ref} className="le-closeup" aria-hidden="true" />;
}

// ---------- effect ----------

/** Animated strips for the visible cards (WLED's real effects once loaded, the approximation until then). */
function useStrips(canvases: React.RefObject<Map<number, HTMLCanvasElement>>, shown: number[], segFor: (fx: number) => SegmentLook, ctx: PreviewContext) {
  const slot = useFxSlot(ROWS * MAX_COLS * CARD_LEDS);
  const ref = useRef({ segFor, ctx, shown, slot: slot.id });
  ref.current = { segFor, ctx, shown, slot: slot.id };
  useEffect(() => fxPreview.setPalettes(ctx.palettes), [ctx.palettes, slot.ready]);
  useEffect(() => {
    if (!slot.id) return;
    fxPreview.setSegments(
      slot.id,
      shown.map((fx, i) => ({ ...cardSegment(CARD_LEDS, segFor(fx), ctx.palettes), start: i * CARD_LEDS, stop: (i + 1) * CARD_LEDS })),
    );
  });
  useEffect(() => {
    let raf = 0;
    const buf = new Uint8Array(CARD_LEDS * 3);
    const draw = (now: number) => {
      raf = requestAnimationFrame(draw);
      if (fxPreview.held) return;
      const r = ref.current;
      const wasm = r.slot ? fxPreview.read(r.slot, now) : null;
      r.shown.forEach((fx, idx) => {
        const c = canvases.current!.get(fx);
        if (!c) return;
        let px: Uint8Array;
        if (wasm) px = wasm.subarray(idx * CARD_LEDS * 3, (idx + 1) * CARD_LEDS * 3);
        else {
          const seg = r.segFor(fx);
          simulateSegment({ fx, sx: seg.sx, ix: seg.ix, colors: seg.colors, stops: segmentStops(seg, r.ctx), bri: 1, on: true }, CARD_LEDS, now / 1000, buf, 0);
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
  }, [canvases]);
}

const FILTERS = ['Favorites', 'Calm', 'Moving', 'Sparkly', 'All'] as const;
type Filter = (typeof FILTERS)[number];

function EffectPanel({ seg, ctx, onPick }: { seg: SegmentLook; ctx: PreviewContext; onPick: (fx: number) => void }) {
  const { favorites, toggle } = useFavorites();
  const [filter, setFilter] = useState<Filter>('All');
  const [kind, setKind] = useState<EffectColorKind | 'all'>('all');
  const [q, setQ] = useState('');
  const [cols, setCols] = useState(MAX_COLS);
  const gridRef = useRef<HTMLDivElement>(null);
  const canvases = useRef(new Map<number, HTMLCanvasElement>());
  const effects = useMemo(() => stripEffects(ctx.effects), [ctx.effects]);
  const query = q.trim().toLowerCase();
  const all = useMemo(() => {
    const list = effects
      .filter((e) => {
        if (query) return e.name.toLowerCase().includes(query);
        if (filter === 'Favorites') return favorites.includes(e.id);
        if (filter === 'All') return true;
        return EFFECT_GROUPS[filter].includes(e.id);
      })
      .filter((e) => kind === 'all' || effectColorKind(e) === kind)
      .sort((a, b) => a.name.localeCompare(b.name));
    // Favorites lead, A to Z after.
    const fav = favoritesFirst(
      list.filter((e) => favorites.includes(e.id)),
      favorites,
    );
    return [...fav, ...list.filter((e) => !favorites.includes(e.id))];
  }, [effects, query, filter, kind, favorites]);
  const pageSize = ROWS * cols;
  const pages = Math.max(1, Math.ceil(all.length / pageSize));
  // Open on the page that holds the chosen effect.
  const [page, setPage] = useState(() => Math.max(0, Math.floor(all.findIndex((e) => e.id === seg.fx) / pageSize)));
  const current = Math.min(page, pages - 1);
  const visible = all.slice(current * pageSize, current * pageSize + pageSize);

  // A page is six rows, however many columns fit (up to four).
  useLayoutEffect(() => {
    const g = gridRef.current;
    if (!g) return;
    const measure = () => {
      const n = Math.max(1, Math.min(MAX_COLS, getComputedStyle(g).gridTemplateColumns.split(' ').filter(Boolean).length));
      setCols((old) => {
        if (old !== n) setPage((p) => Math.floor((p * ROWS * old) / (ROWS * n)));
        return n;
      });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(g);
    return () => ro.disconnect();
  }, []);

  const cardSeg = (fx: number): SegmentLook => (fx === seg.fx ? seg : withEffect(seg, ctx.effects[fx], fx));
  useStrips(
    canvases,
    visible.map((e) => e.id),
    cardSeg,
    ctx,
  );

  // Keep the pager under the pointer when paging (the last page can be shorter).
  const pagerRef = useRef<HTMLDivElement>(null);
  const goTo = (p: number) => {
    const before = pagerRef.current?.getBoundingClientRect().top ?? 0;
    setPage(p);
    requestAnimationFrame(() => {
      const after = pagerRef.current?.getBoundingClientRect().top ?? before;
      window.scrollBy(0, after - before);
    });
  };
  const reset = <T,>(set: (v: T) => void) => (v: T) => {
    set(v);
    setPage(0);
  };

  return (
    <div className="panel le-panel">
      <div className="row between">
        <h2>Effect</h2>
        <div className="row">
          <select className="select sm" aria-label="Filter by where colors come from" value={kind} onChange={(e) => reset(setKind)(e.target.value as EffectColorKind | 'all')}>
            <option value="all">Any colors</option>
            {EFFECT_COLOR_KINDS.map((k) => (
              <option key={k.kind} value={k.kind}>
                {k.label}
              </option>
            ))}
          </select>
          <input type="search" className="input sm" style={{ width: 170 }} placeholder="Search" aria-label="Search effects" value={q} onChange={(e) => reset(setQ)(e.target.value)} />
        </div>
      </div>
      <div className="row">
        {FILTERS.map((f) => (
          <button key={f} className={`chip solid le-chip ${filter === f && !query ? 'on' : ''}`} onClick={() => reset(setFilter)(f)}>
            {f === 'All' ? 'All effects' : f}
          </button>
        ))}
      </div>
      <div className="le-fxgrid" ref={gridRef}>
        {visible.map((e) => {
          const k = effectColorKind(e);
          const fav = favorites.includes(e.id);
          return (
            <div key={e.id} className={`le-card ${e.id === seg.fx ? 'on' : ''}`}>
              <button className="le-pick" onClick={() => onPick(e.id)} aria-pressed={e.id === seg.fx} title={`${e.name}: ${kindLabel(k).toLowerCase()}`}>
                <canvas
                  width={240}
                  height={12}
                  ref={(c) => {
                    if (c) canvases.current.set(e.id, c);
                    else canvases.current.delete(e.id);
                  }}
                />
                <span className="le-card-row">
                  <span className={`ki ${KIND_CLASS[k]}`} aria-label={kindLabel(k)} />
                  <span className="n">{e.name}</span>
                </span>
              </button>
              <button className={`star ${fav ? 'on' : ''}`} onClick={() => toggle(e.id)} aria-label={fav ? `Remove ${e.name} from favorites` : `Add ${e.name} to favorites`} aria-pressed={fav}>
                {fav ? '★' : '☆'}
              </button>
            </div>
          );
        })}
      </div>
      {all.length === 0 && <p className="hint">{effects.length ? 'No effects match.' : 'The effect list loads once the controller has been reached.'}</p>}
      <div className="le-pager" ref={pagerRef}>
        <button className="btn sm" disabled={current === 0} onClick={() => goTo(current - 1)}>
          Previous
        </button>
        <span>
          {all.length ? `${current * pageSize + 1}–${current * pageSize + visible.length} of ${all.length}` : 'No effects'}
          {pages > 1 ? ` · page ${current + 1} of ${pages}` : ''}
        </span>
        <button className="btn sm" disabled={current >= pages - 1} onClick={() => goTo(current + 1)}>
          Next
        </button>
      </div>
      <div className="le-legend">
        {EFFECT_COLOR_KINDS.map((k) => (
          <span key={k.kind} title={k.hint}>
            <span className={`ki ${KIND_CLASS[k.kind]}`} />
            {k.label}
          </span>
        ))}
      </div>
    </div>
  );
}

// ---------- colors ----------

function ColorsPanel({ seg, ctx, onChange }: { seg: SegmentLook; ctx: PreviewContext; onChange: (p: Partial<SegmentLook>) => void }) {
  const snap = useSnap();
  const meta = metaFor(ctx, seg.fx);
  const kind = effectColorKind(meta);
  const [open, setOpen] = useState(false);
  const [newPalette, setNewPalette] = useState(false);
  const [browse, setBrowse] = useState(false);
  const { favorites } = useFavoritePalettes();
  const usesPalette = effectUsesPalette(meta);
  const usingPalette = usesPalette && seg.source.kind !== 'colors';
  const slots = visibleColorSlots(meta, usingPalette);
  const palName = sourceName(seg, ctx);
  const ownColorsCss = segmentSwatch({ ...seg, source: { kind: 'colors' } }, { ...ctx, effects: [] });
  const currentCss = usingPalette ? paletteCss(segmentStops(seg, ctx)) : ownColorsCss;
  const starred = ctx.builtins.filter((b) => b.stops && (favorites.includes(b.id) || (seg.source.kind === 'builtin' && seg.source.pal === b.id)));
  const pick = (source: SegmentLook['source']) => {
    onChange({ source });
    setOpen(false);
  };
  const isOn = (s: SegmentLook['source']) => JSON.stringify(s) === JSON.stringify(seg.source);
  const describe = (i: number, label: string) => {
    if (usingPalette && i === 1 && label === 'Background') return `Lights between ${palName}'s colors. Black leaves them off.`;
    if (usingPalette) return `${meta.name} draws this along with ${palName}.`;
    if (usesPalette) return 'Part of the palette made from your colors.';
    return `Used by ${meta.name}.`;
  };

  return (
    <div className="panel le-panel">
      <div className="row between">
        <h2>Colors</h2>
        <span className="le-kind">
          <span className={`ki ${KIND_CLASS[kind]}`} />
          {meta.name}: {kindLabel(kind).toLowerCase()}
        </span>
      </div>
      {kind === 'own' ? (
        <p className="le-note">{meta.name} makes its own colors. There is no palette or color to pick.</p>
      ) : (
        <>
          {usesPalette ? (
            <>
              <span className="label" id="le-pal-label">
                Palette
              </span>
              <button className="le-palpick" aria-expanded={open} aria-labelledby="le-pal-label" onClick={() => setOpen((o) => !o)}>
                <span className="sw" style={{ background: currentCss }} />
                <span className="t">
                  <b>{seg.source.kind === 'colors' ? 'Just my colors' : palName}</b>
                  <small>{seg.source.kind === 'palette' ? 'My palette' : seg.source.kind === 'builtin' ? 'WLED palette' : 'The colors below, as a palette'}</small>
                </span>
                <span className="chev">▾</span>
              </button>
              {open && (
                <div className="le-drop">
                  <div className="pal-tiles">
                    <button className="pal-tile new" onClick={() => setNewPalette(true)}>
                      <span className="plus">+</span>New palette
                    </button>
                    {snap.palettes.map((p) => {
                      const s = { kind: 'palette' as const, paletteId: p.id };
                      return (
                        <button key={p.id} className={`pal-tile ${isOn(s) ? 'on' : ''}`} onClick={() => pick(s)}>
                          <span className="sw" style={{ background: paletteCss(p.stops) }} />
                          {p.name}
                        </button>
                      );
                    })}
                  </div>
                  <span className="label">Starred WLED palettes</span>
                  <div className="pal-tiles">
                    {starred.map((b) => {
                      const s = { kind: 'builtin' as const, pal: b.id };
                      return (
                        <button key={b.id} className={`pal-tile ${isOn(s) ? 'on' : ''}`} onClick={() => pick(s)}>
                          <span className="sw" style={{ background: paletteCss(b.stops!) }} />
                          {b.name}
                        </button>
                      );
                    })}
                    {starred.length === 0 && <span className="hint">None starred yet.</span>}
                  </div>
                  <span className="label">Your own colors</span>
                  <div className="pal-tiles">
                    <button className={`pal-tile ${seg.source.kind === 'colors' ? 'on' : ''}`} onClick={() => pick({ kind: 'colors' })}>
                      <span className="sw" style={{ background: ownColorsCss }} />
                      Just my colors
                    </button>
                  </div>
                  <button className="btn sm" style={{ alignSelf: 'flex-start' }} onClick={() => setBrowse(true)}>
                    Browse WLED palettes ★
                  </button>
                </div>
              )}
            </>
          ) : (
            <p className="le-note">{meta.name} doesn't use a palette. It shows the colors below.</p>
          )}
          {usingPalette && (slots.length === 0 ? (
            <p className="hint">No colors to pick: {palName} supplies all of them.</p>
          ) : (
            !slots.includes(0) && <p className="hint">No foreground color needed: {palName} supplies the lit colors.</p>
          ))}
          {slots.length > 0 && (
            <div className="le-slots">
              {slots.map((i) => {
                const label = slotLabel(meta, i);
                return (
                  <label key={i} className="le-slot">
                    <ColorInput label={label} value={seg.colors[i]} onChange={(c) => onChange({ colors: seg.colors.map((x, j) => (j === i ? c : x)) as [RGB, RGB, RGB] })} />
                    <span className="t">
                      <b>{label}</b>
                      <small>{describe(i, label)}</small>
                    </span>
                  </label>
                );
              })}
            </div>
          )}
        </>
      )}
      {newPalette && <PaletteEditor palette={null} onClose={() => setNewPalette(false)} onSaved={(p) => pick({ kind: 'palette', paletteId: p.id })} />}
      {browse && (
        <BrowsePalettes
          builtins={ctx.builtins}
          onClose={() => setBrowse(false)}
          onUse={(id) => {
            pick({ kind: 'builtin', pal: id });
            setBrowse(false);
          }}
        />
      )}
    </div>
  );
}

// ---------- motion and lights ----------

const SLIDERS = ['sx', 'ix', 'c1', 'c2', 'c3'] as const;
const OPTIONS = ['o1', 'o2', 'o3'] as const;

function Range({ label, value, max, onChange, onHold }: { label: string; value: number; max: number; onChange: (v: number) => void; onHold?: (on: boolean) => void }) {
  const id = `le-r-${label.replace(/\W+/g, '-').toLowerCase()}`;
  const start = () => {
    if (!onHold) return;
    onHold(true);
    const stop = () => {
      onHold(false);
      window.removeEventListener('pointerup', stop);
      window.removeEventListener('pointercancel', stop);
    };
    window.addEventListener('pointerup', stop);
    window.addEventListener('pointercancel', stop);
  };
  return (
    <div className="le-range">
      <label htmlFor={id}>{label}</label>
      <input id={id} type="range" min={0} max={max} value={value} onPointerDown={start} onChange={(e) => onChange(Number(e.target.value))} />
      <output htmlFor={id}>{Math.round((value / max) * 100)}%</output>
    </div>
  );
}

function Stepper({ label, value, min, max, onChange }: { label: string; value: number; min: number; max: number; onChange: (n: number) => void }) {
  const id = `le-n-${label.replace(/\W+/g, '-').toLowerCase()}`;
  const set = (n: number) => onChange(Math.max(min, Math.min(max, Math.round(n))));
  return (
    <div className="le-stepper">
      <label htmlFor={id} className="label">
        {label}
      </label>
      <div>
        <button onClick={() => set(value - 1)} aria-label={`Less ${label.toLowerCase()}`} disabled={value <= min}>
          −
        </button>
        <input
          id={id}
          type="number"
          inputMode="numeric"
          min={min}
          max={max}
          step={1}
          value={value}
          onChange={(e) => {
            const n = Math.round(Number(e.target.value));
            if (e.target.value !== '' && Number.isFinite(n)) set(n);
          }}
        />
        <button onClick={() => set(value + 1)} aria-label={`More ${label.toLowerCase()}`} disabled={value >= max}>
          +
        </button>
      </div>
    </div>
  );
}

function MotionPanel({ seg, ctx, onChange, onPause }: { seg: SegmentLook; ctx: PreviewContext; onChange: (p: Partial<SegmentLook>) => void; onPause: (on: boolean) => void }) {
  const meta = metaFor(ctx, seg.fx);
  const hold = useCallback(
    (on: boolean) => {
      fxPreview.hold(on);
      onPause(on);
    },
    [onPause],
  );
  useEffect(() => () => fxPreview.hold(false), []);
  return (
    <div className="panel le-panel">
      <h2>Motion and lights</h2>
      <div className="le-ranges">
        {SLIDERS.map((k, i) => {
          const label = meta.sliders[i];
          if (!label) return null;
          const max = k === 'c3' ? 31 : 255;
          return <Range key={k} label={label} value={seg[k]} max={max} onChange={(v) => onChange({ [k]: v })} onHold={k === 'sx' ? hold : undefined} />;
        })}
        <Range label="Brightness" value={seg.bri} max={255} onChange={(v) => onChange({ bri: Math.max(1, v) })} />
      </div>
      {OPTIONS.some((_, i) => meta.sliders[5 + i]) && (
        <div className="row" style={{ gap: 4, columnGap: 18 }}>
          {OPTIONS.map((k, i) =>
            meta.sliders[5 + i] ? (
              <label key={k} className="check">
                <input type="checkbox" checked={!!seg[k]} onChange={(e) => onChange({ [k]: e.target.checked })} />
                {meta.sliders[5 + i]}
              </label>
            ) : null,
          )}
        </div>
      )}
      <div className="grid3">
        <Stepper label="Lights per pixel" min={1} max={255} value={seg.grp} onChange={(grp) => onChange({ grp })} />
        <Stepper label="Dark gap" min={0} max={255} value={seg.spc} onChange={(spc) => onChange({ spc })} />
        <Stepper label="Shift" min={0} max={9999} value={seg.of} onChange={(of) => onChange({ of })} />
      </div>
      <p className="hint">{patternHint(seg)}</p>
    </div>
  );
}
