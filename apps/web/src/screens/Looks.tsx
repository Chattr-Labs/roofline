import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import {
  bandedStops,
  cssColor,
  defaultSegmentLook,
  fromHex,
  paletteCss,
  resolveLookSegment,
  toHex,
  type EffectMeta,
  type Look,
  type Palette,
  type PaletteStop,
  type RGB,
  type Roofline,
  type SegmentLook,
} from '@roofline/shared';
import { useSnap, useStore } from '../store.tsx';
import { Dialog, Field, LiveHouse, Slider255, SubTabs, favoritesFirst, useFavorites, usePreviewCtx } from '../components/common.tsx';
import { lookSegments, lookSummary, segmentSwatch, type PreviewContext } from '../lib/preview.ts';

const NEW = 'new';

export function Looks() {
  const snap = useSnap();
  const { id } = useParams();
  const navigate = useNavigate();
  const ctx = usePreviewCtx();
  const [paletteEdit, setPaletteEdit] = useState<Palette | 'new' | null>(null);
  const [showBuiltins, setShowBuiltins] = useState(false);
  const ordered = [...snap.rooflines].sort((a, b) => a.order - b.order);
  const selected = id === NEW ? null : (snap.looks.find((l) => l.id === id) ?? null);
  const editing = id === NEW || !!selected;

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
            <button className="btn sm primary" onClick={() => navigate(`/looks/${NEW}`)}>
              New look
            </button>
          </div>
          <div className="look-grid">
            {snap.looks.map((l) => (
              <button key={l.id} className={`look-card ${l.id === id ? 'on' : ''}`} onClick={() => navigate(`/looks/${l.id}`)}>
                {ordered.map((r) => (
                  <span key={r.id} className="swatch bar" style={{ background: segmentSwatch(resolveLookSegment(l, r.id, snap.rooflines), ctx) }} />
                ))}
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
          <button className="btn link" style={{ alignSelf: 'flex-start' }} onClick={() => setShowBuiltins((v) => !v)}>
            {showBuiltins ? "Hide WLED's built-in palettes" : "Show WLED's built-in palettes"}
          </button>
          {showBuiltins && (
            <div className="list">
              {ctx.builtins
                .filter((b) => b.id > 5)
                .map((b) => (
                  <div key={b.id} className="list-row">
                    <span className="swatch" style={{ width: 120, background: b.stops ? paletteCss(b.stops) : '#39424F' }} />
                    <span>{b.name}</span>
                    <span className="label" style={{ marginLeft: 'auto' }}>
                      WLED #{b.id}
                    </span>
                  </div>
                ))}
            </div>
          )}
        </section>
      </main>
      <aside>
        {editing ? (
          <LookEditor
            key={id}
            look={selected}
            rooflines={ordered}
            ctx={ctx}
            showBuiltins={showBuiltins}
            onDone={(newId) => navigate(newId ? `/looks/${newId}` : '/looks')}
          />
        ) : (
          <div className="panel">
            <h3>Edit look</h3>
            <p className="hint">Pick a look to change it, or make a new one. Each look states exactly what every roofline does, so switching never mixes leftovers from the last look.</p>
          </div>
        )}
      </aside>
      {paletteEdit && <PaletteEditor palette={paletteEdit === 'new' ? null : paletteEdit} onClose={() => setPaletteEdit(null)} />}
    </div>
  );
}

// ---------- look editor ----------

function usableEffects(effects: EffectMeta[]) {
  // 1D effects only (flags with "2" and no "1" are matrix-only).
  return effects.filter((e) => !e.hidden && !(e.flags.includes('2') && !e.flags.includes('1')));
}

const SLIDERS: Array<keyof SegmentLook> = ['sx', 'ix', 'c1', 'c2', 'c3'];
const OPTIONS: Array<keyof SegmentLook> = ['o1', 'o2', 'o3'];

function LookEditor({
  look,
  rooflines,
  ctx,
  showBuiltins,
  onDone,
}: {
  look: Look | null;
  rooflines: Roofline[];
  ctx: PreviewContext;
  showBuiltins: boolean;
  onDone: (id?: string) => void;
}) {
  const snap = useSnap();
  const { call, act, showError } = useStore();
  const first = rooflines[0];
  const initial = useMemo<Look>(() => {
    if (look) {
      // Fill in every roofline so the editor has something to show.
      const segments: Record<string, SegmentLook> = {};
      for (const r of rooflines) segments[r.id] = look.segments[r.id] ?? resolveLookSegment(look, r.id, rooflines);
      return { ...look, segments, sections: { ...(look.sections ?? {}) } };
    }
    // "Use in look" on the Effects screen hands over a segment to start from.
    let seg = defaultSegmentLook();
    const handed = sessionStorage.getItem('roofline-draft-segment');
    if (handed) {
      sessionStorage.removeItem('roofline-draft-segment');
      try {
        seg = { ...seg, ...(JSON.parse(handed) as SegmentLook) };
      } catch {
        /* ignore */
      }
    }
    const segments: Record<string, SegmentLook> = {};
    const sameAs: Record<string, string> = {};
    for (const r of rooflines) {
      segments[r.id] = { ...seg };
      if (r.id !== first?.id && first) sameAs[r.id] = first.id;
    }
    return { id: '', name: '', segments, sameAs, sections: {} };
  }, [look, rooflines, first]);
  const [draft, setDraft] = useState<Look>(initial);
  const [preview, setPreview] = useState(false);
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial);

  const setSection = (sid: string, seg: SegmentLook | null) =>
    setDraft((d) => {
      const sections = { ...(d.sections ?? {}) };
      if (seg) sections[sid] = seg;
      else delete sections[sid];
      return { ...d, sections };
    });
  const setSeg = (rid: string, patch: Partial<SegmentLook>) => setDraft((d) => ({ ...d, segments: { ...d.segments, [rid]: { ...d.segments[rid], ...patch } } }));
  const setSame = (rid: string, same: boolean) =>
    setDraft((d) => {
      const sameAs = { ...d.sameAs };
      const segments = { ...d.segments };
      if (same) sameAs[rid] = first.id;
      else {
        delete sameAs[rid];
        segments[rid] = { ...segments[first.id] };
      }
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
      const r = await call<{ look: Look }>('POST', '/api/looks', body);
      onDone(r.look.id);
    } catch (e) {
      showError((e as Error).message);
    }
  };
  const remove = async () => {
    if (!look || !confirm(`Delete "${look.name}"?`)) return;
    if (await act('DELETE', `/api/looks/${look.id}`)) onDone();
  };

  return (
    <div className="panel">
      <h3>{look ? 'Edit look' : 'New look'}</h3>
      {preview && <LiveHouse sparse preview={lookSegments(draft, rooflines)} previewSections={draft.sections} />}
      <Field label="Name">{(fid) => <input id={fid} className="input" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder="Candy cane over warm white" />}</Field>
      {rooflines.map((r, i) => (
        <div key={r.id} className="stack" style={{ gap: 10 }}>
          <h3 style={{ fontSize: 15, fontFamily: 'var(--font-body)', marginTop: 4 }}>{r.name} roofline</h3>
          {i > 0 && (
            <label className="check">
              <input type="checkbox" checked={!!draft.sameAs[r.id]} onChange={(e) => setSame(r.id, e.target.checked)} />
              Same as {first.name.toLowerCase()}
            </label>
          )}
          {!draft.sameAs[r.id] && <SegmentEditor seg={draft.segments[r.id]} onChange={(p) => setSeg(r.id, p)} ctx={ctx} palettes={snap.palettes} showBuiltins={showBuiltins} />}
          {snap.sections
            .filter((sec) => sec.rooflineId === r.id)
            .map((sec) => {
              const own = draft.sections?.[sec.id];
              return (
                <div key={sec.id} className="stack" style={{ gap: 10, paddingLeft: 12, borderLeft: '2px solid var(--border)' }}>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={!!own}
                      onChange={(e) => setSection(sec.id, e.target.checked ? { ...resolveLookSegment(draft, r.id, rooflines) } : null)}
                    />
                    {sec.name}: its own look
                  </label>
                  {own && (
                    <SegmentEditor seg={own} onChange={(p) => setSection(sec.id, { ...own, ...p })} ctx={ctx} palettes={snap.palettes} showBuiltins={showBuiltins} />
                  )}
                </div>
              );
            })}
        </div>
      ))}
      <div className="row" style={{ gap: 10, marginTop: 8 }}>
        <button className="btn grow" onClick={() => setPreview((p) => !p)}>
          {preview ? 'Hide preview' : 'Preview on house'}
        </button>
        <button className="btn grow" onClick={() => act('POST', '/api/try', { look: draft, label: draft.name || 'New look' })}>
          Try on the real lights
        </button>
        <button className="btn grow primary" onClick={save}>
          Save look
        </button>
      </div>
      <div className="row between">
        <span className="hint">{dirty ? 'Unsaved changes' : ''}</span>
        {look && (
          <button className="btn link" style={{ color: 'var(--danger)' }} onClick={remove}>
            Delete look
          </button>
        )}
      </div>
    </div>
  );
}

function SegmentEditor({
  seg,
  onChange,
  ctx,
  palettes,
  showBuiltins,
}: {
  seg: SegmentLook;
  onChange: (p: Partial<SegmentLook>) => void;
  ctx: PreviewContext;
  palettes: Palette[];
  showBuiltins: boolean;
}) {
  const effects = usableEffects(ctx.effects);
  const { favorites } = useFavorites();
  const favs = favoritesFirst(
    effects.filter((e) => favorites.includes(e.id)),
    favorites,
  );
  const meta = ctx.effects[seg.fx];
  const sourceValue = seg.source.kind === 'palette' ? `p:${seg.source.paletteId}` : seg.source.kind === 'builtin' ? `b:${seg.source.pal}` : 'colors';
  const pickEffect = (fx: number) => {
    const m = ctx.effects[fx];
    const d = m?.defaults ?? {};
    // Start from the effect's own defaults, then store every value explicitly.
    const patch: Partial<SegmentLook> = { fx, sx: d.sx ?? 128, ix: d.ix ?? 128, c1: d.c1 ?? 128, c2: d.c2 ?? 128, c3: d.c3 ?? 16, o1: !!d.o1, o2: !!d.o2, o3: !!d.o3 };
    onChange(patch);
  };
  const usesPalette = meta ? meta.usesPalette : seg.fx !== 0;
  const colorSlots = meta ? meta.colors : ['Color', null, null];

  return (
    <>
      <label className="check">
        <input type="checkbox" checked={seg.on} onChange={(e) => onChange({ on: e.target.checked })} />
        Lit in this look
      </label>
      {seg.on && (
        <>
          <div className="grid2">
            <Field label="Effect">
              {(fid) => (
                <select id={fid} className="select" value={seg.fx} onChange={(e) => pickEffect(Number(e.target.value))}>
                  {effects.length === 0 && <option value={seg.fx}>Effect {seg.fx}</option>}
                  {favs.length > 0 && (
                    <optgroup label="Favorites">
                      {favs.map((e) => (
                        <option key={e.id} value={e.id}>
                          {e.name}
                        </option>
                      ))}
                    </optgroup>
                  )}
                  <optgroup label={favs.length ? 'All effects' : 'Effects'}>
                    {effects
                      .filter((e) => !favorites.includes(e.id))
                      .map((e) => (
                        <option key={e.id} value={e.id}>
                          {e.name}
                        </option>
                      ))}
                  </optgroup>
                </select>
              )}
            </Field>
            {usesPalette ? (
              <Field label="Palette">
                {(fid) => (
                  <select
                    id={fid}
                    className="select"
                    value={sourceValue}
                    onChange={(e) => {
                      const v = e.target.value;
                      if (v === 'colors') onChange({ source: { kind: 'colors' } });
                      else if (v.startsWith('p:')) onChange({ source: { kind: 'palette', paletteId: v.slice(2) } });
                      else onChange({ source: { kind: 'builtin', pal: Number(v.slice(2)) } });
                    }}
                  >
                    <option value="colors">Just the colors below</option>
                    {palettes.map((p) => (
                      <option key={p.id} value={`p:${p.id}`}>
                        {p.name}
                      </option>
                    ))}
                    {(showBuiltins || seg.source.kind === 'builtin') && (
                      <optgroup label="WLED built-in">
                        {ctx.builtins
                          .filter((b) => b.id > 5 || (seg.source.kind === 'builtin' && seg.source.pal === b.id))
                          .map((b) => (
                            <option key={b.id} value={`b:${b.id}`}>
                              {b.name}
                            </option>
                          ))}
                      </optgroup>
                    )}
                  </select>
                )}
              </Field>
            ) : (
              <Field label="Color">{(fid) => <ColorInput id={fid} value={seg.colors[0]} onChange={(c) => onChange({ colors: [c, seg.colors[1], seg.colors[2]] })} />}</Field>
            )}
          </div>
          {(usesPalette ? colorSlots.some((c) => c) : colorSlots.slice(1).some((c) => c)) && (
            <div className="row" style={{ gap: 14 }}>
              {colorSlots.map((label, i) =>
                label && (usesPalette || i > 0) ? (
                  <label key={i} className="row" style={{ gap: 8 }}>
                    <ColorInput value={seg.colors[i]} onChange={(c) => onChange({ colors: seg.colors.map((x, j) => (j === i ? c : x)) as [RGB, RGB, RGB] })} />
                    <span className="label">{label}</span>
                  </label>
                ) : null,
              )}
            </div>
          )}
          {SLIDERS.map((k, i) => {
            const label = meta ? meta.sliders[i] : i < 2 ? ['Speed', 'Intensity'][i] : null;
            if (!label) return null;
            const max = k === 'c3' ? 31 : 255;
            const v = seg[k] as number;
            return <Slider255 key={k} label={label} value={(v / max) * 255} onChange={(n) => onChange({ [k]: Math.round((n / 255) * max) })} />;
          })}
          {OPTIONS.map((k, i) => {
            const label = meta?.sliders[5 + i];
            if (!label) return null;
            return (
              <label key={k} className="check">
                <input type="checkbox" checked={!!seg[k]} onChange={(e) => onChange({ [k]: e.target.checked })} />
                {label}
              </label>
            );
          })}
          <Slider255 label="Brightness" value={seg.bri} onChange={(n) => onChange({ bri: Math.max(1, n) })} />
          <div className="grid3">
            <WholeNumber label="Lights per pixel" min={1} max={255} value={seg.grp} onChange={(grp) => onChange({ grp })} />
            <WholeNumber label="Dark gap" min={0} max={255} value={seg.spc} onChange={(spc) => onChange({ spc })} />
            <WholeNumber label="Shift" min={0} max={9999} value={seg.of} onChange={(of) => onChange({ of })} />
          </div>
          <p className="hint">{patternHint(seg)}</p>
          <div className="row" style={{ gap: 10 }}>
            <span className="swatch" style={{ width: '100%', height: 10, background: segmentSwatch(seg, ctx) }} />
          </div>
        </>
      )}
    </>
  );
}

/** Hex text field you can type into: commits when the text is a full colour. */
/** Plain-language summary of grouping, spacing and offset. */
function patternHint(seg: SegmentLook): string {
  const n = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`;
  const shift = seg.of > 0 ? ` Shifted along by ${n(seg.of, 'light', 'lights')}.` : '';
  if (seg.spc === 0 && seg.grp === 1) return `Every light shows the effect.${shift}`;
  if (seg.spc === 0) return `The effect moves in blocks of ${seg.grp} lights.${shift}`;
  return `${seg.grp} lit, then ${seg.spc} dark, repeating.${shift}`;
}

function WholeNumber({ label, value, min, max, onChange }: { label: string; value: number; min: number; max: number; onChange: (n: number) => void }) {
  return (
    <Field label={label}>
      {(id) => (
        <input
          id={id}
          className="input"
          type="number"
          inputMode="numeric"
          min={min}
          max={max}
          step={1}
          value={value}
          onChange={(e) => {
            const n = Math.round(Number(e.target.value));
            if (e.target.value !== '' && Number.isFinite(n)) onChange(Math.max(min, Math.min(max, n)));
          }}
        />
      )}
    </Field>
  );
}

function HexInput({ value, onChange }: { value: RGB; onChange: (c: RGB) => void }) {
  const [text, setText] = useState(`#${toHex(value)}`);
  useEffect(() => setText(`#${toHex(value)}`), [value]);
  return (
    <input
      className="input"
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        if (/^#?[0-9a-f]{6}$/i.test(e.target.value.trim())) onChange(fromHex(e.target.value.trim()));
      }}
      onBlur={() => setText(`#${toHex(value)}`)}
      aria-label="Hex color"
      spellCheck={false}
    />
  );
}

