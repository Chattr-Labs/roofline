import { useEffect, useState } from 'react';
import { bandedStops, cssColor, fromHex, paletteCss, toHex, type Palette, type PaletteStop, type RGB } from '@roofline/shared';
import { useStore } from '../store.tsx';
import { Dialog, Field } from './common.tsx';

/** Hex text field you can type into: commits when the text is a full colour. */
export function HexInput({ value, onChange }: { value: RGB; onChange: (c: RGB) => void }) {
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

export function ColorInput({ value, onChange, id, label = 'Color' }: { value: RGB; onChange: (c: RGB) => void; id?: string; label?: string }) {
  return <input id={id} type="color" value={cssColor(value)} onChange={(e) => onChange(fromHex(e.target.value))} aria-label={label} />;
}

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

/** Create or edit a named palette. `onSaved` gets the saved palette (e.g. to pick it in a look). */
export function PaletteEditor({ palette, onClose, onSaved }: { palette: Palette | null; onClose: () => void; onSaved?: (p: Palette) => void }) {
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
      const r = await call<{ palette: Palette }>('POST', '/api/palettes', { id: palette?.id, name, stops });
      onSaved?.(r.palette);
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
      <p className="hint">
        {onSaved ? 'Saving uploads the palette to the controller and picks it for this look.' : "Saving uploads the palette to the controller under this name. WLED's own palettes stay hidden unless you star them."}
      </p>
      <div className="row" style={{ gap: 10 }}>
        {palette && (
          <button className="btn grow danger" onClick={remove}>
            Delete
          </button>
        )}
        <button className="btn grow primary" onClick={save}>
          {onSaved && !palette ? 'Save palette and use it' : 'Save palette'}
        </button>
      </div>
    </Dialog>
  );
}
