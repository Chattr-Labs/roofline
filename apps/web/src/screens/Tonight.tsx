import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import type { TargetRef } from '@roofline/shared';
import { useSnap, useStore } from '../store.tsx';
import { LiveHouse, Segmented, usePreviewCtx } from '../components/common.tsx';
import { lookSwatch } from '../lib/preview.ts';
import { formatTime, onOffSummary } from '../lib/format.ts';

export function Tonight() {
  const snap = useSnap();
  const { act } = useStore();
  const ctx = usePreviewCtx();
  const ordered = [...snap.rooflines].sort((a, b) => a.order - b.order);
  const [target, setTarget] = useState<string>('all');
  const [bri, setBri] = useState(snap.runtime.brightness);
  useEffect(() => setBri(snap.runtime.brightness), [snap.runtime.brightness]);

  const ids = target === 'all' ? ordered.map((r) => r.id) : [target];
  const isActive = (t: TargetRef) => ids.some((id) => snap.showing[id]?.target?.kind === t.kind && snap.showing[id]?.target?.id === t.id);
  const pick = (t: TargetRef) => act('POST', '/api/show', { target: t, rooflineIds: target === 'all' ? undefined : [target] });

  const nameOf = (id: string) => {
    const s = snap.showing[id];
    if (!s) return 'Nothing';
    if (s.source === 'try') return snap.tryOut?.label ?? 'Trying a look';
    if (snap.runtime.dark?.includes(id)) return 'Off';
    const look = snap.looks.find((l) => l.id === s.lookId);
    if (s.target?.kind === 'playlist') {
      const p = snap.playlists.find((x) => x.id === s.target!.id);
      return `${p?.name ?? 'Playlist'}: ${look?.name ?? '…'}`;
    }
    return look?.name ?? 'Nothing';
  };
  const sourceOf = (id: string) => {
    const s = snap.showing[id];
    if (!s) return '';
    if (s.source === 'try') return 'Trying it on the lights';
    if (s.source === 'manual') return 'Picked by hand until the lights turn off';
    if (s.source === 'schedule') return 'From the schedule';
    if (s.source === 'fallback') return 'Every other night';
    return '';
  };

  const targets: Array<[string, string]> = [[ 'all', ordered.length === 2 ? 'Both' : 'All' ], ...ordered.map((r) => [r.id, r.name] as [string, string])];
  const lightsOn = snap.lightsOn;

  return (
    <div className="page">
      <main>
        <div className="row between" style={{ alignItems: 'baseline' }}>
          <h1>Tonight</h1>
          <span className="muted" style={{ fontSize: 14 }}>
            {onOffSummary(snap)}
          </span>
        </div>
        {snap.outside.changed && (
          <div className="banner" role="status">
            <div className="grow">
              <strong>Changed outside Roofline.</strong> Someone used the WLED app or another controller. {snap.outside.details.slice(0, 2).join('; ')}
            </div>
            <button className="btn sm" onClick={() => act('POST', '/api/reapply')}>
              Put Roofline's look back
            </button>
          </div>
        )}
        {snap.tryOut && (
          <div className="banner info" role="status">
            <div className="grow">
              Trying <strong>{snap.tryOut.label}</strong> on the lights until {formatTime(snap.tryOut.until, snap.settings.timeZone, true)}.
            </div>
            <button className="btn sm" onClick={() => act('POST', '/api/try/cancel')}>
              Stop now
            </button>
          </div>
        )}
        {snap.warnings.map((w) => (
          <div className="banner" key={w}>
            <div className="grow">{w}</div>
          </div>
        ))}
        {!snap.controller.online && (
          <div className="banner">
            <div className="grow">
              Cannot reach the WLED controller at {snap.controller.host}. {snap.controller.error ?? ''}
            </div>
          </div>
        )}
        <LiveHouse maxHeight={520} />
        <div style={{ display: 'grid', gridTemplateColumns: `repeat(${Math.min(ordered.length, 3)}, minmax(0, 1fr))`, gap: 16 }}>
          {ordered.map((r) => (
            <div className="card" key={r.id}>
              <span className="label">{r.name} roofline</span>
              <span style={{ fontWeight: 600, fontSize: 17 }}>{nameOf(r.id)}</span>
              <span className="label" style={{ fontSize: 12 }}>
                {lightsOn ? sourceOf(r.id) : `Lights off now · ${sourceOf(r.id).toLowerCase() || 'nothing scheduled'}`}
              </span>
            </div>
          ))}
        </div>
        <p className="hint">Every change sends the complete state for every roofline to WLED, so nothing carries over from the last look.</p>
      </main>
      <aside>
        <div className="panel" style={{ gap: 20 }}>
          {ordered.length > 1 && (
            <div className="stack">
              <span className="label">Apply to</span>
              <Segmented value={target} options={targets} onChange={setTarget} label="Apply to" />
            </div>
          )}
          <div className="stack">
            <span className="label">Looks</span>
            {snap.looks.map((l) => {
              const t: TargetRef = { kind: 'look', id: l.id };
              return (
                <button key={l.id} className={`pick ${isActive(t) ? 'on' : ''}`} onClick={() => pick(t)} aria-pressed={isActive(t)}>
                  <span className="swatch" style={{ background: lookSwatch(l, snap.rooflines, ctx) }} />
                  <span className="name">{l.name}</span>
                </button>
              );
            })}
            {snap.playlists.map((p) => {
              const t: TargetRef = { kind: 'playlist', id: p.id };
              const first = snap.looks.find((l) => l.id === p.steps[0]?.lookId);
              return (
                <button key={p.id} className={`pick ${isActive(t) ? 'on' : ''}`} onClick={() => pick(t)} aria-pressed={isActive(t)}>
                  <span className="swatch" style={{ background: lookSwatch(first, snap.rooflines, ctx) }} />
                  <span className="name">{p.name}</span>
                  <span className="tag">Playlist</span>
                </button>
              );
            })}
            {snap.looks.length === 0 && <p className="hint">No looks yet.</p>}
            <Link to="/looks" style={{ padding: '12px 0', fontSize: 14 }}>
              Manage looks and palettes
            </Link>
          </div>
          <div className="stack">
            <label htmlFor="bri" className="label">
              Brightness
            </label>
            <input
              id="bri"
              type="range"
              min={1}
              max={100}
              value={bri}
              onChange={(e) => setBri(Number(e.target.value))}
              onPointerUp={() => act('POST', '/api/brightness', { percent: bri })}
              onKeyUp={() => act('POST', '/api/brightness', { percent: bri })}
            />
          </div>
          {snap.runtime.manual && (
            <button className="btn" onClick={() => act('POST', '/api/follow')}>
              Back to the schedule
            </button>
          )}
          <button className={`btn ${lightsOn ? '' : 'primary'}`} onClick={() => act('POST', '/api/power', { on: !lightsOn })}>
            {lightsOn ? 'Turn lights off' : 'Turn lights on'}
          </button>
        </div>
      </aside>
    </div>
  );
}
