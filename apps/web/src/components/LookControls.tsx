// The look editor's controls: effect picker, colors and palette, motion and pixel pattern, and a
// close-up strip. Used by the look editor and by the public effect gallery, so they take
// favorites and palettes as props and never touch the server.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  EFFECT_COLOR_KINDS,
  EFFECT_GROUPS,
  effectUsesPalette,
  slotLabel,
  effectColorKind,
  paletteCss,
  simulateSegment,
  stripEffects,
  visibleColorSlots,
  type EffectColorKind,
  type EffectMeta,
  type Palette,
  type RGB,
  type SegmentLook,
} from '@roofline/shared';
import { ColorInput } from './ColorInput.tsx';
import { BrowsePalettes } from './BrowsePalettes.tsx';
import { segmentStops, segmentSwatch, type PreviewContext } from '../lib/preview.ts';
import { CARD_LEDS, cardSegment, fxPreview } from '../lib/fxPreview.ts';
import { useFxSlot } from '../lib/useFxSlot.ts';
import { favoritesFirst } from '../lib/format.ts';

const ROWS = 6;
const MAX_COLS = 4;
export const CLOSE_UP = 40;
const KIND_CLASS: Record<EffectColorKind, string> = { palette: 'pal', 'palette-colors': 'palc', colors: 'col', own: 'own' };
const kindLabel = (k: EffectColorKind) => EFFECT_COLOR_KINDS.find((x) => x.kind === k)!.label;

/** Stand-in metadata until the controller's effect list has loaded. */
export function metaFor(ctx: PreviewContext, fx: number): EffectMeta {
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
export function withEffect(seg: SegmentLook, meta: EffectMeta | undefined, fx: number): SegmentLook {
  const d = meta?.defaults ?? {};
  return { ...seg, fx, sx: d.sx ?? 128, ix: d.ix ?? 128, c1: d.c1 ?? 128, c2: d.c2 ?? 128, c3: d.c3 ?? 16, o1: !!d.o1, o2: !!d.o2, o3: !!d.o3 };
}

export function sourceName(seg: SegmentLook, ctx: PreviewContext): string {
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
export function segmentLine(seg: SegmentLook, ctx: PreviewContext): string {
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

// ---------- close-up ----------

export function CloseUp({ frameRef, start, count }: { frameRef: React.RefObject<Uint8Array | null>; start: number; count: number }) {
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

export function EffectPanel({
  seg,
  ctx,
  onPick,
  favorites,
  onToggleFavorite: toggle,
  emptyText = 'The effect list loads once the controller has been reached.',
}: {
  seg: SegmentLook;
  ctx: PreviewContext;
  onPick: (fx: number) => void;
  /** Starred effect ids, in the order they were starred. */
  favorites: number[];
  onToggleFavorite: (id: number) => void;
  /** Shown while there are no effects at all. */
  emptyText?: string;
}) {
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
      {all.length === 0 && <p className="hint">{effects.length ? 'No effects match.' : emptyText}</p>}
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

export function ColorsPanel({
  seg,
  ctx,
  onChange,
  favoritePalettes: favorites,
  onTogglePalette,
  newPalette,
  palettesLabel,
  paletteKind = 'My palette',
  children,
}: {
  seg: SegmentLook;
  ctx: PreviewContext;
  onChange: (p: Partial<SegmentLook>) => void;
  /** Starred WLED built-in palette ids. */
  favoritePalettes: number[];
  onTogglePalette: (id: number) => void;
  /** A dialog that creates a palette; without it there is no "New palette" tile. */
  newPalette?: (props: { onClose: () => void; onSaved: (p: Palette) => void }) => ReactNode;
  /** Heading over the named palettes (ctx.palettes), if any. */
  palettesLabel?: string;
  /** What one of the named palettes is called under its name. */
  paletteKind?: string;
  /** Extra controls under the color slots (not shown for effects with their own colors). */
  children?: ReactNode;
}) {
  const meta = metaFor(ctx, seg.fx);
  const kind = effectColorKind(meta);
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [browse, setBrowse] = useState(false);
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
                  <small>{seg.source.kind === 'palette' ? paletteKind : seg.source.kind === 'builtin' ? 'WLED palette' : 'The colors below, as a palette'}</small>
                </span>
                <span className="chev">▾</span>
              </button>
              {open && (
                <div className="le-drop">
                  {palettesLabel && <span className="label">{palettesLabel}</span>}
                  <div className="pal-tiles">
                    {newPalette && (
                      <button className="pal-tile new" onClick={() => setCreating(true)}>
                        <span className="plus">+</span>New palette
                      </button>
                    )}
                    {ctx.palettes.map((p) => {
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
          {children}
        </>
      )}
      {creating && newPalette?.({ onClose: () => setCreating(false), onSaved: (p) => pick({ kind: 'palette', paletteId: p.id }) })}
      {browse && (
        <BrowsePalettes
          builtins={ctx.builtins}
          favorites={favorites}
          onToggle={onTogglePalette}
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

export function MotionPanel({ seg, ctx, onChange, onPause }: { seg: SegmentLook; ctx: PreviewContext; onChange: (p: Partial<SegmentLook>) => void; onPause: (on: boolean) => void }) {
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
