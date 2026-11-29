import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { playlistCycleSeconds, type Playlist } from '@roofline/shared';
import { useSnap, useStore } from '../store.tsx';
import { Field, LiveHouse, SubTabs, usePreviewCtx } from '../components/common.tsx';
import { lookSegments, lookSwatch } from '../lib/preview.ts';
import { minutesLabel } from '../lib/format.ts';

const FADES: Array<[number, string]> = [
  [0, 'Cut'],
  [1, 'Fade over 1 second'],
  [2, 'Fade over 2 seconds'],
  [5, 'Fade over 5 seconds'],
  [10, 'Fade over 10 seconds'],
];

export function Playlists() {
  const snap = useSnap();
  const { act, call, showError } = useStore();
  const ctx = usePreviewCtx();
  const { id } = useParams();
  const navigate = useNavigate();

  const saved = snap.playlists.find((p) => p.id === id) ?? null;
  const isNew = id === 'new';

  // Go to the first playlist when none is picked.
  useEffect(() => {
    if (!id && snap.playlists.length > 0) navigate(`/playlists/${snap.playlists[0].id}`, { replace: true });
  }, [id, snap.playlists, navigate]);

  const blank = (): Playlist => ({
    id: '',
    name: 'New playlist',
    steps: snap.looks.slice(0, 2).map((l) => ({ lookId: l.id, duration: 300 })),
    order: 'in-order',
    transition: 2,
    end: 'repeat',
  });

  const [draft, setDraft] = useState<Playlist | null>(null);
  const [sel, setSel] = useState(0);
  const [fast, setFast] = useState(false);

  // Load the draft when switching playlists, or when the saved copy changes and nothing is unsaved.
  const savedKey = saved ? JSON.stringify(saved) : isNew ? 'new' : '';
  const shownId = useRef<string | undefined>(undefined);
  const lastSaved = useRef('');
  useEffect(() => {
    const switched = shownId.current !== id;
    // Keep unsaved edits (and the selected step) when only the saved copy changed.
    const clean = !draft || JSON.stringify(draft) === lastSaved.current;
    if (switched || clean) {
      setDraft(saved ? structuredClone(saved) : isNew ? blank() : null);
      if (switched) {
        setSel(0);
        setFast(false);
      }
    }
    shownId.current = id;
    lastSaved.current = saved ? JSON.stringify(saved) : '';
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, savedKey]);

  const dirty = !!draft && (isNew || JSON.stringify(draft) !== JSON.stringify(saved));
  const steps = draft?.steps ?? [];
  const current = steps[Math.min(sel, steps.length - 1)];
  const currentLook = snap.looks.find((l) => l.id === current?.lookId);

  // "Play at 10x speed": step through the preview at a tenth of each duration (at least 2 s).
  useEffect(() => {
    if (!fast || steps.length === 0) return;
    const d = Math.max(2, (steps[sel % steps.length]?.duration ?? 20) / 10);
    const t = window.setTimeout(() => setSel((s) => (s + 1) % steps.length), d * 1000);
    return () => window.clearTimeout(t);
  }, [fast, sel, steps]);

  const preview = useMemo(() => (currentLook ? lookSegments(currentLook, snap.rooflines) : null), [currentLook, snap.rooflines]);

  const update = (patch: Partial<Playlist>) => draft && setDraft({ ...draft, ...patch });
  const setStep = (i: number, patch: Partial<Playlist['steps'][number]>) => update({ steps: steps.map((s, k) => (k === i ? { ...s, ...patch } : s)) });
  const moveStep = (i: number, dir: -1 | 1) => {
    const j = i + dir;
    if (j < 0 || j >= steps.length) return;
    const next = [...steps];
    [next[i], next[j]] = [next[j], next[i]];
    update({ steps: next });
    if (sel === i) setSel(j);
  };
  const removeStep = (i: number) => {
    update({ steps: steps.filter((_, k) => k !== i) });
    setSel((s) => Math.max(0, Math.min(s, steps.length - 2)));
  };
  const addStep = () => snap.looks[0] && update({ steps: [...steps, { lookId: snap.looks[0].id, duration: 300 }] });

  const save = async () => {
    if (!draft) return;
    try {
      const res = await call<{ playlist: Playlist }>('POST', '/api/playlists', { ...draft, id: draft.id || undefined });
      if (res.playlist.id !== id) navigate(`/playlists/${res.playlist.id}`, { replace: true });
    } catch (e) {
      showError((e as Error).message);
    }
  };
  const remove = async () => {
    if (!saved) return navigate('/playlists');
    if (!window.confirm(`Delete the playlist "${saved.name}"?`)) return;
    const res = await act('DELETE', `/api/playlists/${saved.id}`);
    if (res) navigate(res.playlists[0] ? `/playlists/${res.playlists[0].id}` : '/playlists', { replace: true });
  };
  const play = async () => {
    if (!saved || dirty) return;
    await act('POST', '/api/show', { target: { kind: 'playlist', id: saved.id } });
  };

  const cycle = draft ? playlistCycleSeconds(draft) : 0;
  const showingIt = !!saved && Object.values(snap.showing).some((s) => s.target?.kind === 'playlist' && s.target.id === saved.id);

  return (
    <div className="page">
      <main style={{ gap: 18 }}>
        <SubTabs current="playlists" />
        <div className="row between" style={{ gap: 12 }}>
          <h1>Playlists</h1>
          <button className="btn sm primary" onClick={() => navigate('/playlists/new')} disabled={snap.looks.length === 0}>
            New playlist
          </button>
        </div>
        {(snap.playlists.length > 0 || isNew) && (
          <div className="row">
            {snap.playlists.map((p) => (
              <button key={p.id} className={`chip ${p.id === id ? 'on' : ''}`} aria-pressed={p.id === id} onClick={() => navigate(`/playlists/${p.id}`)}>
                {p.name}
              </button>
            ))}
            {isNew && <button className="chip on">New playlist</button>}
          </div>
        )}
        {!draft && snap.playlists.length === 0 && (
          <p className="hint">A playlist shows looks one after another, each for as long as you choose. Make one with “New playlist”.</p>
        )}
        {draft && (
          <>
            <div className="row" style={{ alignItems: 'flex-end', gap: 16 }}>
              <div style={{ flex: '0 1 420px', minWidth: 0 }}>
                <Field label="Name">
                  {(fid) => <input id={fid} className="input on-panel" value={draft.name} onChange={(e) => update({ name: e.target.value })} />}
                </Field>
              </div>
              {dirty && (
                <span className="label" style={{ paddingBottom: 12 }}>
                  Unsaved changes
                </span>
              )}
            </div>
            <div className="stack">
              <span className="label">One cycle, {minutesLabel(Math.round(cycle))}</span>
              <div
                className="timeline"
                role="img"
                aria-label={`Timeline of one cycle: ${steps.map((s) => `${snap.looks.find((l) => l.id === s.lookId)?.name ?? 'a look'} ${minutesLabel(s.duration)}`).join(', ')}`}
              >
                {steps.map((s, i) => (
                  <span
                    key={i}
                    style={{
                      flex: s.duration,
                      background: lookSwatch(snap.looks.find((l) => l.id === s.lookId), snap.rooflines, ctx),
                      outline: i === sel ? '2px solid #F5B544' : undefined,
                      outlineOffset: 1,
                    }}
                  />
                ))}
              </div>
            </div>
            <div className="stack">
              {steps.map((s, i) => {
                const look = snap.looks.find((l) => l.id === s.lookId);
                return (
                  <div
                    key={i}
                    className="row"
                    style={{ gap: '8px 14px', padding: '10px 14px', border: `1px solid ${i === sel ? '#F5B544' : '#262D37'}`, borderRadius: 12, background: '#171B21' }}
                  >
                    <span style={{ flex: 'none', width: 24, color: '#9AA3AF', fontWeight: 600 }}>{i + 1}</span>
                    <span className="swatch" style={{ width: 64, background: lookSwatch(look, snap.rooflines, ctx) }} />
                    <select
                      className="select"
                      aria-label={`Look for step ${i + 1}`}
                      style={{ flex: '1 1 160px', width: 'auto', fontWeight: 600 }}
                      value={s.lookId}
                      onChange={(e) => setStep(i, { lookId: e.target.value })}
                    >
                      {snap.looks.map((l) => (
                        <option key={l.id} value={l.id}>
                          {l.name}
                        </option>
                      ))}
                    </select>
                    <label className="row" style={{ gap: 6 }}>
                      <input
                        type="number"
                        className="input"
                        aria-label={`Minutes for step ${i + 1}`}
                        min={1}
                        max={1440}
                        step={1}
                        style={{ width: 80 }}
                        value={Math.max(1, Math.round(s.duration / 60))}
                        onChange={(e) => setStep(i, { duration: Math.max(1, Math.min(1440, Number(e.target.value) || 1)) * 60 })}
                      />
                      <span className="muted">min</span>
                    </label>
                    <button className="btn sm" onClick={() => setSel(i)} aria-pressed={i === sel}>
                      Preview
                    </button>
                    <button className="icon-btn" aria-label={`Move step ${i + 1} up`} disabled={i === 0} onClick={() => moveStep(i, -1)}>
                      ↑
                    </button>
                    <button className="icon-btn" aria-label={`Move step ${i + 1} down`} disabled={i === steps.length - 1} onClick={() => moveStep(i, 1)}>
                      ↓
                    </button>
                    <button className="icon-btn" aria-label={`Remove step ${i + 1}`} onClick={() => removeStep(i)}>
                      ✕
                    </button>
                  </div>
                );
              })}
              <button className="btn sm dashed" style={{ alignSelf: 'flex-start' }} onClick={addStep} disabled={snap.looks.length === 0}>
                Add a look
              </button>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 12 }}>
              <Field label="Order">
                {(fid) => (
                  <select id={fid} className="select on-panel" value={draft.order} onChange={(e) => update({ order: e.target.value as Playlist['order'] })}>
                    <option value="in-order">In order</option>
                    <option value="shuffle">Shuffle</option>
                  </select>
                )}
              </Field>
              <Field label="Change between looks">
                {(fid) => (
                  <select id={fid} className="select on-panel" value={draft.transition} onChange={(e) => update({ transition: Number(e.target.value) })}>
                    {(FADES.some(([v]) => v === draft.transition) ? FADES : [...FADES, [draft.transition, `Fade over ${draft.transition} seconds`] as [number, string]]).map(([v, l]) => (
                      <option key={v} value={v}>
                        {l}
                      </option>
                    ))}
                  </select>
                )}
              </Field>
              <Field label="When it finishes">
                {(fid) => (
                  <select id={fid} className="select on-panel" value={draft.end} onChange={(e) => update({ end: e.target.value as Playlist['end'] })}>
                    <option value="repeat">Repeat until lights off</option>
                    <option value="hold-last">Stay on the last look</option>
                  </select>
                )}
              </Field>
            </div>
          </>
        )}
      </main>
      {draft && (
        <aside>
          <div className="panel">
            <div className="stack" style={{ gap: 4 }}>
              <span className="label">Previewing on your house</span>
              <span style={{ fontFamily: 'var(--font-head)', fontWeight: 600, fontSize: 20 }}>{currentLook?.name ?? 'Add a look to preview'}</span>
            </div>
            <LiveHouse sparse preview={preview ?? {}} />
            <div className="grid2">
              <button className="btn" onClick={() => steps.length && setSel((s) => (s + 1) % steps.length)} disabled={steps.length < 2}>
                Next look
              </button>
              <button className="btn" onClick={() => setFast((f) => !f)} aria-pressed={fast} disabled={steps.length < 2}>
                {fast ? 'Stop' : 'Play at 10x speed'}
              </button>
            </div>
            <button className="btn primary" onClick={save} disabled={!dirty || steps.length === 0 || !draft.name.trim()}>
              Save playlist
            </button>
            <button className="btn" onClick={play} disabled={!saved || dirty}>
              {showingIt ? 'Playing on the lights' : 'Play on the lights'}
            </button>
            {(saved || isNew) && (
              <button className="btn link" style={{ alignSelf: 'flex-start', color: '#FF6B6B' }} onClick={remove}>
                {saved ? 'Delete playlist' : 'Discard'}
              </button>
            )}
            <p className="hint">A playlist can go anywhere a look can: on Tonight, on the Schedule, and in the Home Assistant list.</p>
          </div>
        </aside>
      )}
    </div>
  );
}
