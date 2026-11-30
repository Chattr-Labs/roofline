import { useEffect, useRef, useState } from 'react';
import { describeMatch, yearSpans, type DateMatch, type HolidayDate, type ScheduleRule, type Settings, type TargetRef } from '@roofline/shared';
import { useSnap, useStore } from '../store.tsx';
import { Dialog, Field, usePreviewCtx } from '../components/common.tsx';
import { lookSwatch } from '../lib/preview.ts';
import { formatHM, sunriseLabel } from '../lib/format.ts';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAYS = Array.from({ length: 31 }, (_, i) => i + 1);
const OFFSETS = Array.from({ length: 29 }, (_, i) => i - 14);

const targetKey = (t: TargetRef) => `${t.kind}:${t.id}`;
const parseTarget = (k: string): TargetRef => {
  const [kind, ...rest] = k.split(':');
  return { kind: kind === 'playlist' ? 'playlist' : 'look', id: rest.join(':') };
};
const slugify = (s: string) =>
  s
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

function offsetLabel(o: number) {
  if (o === 0) return 'On the day';
  if (o === 1) return 'Day after';
  if (o === -1) return 'Day before';
  return o > 0 ? `${o} days after` : `${-o} days before`;
}

function MonthDayPicker({ label, month, day, onChange }: { label: string; month: number; day: number; onChange: (m: number, d: number) => void }) {
  return (
    <div className="field">
      <span className="label">{label}</span>
      <div className="grid2">
        <select className="select" aria-label={`${label} month`} value={month} onChange={(e) => onChange(Number(e.target.value), day)}>
          {MONTHS.map((m, i) => (
            <option key={m} value={i + 1}>
              {m}
            </option>
          ))}
        </select>
        <select className="select" aria-label={`${label} day`} value={day} onChange={(e) => onChange(month, Number(e.target.value))}>
          {DAYS.map((d) => (
            <option key={d} value={d}>
              {d}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}

function HolidayPicker({ label, value, onChange }: { label: string; value: HolidayDate; onChange: (h: HolidayDate) => void }) {
  const offset = value.offset ?? 0;
  return (
    <div className="field">
      <span className="label">{label}</span>
      <div className="grid2">
        <select className="select" aria-label={`${label} offset`} value={offset} onChange={(e) => onChange({ ...value, offset: Number(e.target.value) })}>
          {OFFSETS.map((o) => (
            <option key={o} value={o}>
              {offsetLabel(o)}
            </option>
          ))}
        </select>
        <select
          className="select"
          aria-label={`${label} day`}
          value={value.kind}
          onChange={(e) => {
            const k = e.target.value as HolidayDate['kind'];
            onChange(k === 'fixed' ? { kind: 'fixed', month: 12, day: 25, offset } : { kind: k, offset });
          }}
        >
          <option value="thanksgiving-us">Thanksgiving (US)</option>
          <option value="easter">Easter</option>
          <option value="fixed">A date</option>
        </select>
      </div>
      {value.kind === 'fixed' && (
        <div className="grid2">
          <select className="select" aria-label={`${label} month`} value={value.month} onChange={(e) => onChange({ ...value, month: Number(e.target.value) })}>
            {MONTHS.map((m, i) => (
              <option key={m} value={i + 1}>
                {m}
              </option>
            ))}
          </select>
          <select className="select" aria-label={`${label} date`} value={value.day} onChange={(e) => onChange({ ...value, day: Number(e.target.value) })}>
            {DAYS.map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>
        </div>
      )}
    </div>
  );
}

type Draft = Omit<ScheduleRule, 'id' | 'priority'> & { id?: string; priority?: number };

function RuleDialog({ initial, onClose }: { initial: Draft; onClose: () => void }) {
  const snap = useSnap();
  const { act } = useStore();
  const [d, setD] = useState<Draft>(initial);
  const [triggerName, setTriggerName] = useState(initial.match.kind === 'trigger' ? initial.match.name.replace(/-/g, ' ') : 'game day');
  const m = d.match;
  const setMatch = (match: DateMatch) => setD({ ...d, match });

  const changeKind = (kind: DateMatch['kind']) => {
    if (kind === m.kind) return;
    if (kind === 'range') setMatch({ kind: 'range', from: { month: 12, day: 1 }, to: { month: 12, day: 31 } });
    else if (kind === 'holiday-range')
      setMatch({ kind: 'holiday-range', from: { kind: 'thanksgiving-us', offset: 1 }, to: { kind: 'fixed', month: 1, day: 1 } });
    else if (kind === 'trigger') setMatch({ kind: 'trigger', name: slugify(triggerName) || 'game-day' });
    else setMatch({ kind: 'always' });
  };

  const save = async () => {
    const match: DateMatch = m.kind === 'trigger' ? { kind: 'trigger', name: slugify(triggerName) || 'game-day' } : m;
    const res = await act('POST', '/api/rules', { ...d, match });
    if (res) onClose();
  };
  const remove = async () => {
    if (!d.id) return onClose();
    const res = await act('DELETE', `/api/rules/${d.id}`);
    if (res) onClose();
  };

  return (
    <Dialog title={d.id ? 'Edit dates' : 'Add dates'} onClose={onClose}>
      <Field label="Show">
        {(id) => (
          <select id={id} className="select" value={targetKey(d.target)} onChange={(e) => setD({ ...d, target: parseTarget(e.target.value) })}>
            <optgroup label="Looks">
              {snap.looks.map((l) => (
                <option key={l.id} value={`look:${l.id}`}>
                  {l.name}
                </option>
              ))}
            </optgroup>
            {snap.playlists.length > 0 && (
              <optgroup label="Playlists">
                {snap.playlists.map((p) => (
                  <option key={p.id} value={`playlist:${p.id}`}>
                    {p.name}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
        )}
      </Field>
      <Field label="When">
        {(id) => (
          <select id={id} className="select" value={m.kind} onChange={(e) => changeKind(e.target.value as DateMatch['kind'])}>
            <option value="range">Between two dates</option>
            <option value="holiday-range">Around a holiday</option>
            <option value="trigger">When Home Assistant says so</option>
            <option value="always">Every night</option>
          </select>
        )}
      </Field>
      {m.kind === 'range' && (
        <>
          <MonthDayPicker label="From" month={m.from.month} day={m.from.day} onChange={(month, day) => setMatch({ ...m, from: { month, day } })} />
          <MonthDayPicker label="To" month={m.to.month} day={m.to.day} onChange={(month, day) => setMatch({ ...m, to: { month, day } })} />
        </>
      )}
      {m.kind === 'holiday-range' && (
        <>
          <HolidayPicker label="From" value={m.from} onChange={(from) => setMatch({ ...m, from })} />
          <HolidayPicker label="To" value={m.to} onChange={(to) => setMatch({ ...m, to })} />
        </>
      )}
      {m.kind === 'trigger' && (
        <Field label="Name Home Assistant uses">
          {(id) => <input id={id} className="input" value={triggerName} onChange={(e) => setTriggerName(e.target.value)} placeholder="game day" />}
        </Field>
      )}
      {m.kind !== 'trigger' && <p className="hint">{describeMatch(m)}</p>}
      {m.kind === 'trigger' && <p className="hint">Home Assistant gets a switch called “{triggerName || 'game day'}”. While it is on, this wins.</p>}
      <div className="row">
        <label className="check" style={{ flex: 1 }}>
          <input type="checkbox" checked={d.enabled} onChange={(e) => setD({ ...d, enabled: e.target.checked })} />
          Active
        </label>
        <label className="row" style={{ gap: 10 }}>
          <span className="label">Color on the year strip</span>
          <input type="color" value={d.color.length === 7 ? d.color : '#F5B544'} onChange={(e) => setD({ ...d, color: e.target.value })} />
        </label>
      </div>
      <div className="row" style={{ gap: 10 }}>
        {d.id && (
          <button className="btn danger grow" onClick={remove}>
            Delete
          </button>
        )}
        <button className="btn primary grow" onClick={save} disabled={!d.target.id}>
          Save
        </button>
      </div>
    </Dialog>
  );
}

function FallbackDialog({ onClose }: { onClose: () => void }) {
  const snap = useSnap();
  const { act } = useStore();
  const [lookId, setLookId] = useState(snap.settings.fallbackLookId ?? '');
  return (
    <Dialog title="Every other night" onClose={onClose}>
      <p className="hint">On nights no dates match, show this look.</p>
      <Field label="Look">
        {(id) => (
          <select id={id} className="select" value={lookId} onChange={(e) => setLookId(e.target.value)}>
            <option value="">Nothing (first look in the list)</option>
            {snap.looks.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </select>
        )}
      </Field>
      <button
        className="btn primary"
        onClick={async () => {
          if (await act('PUT', '/api/settings', { fallbackLookId: lookId || null })) onClose();
        }}
      >
        Save
      </button>
    </Dialog>
  );
}

function TimeInput({ id, value, onCommit }: { id: string; value: string; onCommit: (v: string) => void }) {
  const [v, setV] = useState(value);
  const editing = useRef(false);
  // Do not let a snapshot overwrite what is being typed.
  useEffect(() => {
    if (!editing.current) setV(value);
  }, [value]);
  const timer = useRef<number | undefined>(undefined);
  const commit = (next: string) => {
    window.clearTimeout(timer.current);
    if (/^\d{2}:\d{2}$/.test(next) && next !== value) onCommit(next);
  };
  return (
    <input
      id={id}
      type="time"
      className="input"
      value={v}
      onFocus={() => (editing.current = true)}
      onChange={(e) => {
        const next = e.target.value;
        setV(next);
        // Save once typing settles (or on blur), not on every keystroke.
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => commit(next), 800);
      }}
      onBlur={() => {
        editing.current = false;
        commit(v);
      }}
    />
  );
}

export function Schedule() {
  const snap = useSnap();
  const { act } = useStore();
  const ctx = usePreviewCtx();
  const [editing, setEditing] = useState<Draft | null>(null);
  const [editFallback, setEditFallback] = useState(false);
  const s = snap.settings;
  const mqtt = snap.mqtt;
  const rules = [...snap.rules].sort((a, b) => a.priority - b.priority);
  const year = new Date().getFullYear();
  const fallbackLook = snap.looks.find((l) => l.id === s.fallbackLookId);
  const fallbackBg = fallbackLook ? lookSwatch(fallbackLook, snap.rooflines, ctx) : '#262D37';

  const targetName = (t: TargetRef) =>
    t.kind === 'look' ? (snap.looks.find((l) => l.id === t.id)?.name ?? 'Deleted look') : `${snap.playlists.find((p) => p.id === t.id)?.name ?? 'Deleted playlist'} (playlist)`;

  const move = (i: number, dir: -1 | 1) => {
    const ids = rules.map((r) => r.id);
    const j = i + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    void act('POST', '/api/rules/order', { ids });
  };

  const newDraft = (): Draft => ({
    target: snap.looks[0] ? { kind: 'look', id: snap.looks[0].id } : { kind: 'look', id: '' },
    match: { kind: 'range', from: { month: 12, day: 1 }, to: { month: 12, day: 31 } },
    enabled: true,
    color: '#F5B544',
  });

  // Strip: lowest priority drawn first so higher-priority dates sit on top.
  const stripSpans = [...rules]
    .reverse()
    .filter((r) => r.enabled)
    .flatMap((r) => yearSpans(r.match, year).filter((sp) => sp.end - sp.start < 1).map((sp) => ({ ...sp, color: r.color, id: r.id })));
  const stripLabel =
    `Year strip: ${fallbackLook?.name ?? 'nothing'} most nights` +
    rules
      .filter((r) => r.enabled && r.match.kind !== 'trigger' && r.match.kind !== 'always')
      .map((r) => `, ${targetName(r.target)} ${describeMatch(r.match)}`)
      .join('');

  const onValue = s.onTime.kind === 'time' ? 'time' : `sunset:${s.onTime.offsetMinutes}`;
  const sunsetOffsets = new Set([0, -30]);
  if (s.onTime.kind === 'sunset') sunsetOffsets.add(s.onTime.offsetMinutes);
  const sunriseOffsets = new Set([0, 15, 30, s.morning.sunriseOffsetMinutes]);
  const setMorning = (patch: Partial<Settings['morning']>) => act('PUT', '/api/settings', { morning: { ...s.morning, ...patch } });

  return (
    <div className="page">
      <main style={{ gap: 20 }}>
        <div className="row between">
          <h1>Schedule</h1>
          <button className="btn sm primary" onClick={() => setEditing(newDraft())} disabled={snap.looks.length === 0}>
            Add dates
          </button>
        </div>
        <div className="stack">
          <span className="label">This year</span>
          <div className="yearstrip" role="img" aria-label={stripLabel} style={{ background: fallbackBg }}>
            {stripSpans.map((sp, i) => (
              <span key={`${sp.id}-${i}`} style={{ left: `${sp.start * 100}%`, width: `${Math.max(0.4, (sp.end - sp.start) * 100)}%`, background: sp.color }} />
            ))}
          </div>
          <div className="months">
            {MONTHS_SHORT.map((m) => (
              <span key={m}>{m}</span>
            ))}
          </div>
        </div>
        <div className="list">
          {rules.map((r, i) => {
            const trigger = r.match.kind === 'trigger' ? r.match.name : null;
            const triggerOn = trigger ? snap.runtime.triggers.includes(trigger) : false;
            return (
              <div key={r.id} className="row" style={{ padding: '6px 8px 6px 0', gap: 4, opacity: r.enabled ? 1 : 0.55 }}>
                <button className="list-row" style={{ flex: '1 1 260px', padding: '10px 16px' }} onClick={() => setEditing(r)}>
                  <span style={{ flex: 'none', width: 14, height: 14, borderRadius: 4, background: r.color }} />
                  <span style={{ flex: '1 1 200px', fontWeight: 600 }}>{targetName(r.target)}</span>
                  <span className="muted">
                    {describeMatch(r.match)}
                    {!r.enabled && ' · paused'}
                  </span>
                  {snap.schedule.ruleId === r.id && <span className="badge">Showing now</span>}
                </button>
                {trigger && (
                  <button
                    className={`chip ${triggerOn ? 'on' : ''}`}
                    aria-pressed={triggerOn}
                    onClick={() => act('POST', '/api/trigger', { name: trigger, on: !triggerOn })}
                    title="Switch this on or off by hand (Home Assistant normally does this)"
                  >
                    {triggerOn ? 'On' : 'Off'}
                  </button>
                )}
                <button className="icon-btn" aria-label={`Move ${targetName(r.target)} up`} disabled={i === 0} onClick={() => move(i, -1)}>
                  ↑
                </button>
                <button className="icon-btn" aria-label={`Move ${targetName(r.target)} down`} disabled={i === rules.length - 1} onClick={() => move(i, 1)}>
                  ↓
                </button>
              </div>
            );
          })}
          <button className="list-row" style={{ padding: 16 }} onClick={() => setEditFallback(true)}>
            <span style={{ flex: 'none', width: 14, height: 14, borderRadius: 4, background: fallbackBg }} />
            <span style={{ flex: '1 1 200px', fontWeight: 600 }}>{fallbackLook?.name ?? 'Nothing chosen'}</span>
            <span className="muted">Every other night</span>
            {snap.schedule.ruleId === null && fallbackLook && <span className="badge">Showing now</span>}
          </button>
        </div>
        <p className="hint">Dates higher in the list win. Picking a look by hand holds until the lights next turn off, then the schedule takes over again.</p>
      </main>
      <aside>
        <section className="panel" style={{ gap: 14 }}>
          <h2 style={{ fontSize: 18 }}>On and off</h2>
          {s.powerOwner === 'home-assistant' && <p className="hint">Home Assistant turns the lights on and off. These times are not used.</p>}
          <Field label="Turn on">
            {(id) => (
              <select
                id={id}
                className="select"
                value={onValue}
                onChange={(e) => {
                  const v = e.target.value;
                  if (v === 'time') void act('PUT', '/api/settings', { onTime: { kind: 'time', at: s.onTime.kind === 'time' ? s.onTime.at : '17:00' } });
                  else void act('PUT', '/api/settings', { onTime: { kind: 'sunset', offsetMinutes: Number(v.split(':')[1]) } });
                }}
              >
                {[...sunsetOffsets]
                  .sort((a, b) => a - b)
                  .map((o) => (
                    <option key={o} value={`sunset:${o}`}>
                      {o === 0 ? 'At sunset' : o < 0 ? `${-o} minutes before sunset` : `${o} minutes after sunset`}
                    </option>
                  ))}
                <option value="time">At a set time</option>
              </select>
            )}
          </Field>
          {s.onTime.kind === 'time' && (
            <Field label="Turn on at">{(id) => <TimeInput id={id} value={s.onTime.kind === 'time' ? s.onTime.at : '17:00'} onCommit={(at) => act('PUT', '/api/settings', { onTime: { kind: 'time', at } })} />}</Field>
          )}
          <Field label="Turn off">{(id) => <TimeInput id={id} value={s.offTime} onCommit={(offTime) => act('PUT', '/api/settings', { offTime })} />}</Field>
          <Field label="Turn off, Friday and Saturday">
            {(id) => <TimeInput id={id} value={s.offTimeWeekend ?? s.offTime} onCommit={(offTimeWeekend) => act('PUT', '/api/settings', { offTimeWeekend })} />}
          </Field>
          <label className="check">
            <input type="checkbox" checked={s.morning.enabled} onChange={(e) => setMorning({ enabled: e.target.checked })} />
            Also turn on in the morning
          </label>
          {s.morning.enabled && (
            <>
              <Field label="Morning, turn on at">{(id) => <TimeInput id={id} value={s.morning.on} onCommit={(on) => setMorning({ on })} />}</Field>
              <Field label="Morning, turn off">
                {(id) => (
                  <select id={id} className="select" value={s.morning.sunriseOffsetMinutes} onChange={(e) => void setMorning({ sunriseOffsetMinutes: Number(e.target.value) })}>
                    {[...sunriseOffsets]
                      .sort((a, b) => a - b)
                      .map((o) => (
                        <option key={o} value={o}>
                          {sunriseLabel(o).replace(/^./, (c) => c.toUpperCase())}
                        </option>
                      ))}
                  </select>
                )}
              </Field>
              <p className="hint">On mornings when that comes before {formatHM(s.morning.on)}, the lights stay off.</p>
            </>
          )}
        </section>
        <section className="panel" style={{ gap: 12 }}>
          <h2 style={{ fontSize: 18 }}>Home Assistant</h2>
          <span className="muted" style={{ fontSize: 14, display: 'flex', alignItems: 'baseline', gap: 8, lineHeight: 1.4 }}>
            <span className="dot" style={{ background: mqtt?.connected ? '#5BD68A' : mqtt?.configured ? '#FF6B6B' : '#9AA3AF' }} />
            {mqtt?.connected ? 'Connected' : mqtt?.configured ? 'Cannot reach the MQTT broker' : 'Not connected. Set MQTT_URL to connect Roofline to your MQTT broker.'}
          </span>
          <label className="check" style={{ alignItems: 'flex-start' }}>
            <input
              type="checkbox"
              style={{ marginTop: 2 }}
              checked={s.powerOwner === 'home-assistant'}
              onChange={(e) => act('PUT', '/api/settings', { powerOwner: e.target.checked ? 'home-assistant' : 'app' })}
            />
            Let Home Assistant automations turn the lights on and off instead
          </label>
          <p className="hint">Home Assistant sees one light for the house and one for each roofline, a list of your looks by name, and a switch to pause the schedule.</p>
        </section>
      </aside>
      {editing && <RuleDialog initial={editing} onClose={() => setEditing(null)} />}
      {editFallback && <FallbackDialog onClose={() => setEditFallback(false)} />}
    </div>
  );
}
