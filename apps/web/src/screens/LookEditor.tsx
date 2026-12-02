import { useCallback, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { defaultSegmentLook, resolveLookSegment, type Look, type Roofline, type Section, type SegmentLook } from '@roofline/shared';
import { useSnap, useStore } from '../store.tsx';
import { LiveHouse, Segmented, useFavoritePalettes, useFavorites, usePreviewCtx } from '../components/common.tsx';
import { PaletteEditor } from '../components/PaletteEditor.tsx';
import { CLOSE_UP, CloseUp, ColorsPanel, EffectPanel, MotionPanel, segmentLine, withEffect } from '../components/LookControls.tsx';
import { lookSegments, segmentSwatch } from '../lib/preview.ts';

type Target = { kind: 'roofline'; id: string } | { kind: 'section'; id: string };

const DOTS = ['#6cb6ff', '#c79bff', '#5bd68a', '#ff9f6b'];
const SECTION_DOT = '#f5b544';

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
  const { favorites, toggle: toggleFavorite } = useFavorites();
  const { favorites: favoritePalettes, toggle: togglePalette } = useFavoritePalettes();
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
              <EffectPanel seg={seg} ctx={ctx} onPick={(fx) => update(withEffect(seg, ctx.effects[fx], fx))} favorites={favorites} onToggleFavorite={toggleFavorite} />
              <ColorsPanel
                seg={seg}
                ctx={ctx}
                onChange={update}
                favoritePalettes={favoritePalettes}
                onTogglePalette={togglePalette}
                newPalette={({ onClose, onSaved }) => <PaletteEditor palette={null} onClose={onClose} onSaved={onSaved} />}
              />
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
