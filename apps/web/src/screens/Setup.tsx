import { useEffect, useRef, useState } from 'react';
import type { Roofline, Settings } from '@roofline/shared';
import { useSnap, useStore } from '../store.tsx';
import { Field } from '../components/common.tsx';
import { useAuth } from '../auth.tsx';
import { ROOFLINE_MAP_COLORS } from '../components/House.tsx';

export function Setup() {
  const snap = useSnap();
  const { act } = useStore();
  const c = snap.controller;
  const ledCount = c.ledCount ?? 0;
  const [rows, setRows] = useState<Roofline[]>(() => [...snap.rooflines].sort((a, b) => a.order - b.order));
  const key = JSON.stringify(snap.rooflines);
  useEffect(() => setRows([...snap.rooflines].sort((a, b) => a.order - b.order)), [key]);
  const dirty = JSON.stringify(rows.map((r, i) => ({ ...r, order: i }))) !== JSON.stringify([...snap.rooflines].sort((a, b) => a.order - b.order));

  const set = (i: number, patch: Partial<Roofline>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const move = (i: number, d: number) => {
    const next = [...rows];
    [next[i], next[i + d]] = [next[i + d], next[i]];
    setRows(next);
  };
  const add = () => {
    const end = Math.max(0, ...rows.map((r) => r.start + r.count));
    setRows([...rows, { id: '', name: `Roofline ${rows.length + 1}`, start: end, count: Math.max(1, ledCount - end), order: rows.length }]);
  };
  const problems: string[] = [];
  const sorted = [...rows].sort((a, b) => a.start - b.start);
  for (let i = 1; i < sorted.length; i++) if (sorted[i].start < sorted[i - 1].start + sorted[i - 1].count) problems.push(`${sorted[i - 1].name} and ${sorted[i].name} overlap.`);
  for (const r of rows) if (ledCount && r.start + r.count > ledCount) problems.push(`${r.name} goes past the last LED (${ledCount}).`);
  const covered = rows.reduce((a, r) => a + r.count, 0);

  return (
    <div className="page">
      <main>
        <h1>Setup</h1>
        <section className="panel">
          <h3>Rooflines</h3>
          <p className="hint">
            Each roofline is a run of LEDs on the controller. Roofline sends them to WLED as segments on every change and never trusts the segments it finds there. The first one is shown first everywhere.
          </p>
          {ledCount > 0 && (
            <div className="stack" style={{ gap: 4 }}>
              <div style={{ position: 'relative', height: 18, borderRadius: 6, background: 'var(--bg)', overflow: 'hidden' }} role="img" aria-label="Which LEDs each roofline uses">
                {rows.map((r, i) => (
                  <span
                    key={i}
                    style={{ position: 'absolute', top: 0, bottom: 0, left: `${(r.start / ledCount) * 100}%`, width: `${(r.count / ledCount) * 100}%`, background: ROOFLINE_MAP_COLORS[i % ROOFLINE_MAP_COLORS.length], opacity: 0.85 }}
                  />
                ))}
              </div>
              <span className="label">
                {covered} of {ledCount} LEDs used
              </span>
            </div>
          )}
          {rows.map((r, i) => (
            <div key={i} className="row" style={{ gap: 10, alignItems: 'flex-end' }}>
              <span className="dot" style={{ width: 12, height: 12, marginBottom: 16, background: ROOFLINE_MAP_COLORS[i % ROOFLINE_MAP_COLORS.length] }} />
              <div style={{ flex: '2 1 160px' }}>
                <Field label="Name">{(id) => <input id={id} className="input" value={r.name} onChange={(e) => set(i, { name: e.target.value })} />}</Field>
              </div>
              <div style={{ flex: '1 1 90px' }}>
                <Field label="First LED">{(id) => <input id={id} className="input" type="number" min={0} value={r.start} onChange={(e) => set(i, { start: Number(e.target.value) })} />}</Field>
              </div>
              <div style={{ flex: '1 1 90px' }}>
                <Field label="Number of LEDs">{(id) => <input id={id} className="input" type="number" min={1} value={r.count} onChange={(e) => set(i, { count: Number(e.target.value) })} />}</Field>
              </div>
              <button className="icon-btn" disabled={i === 0} onClick={() => move(i, -1)} aria-label={`Show ${r.name} earlier`}>
                ↑
              </button>
              <button className="icon-btn" disabled={i === rows.length - 1} onClick={() => move(i, 1)} aria-label={`Show ${r.name} later`}>
                ↓
              </button>
              <button className="icon-btn" disabled={rows.length <= 1} onClick={() => setRows(rows.filter((_, j) => j !== i))} aria-label={`Remove ${r.name}`}>
                ✕
              </button>
            </div>
          ))}
          {problems.map((p) => (
            <div key={p} className="banner">
              <div className="grow">{p}</div>
            </div>
          ))}
          <div className="row" style={{ gap: 10 }}>
            <button className="btn sm dashed" onClick={add}>
              Add roofline
            </button>
            <span style={{ flex: 1 }} />
            {dirty && <span className="hint">Unsaved changes</span>}
            <button className="btn sm primary" disabled={!dirty || problems.length > 0} onClick={() => act('PUT', '/api/rooflines', { rooflines: rows })}>
              Save rooflines
            </button>
          </div>
        </section>
        <SettingsPanel settings={snap.settings} />
      </main>
      <aside>
        <section className="panel">
          <h3>Controller</h3>
          <div className="row">
            <span className="dot" style={{ background: c.online ? 'var(--ok)' : 'var(--danger)' }} />
            <span>{c.online ? 'Online' : 'Offline'}</span>
            {c.mock && <span className="badge">Mock controller</span>}
          </div>
          <dl style={{ margin: 0, display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '6px 16px', fontSize: 14 }}>
            <dt className="muted">Address</dt>
            <dd style={{ margin: 0 }}>{c.host}</dd>
            <dt className="muted">WLED version</dt>
            <dd style={{ margin: 0 }}>{c.version ?? 'unknown'}</dd>
            <dt className="muted">LEDs</dt>
            <dd style={{ margin: 0 }}>
              {c.ledCount ?? '?'} {c.rgbw ? 'RGBW' : 'RGB'}
            </dd>
            <dt className="muted">Last seen</dt>
            <dd style={{ margin: 0 }}>{c.lastSeen ? new Date(c.lastSeen).toLocaleString() : 'never'}</dd>
          </dl>
          {c.error && !c.online && <p className="hint" style={{ color: 'var(--danger-text)' }}>{c.error}</p>}
          <p className="hint">The controller address comes from the WLED_HOST setting when the server starts. Give the controller a fixed IP address on your network.</p>
        </section>
        <section className="panel">
          <h3>Home Assistant</h3>
          <div className="row">
            <span className="dot" style={{ background: snap.mqtt.connected ? 'var(--ok)' : snap.mqtt.configured ? 'var(--danger)' : 'var(--border-strong)' }} />
            <span className="muted">{snap.mqtt.connected ? 'Connected to the MQTT broker' : snap.mqtt.configured ? 'Cannot reach the MQTT broker' : 'Not connected'}</span>
          </div>
          <p className="hint">Set MQTT_URL (for example mqtt://user:password@homeassistant.local:1883) and Home Assistant finds Roofline by itself: one light for the house and one per roofline, a list of looks, a switch to follow the schedule, and the current look.</p>
        </section>
        <PasswordPanel />
      </aside>
    </div>
  );
}

function SettingsPanel({ settings }: { settings: Settings }) {
  const { act, showError } = useStore();
  const [s, setS] = useState(settings);
  const key = JSON.stringify(settings);
  const base = useRef(key);
  // Adopt new server settings only when nothing here is unsaved.
  useEffect(() => {
    setS((cur) => (JSON.stringify(cur) === base.current ? settings : cur));
    base.current = key;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const dirty = JSON.stringify(s) !== key;
  const locate = () => {
    if (!navigator.geolocation) return showError('This browser cannot share its location');
    navigator.geolocation.getCurrentPosition(
      (p) => setS({ ...s, latitude: Math.round(p.coords.latitude * 100) / 100, longitude: Math.round(p.coords.longitude * 100) / 100, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }),
      (e) => showError(`Location unavailable: ${e.message}`),
    );
  };
  return (
    <section className="panel">
      <h3>Location and limits</h3>
      <p className="hint">Sunset times come from the location. It stays on this server.</p>
      <div className="row" style={{ gap: 10, alignItems: 'flex-end' }}>
        <div style={{ flex: '1 1 120px' }}>
          <Field label="Latitude">{(id) => <input id={id} className="input" type="number" step="0.01" value={s.latitude} onChange={(e) => setS({ ...s, latitude: Number(e.target.value) })} />}</Field>
        </div>
        <div style={{ flex: '1 1 120px' }}>
          <Field label="Longitude">{(id) => <input id={id} className="input" type="number" step="0.01" value={s.longitude} onChange={(e) => setS({ ...s, longitude: Number(e.target.value) })} />}</Field>
        </div>
        <div style={{ flex: '2 1 200px' }}>
          <Field label="Time zone">{(id) => <input id={id} className="input" value={s.timeZone} onChange={(e) => setS({ ...s, timeZone: e.target.value })} />}</Field>
        </div>
        <button className="btn sm" onClick={locate}>
          Use this device's location
        </button>
      </div>
      <div className="row" style={{ gap: 10 }}>
        <div style={{ flex: '1 1 200px' }}>
          <Field label={`Brightness limit: ${Math.round((s.brightnessCap / 255) * 100)}%`}>
            {(id) => <input id={id} type="range" min={10} max={255} value={s.brightnessCap} onChange={(e) => setS({ ...s, brightnessCap: Number(e.target.value) })} />}
          </Field>
        </div>
        <div style={{ flex: '1 1 200px' }}>
          <Field label={`Fade between looks: ${s.transition.toFixed(1)} s`}>
            {(id) => <input id={id} type="range" min={0} max={5} step={0.1} value={s.transition} onChange={(e) => setS({ ...s, transition: Number(e.target.value) })} />}
          </Field>
        </div>
        <div style={{ flex: '1 1 200px' }}>
          <Field label={`Scan brightness: ${Math.round((s.scanBrightness / 255) * 100)}%`}>
            {(id) => <input id={id} type="range" min={5} max={128} value={s.scanBrightness} onChange={(e) => setS({ ...s, scanBrightness: Number(e.target.value) })} />}
          </Field>
        </div>
      </div>
      <p className="hint">The brightness limit caps every look, the scan and tests. Full white on hundreds of LEDs draws a lot of current.</p>
      <div className="row" style={{ justifyContent: 'flex-end', gap: 10 }}>
        {dirty && <span className="hint">Unsaved changes</span>}
        <button className="btn sm primary" disabled={!dirty} onClick={() => act('PUT', '/api/settings', s)}>
          Save
        </button>
      </div>
    </section>
  );
}

function PasswordPanel() {
  const { required, signOut } = useAuth();
  return (
    <section className="panel">
      <h3>Password</h3>
      {required ? (
        <>
          <p className="hint">This Roofline asks for a password (ROOFLINE_PASSWORD). Each device stays signed in for a year, or until the password changes.</p>
          <button className="btn sm" style={{ alignSelf: 'flex-start' }} onClick={signOut}>
            Sign out on this device
          </button>
        </>
      ) : (
        <p className="hint">Anyone who can reach this page can use it. To ask for a password, set ROOFLINE_PASSWORD when starting the server.</p>
      )}
    </section>
  );
}