function ColorInput({ value, onChange, id }: { value: RGB; onChange: (c: RGB) => void; id?: string }) {
  return <input id={id} type="color" value={cssColor(value)} onChange={(e) => onChange(fromHex(e.target.value))} aria-label="Color" />;
}

// ---------- palette editor ----------

/** Recover the colour list from stops made by this editor. */
function paletteToColors(stops: PaletteStop[]): { colors: RGB[]; style: 'bands' | 'blend' } {
  const distinct: RGB[] = [];
  for (const s of stops) {
    const last = distinct[distinct.length - 1];
    if (!last || toHex(last) !== toHex(s.color)) distinct.push(s.color);
  }
  const bands = stops.length === distinct.length * 2 || stops.length >= distinct.length * 2 - 1;
  return { colors: distinct.length ? distinct : [[255, 0, 0]], style: bands && stops.length > 2 ? 'bands' : 'blend' };
}

function colorsToStops(colors: RGB[], style: 'bands' | 'blend', repeats: number): PaletteStop[] {
  if (style === 'bands') return bandedStops(colors, repeats);
  const seq: RGB[] = [];
  for (let r = 0; r < repeats; r++) seq.push(...colors);
  if (repeats > 1) seq.push(colors[0]);
  if (seq.length === 1) return [{ pos: 0, color: seq[0] }, { pos: 255, color: seq[0] }];
  return seq.map((c, i) => ({ pos: Math.round((i / (seq.length - 1)) * 255), color: c }));
}

function PaletteEditor({ palette, onClose }: { palette: Palette | null; onClose: () => void }) {
  const { call, act, showError } = useStore();
  const init = palette ? paletteToColors(palette.stops) : { colors: [[255, 59, 48], [255, 255, 255]] as RGB[], style: 'bands' as const };
  const [name, setName] = useState(palette?.name ?? '');
  const [colors, setColors] = useState<RGB[]>(init.colors);
  const [style, setStyle] = useState<'bands' | 'blend'>(init.style);
  const [repeats, setRepeats] = useState(1);
  const [stops, setStops] = useState<PaletteStop[]>(palette?.stops ?? colorsToStops(init.colors, init.style, 1));
  const [touched, setTouched] = useState(!palette);
  useEffect(() => {
    if (touched) setStops(colorsToStops(colors, style, repeats));
  }, [colors, style, repeats, touched]);
  const edit = (f: () => void) => {
    setTouched(true);
    f();
  };

  const save = async () => {
    if (!name.trim()) return showError('Give the palette a name');
    try {
      await call('POST', '/api/palettes', { id: palette?.id, name, stops });
      onClose();
    } catch (e) {
      showError((e as Error).message);
    }
  };
  const remove = async () => {
    if (!palette || !confirm(`Delete "${palette.name}"?`)) return;
    if (await act('DELETE', `/api/palettes/${palette.id}`)) onClose();
  };

  return (
    <Dialog title={palette ? 'Edit palette' : 'New palette'} onClose={onClose}>
      <Field label="Name">{(fid) => <input id={fid} className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Candy cane" />}</Field>
      <span className="swatch bar" style={{ height: 20, borderRadius: 10, background: paletteCss(stops) }} />
      <div className="stack">
        <span className="label">Colors</span>
        {colors.map((c, i) => (
          <div key={i} className="stop-row">
            <ColorInput value={c} onChange={(nc) => edit(() => setColors(colors.map((x, j) => (j === i ? nc : x))))} />
            <HexInput value={c} onChange={(nc) => edit(() => setColors(colors.map((x, j) => (j === i ? nc : x))))} />
            <button className="icon-btn" disabled={i === 0} onClick={() => edit(() => setColors(colors.map((x, j) => (j === i - 1 ? colors[i] : j === i ? colors[i - 1] : x))))} aria-label="Move up">
              ↑
            </button>
            <button className="icon-btn" disabled={colors.length <= 1} onClick={() => edit(() => setColors(colors.filter((_, j) => j !== i)))} aria-label="Remove color">
              ✕
            </button>
          </div>
        ))}
        {colors.length < 8 && (
          <button className="btn sm dashed" style={{ alignSelf: 'flex-start' }} onClick={() => edit(() => setColors([...colors, [255, 255, 255]]))}>
            Add a color
          </button>
        )}
      </div>
      <div className="grid2">
        <Field label="Style">
          {(fid) => (
            <select id={fid} className="select" value={style} onChange={(e) => edit(() => setStyle(e.target.value as 'bands' | 'blend'))}>
              <option value="bands">Solid stripes</option>
              <option value="blend">Smooth blend</option>
            </select>
          )}
        </Field>
        <Field label="Repeat across the palette">
          {(fid) => (
            <select id={fid} className="select" value={repeats} onChange={(e) => edit(() => setRepeats(Number(e.target.value)))}>
              {[1, 2, 3, 4].map((n) => (
                <option key={n} value={n}>
                  {n === 1 ? 'Once' : `${n} times`}
                </option>
              ))}
            </select>
          )}
        </Field>
      </div>
      <p className="hint">Saving uploads the palette to the controller under this name. WLED's own palettes stay hidden unless you ask for them.</p>
      <div className="row" style={{ gap: 10 }}>
        {palette && (
          <button className="btn grow danger" onClick={remove}>
            Delete
          </button>
        )}
        <button className="btn grow primary" onClick={save}>
          Save palette
        </button>
      </div>
    </Dialog>
  );
}
