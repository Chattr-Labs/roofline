// Public effect gallery: every WLED effect, running WLED's own code (compiled to
// WebAssembly) in the browser, in colors and palettes you pick. No server, no lights.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { bandedStops, cssColor, fromHex, paletteCss, sampleHousePositions, toHex, toWledPaletteFile, type EffectMeta, type MapPoint, type PaletteStop, type RGB, type Roofline, type WledSegmentOut } from '@roofline/shared';
import { createFxEngine, type FxEngine } from '@roofline/fx-wasm';
import { House } from '../components/House.tsx';
import palNames from '../../../../packages/mock-wled/fixtures/wled-16.0.1/pal.json';
import palColors from '../../../../packages/mock-wled/fixtures/wled-16.0.1/palx-all.json';

const WLED_VERSION = '16.0.1';
const CARD_LEDS = 48;
const PAGE = 30; // WLED allows 32 segments: 2 for the house, 30 cards
const REPO_URL = 'https://github.com/rschuetzler/roofline';

// A sample house with two rooflines, like the one Roofline was built for.
const LOWER = 442;
const UPPER = 387;
const HOUSE_LEDS = LOWER + UPPER;

const ROOFLINES: Roofline[] = [
  { id: 'upper', name: 'Upper', start: LOWER, count: UPPER, order: 0 },
  { id: 'lower', name: 'Lower', start: 0, count: LOWER, order: 1 },
];
const HOUSE_POINTS: MapPoint[] = sampleHousePositions([LOWER, UPPER], 2, 1).map((p, i) => ({ index: i, x: p.x / 2, y: p.y, estimated: false }));

interface ColorPreset {
  name: string;
  colors: [RGB, RGB, RGB];
}
const PRESETS: ColorPreset[] = [
  { name: 'Candy cane', colors: [[255, 30, 20], [255, 255, 255], [0, 0, 0]] },
  { name: 'Warm white', colors: [[255, 170, 90], [40, 20, 5], [0, 0, 0]] },
  { name: 'Blue and white', colors: [[0, 61, 165], [255, 255, 255], [0, 0, 0]] },
  { name: 'Halloween', colors: [[255, 90, 0], [120, 0, 200], [40, 255, 20]] },
  { name: 'Red, white and blue', colors: [[255, 30, 20], [255, 255, 255], [30, 70, 255]] },
  { name: 'Christmas', colors: [[255, 0, 0], [0, 200, 40], [255, 170, 60]] },
];

/** Named palettes uploaded as WLED custom palettes (palette0..3 = ids 200..197). */
const CUSTOM_PALETTES: Array<{ name: string; stops: PaletteStop[] }> = [
  { name: 'Candy cane', stops: bandedStops([[255, 30, 20], [255, 255, 255]]) },
  { name: 'Blue and white', stops: bandedStops([[0, 61, 165], [255, 255, 255]]) },
  { name: 'Harvest', stops: bandedStops([[255, 138, 31], [255, 195, 77], [229, 72, 46]]) },
  { name: 'Red, white and blue', stops: bandedStops([[255, 30, 20], [255, 255, 255], [30, 70, 255]]) },
];

const FAV_KEY = 'roofline-gallery-favorites';
function loadFavs(): number[] {
  try {
    const v = JSON.parse(localStorage.getItem(FAV_KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((n) => Number.isInteger(n)) : [];
  } catch {
    return [];
  }
}

const CATEGORIES: Record<string, (e: EffectMeta) => boolean> = {
  Popular: (e) => [0, 2, 3, 9, 12, 13, 15, 17, 20, 28, 37, 42, 49, 52, 54, 63, 65, 66, 74, 76, 80, 87, 88, 90, 106, 110].includes(e.id),
  Calm: (e) => [0, 2, 12, 39, 63, 65, 67, 75, 92, 101, 110, 115].includes(e.id),
  Moving: (e) => [3, 6, 10, 13, 15, 28, 30, 37, 41, 50, 52, 54, 60, 76, 77, 95, 98].includes(e.id),
  Sparkly: (e) => [17, 20, 21, 22, 49, 51, 74, 80, 81, 87, 88, 103, 106].includes(e.id),
  'Sound reactive': (e) => /[vf]/.test(e.flags),
  All: () => true,
};

function builtinStops(id: number, colors: [RGB, RGB, RGB]): PaletteStop[] | null {
  if (id >= 197 && id <= 200) return CUSTOM_PALETTES[200 - id]?.stops ?? null;
  if (id === 5) return bandedStops(colors.filter((c, i) => i === 0 || c[0] + c[1] + c[2] > 0));
  if (id === 3) return bandedStops([colors[0], colors[1]]);
  if (id === 2) return [{ pos: 0, color: colors[0] }, { pos: 255, color: colors[0] }];
  if (id === 4) return [{ pos: 0, color: colors[2] }, { pos: 128, color: colors[1] }, { pos: 255, color: colors[0] }];
  const raw = (palColors as Record<string, unknown>)[String(id)];
  if (Array.isArray(raw) && Array.isArray(raw[0])) return (raw as number[][]).map(([pos, r, g, b]) => ({ pos, color: [r, g, b] }));
  return null;
}

interface Settings {
  colors: [RGB, RGB, RGB];
  pal: number;
}

function readHash(): Partial<Settings> & { fx?: number } {
  const p = new URLSearchParams(location.hash.slice(1));
  const out: Partial<Settings> & { fx?: number } = {};
  const c = p.get('c')?.split('-');
  if (c?.length === 3 && c.every((x) => /^[0-9a-f]{6}$/i.test(x))) out.colors = c.map(fromHex) as [RGB, RGB, RGB];
  if (p.has('pal')) out.pal = Number(p.get('pal'));
  if (p.has('fx')) out.fx = Number(p.get('fx'));
  return out;
}

function segment(id: number, start: number, len: number, fx: number, s: Settings, sliders: Partial<WledSegmentOut> = {}): WledSegmentOut {
  return {
    id,
    start,
    stop: start + len,
    grp: 1,
    spc: 0,
    of: 0,
    on: true,
    frz: false,
    bri: 255,
    fx,
    sx: 128,
    ix: 128,
    c1: 128,
    c2: 128,
    c3: 16,
    o1: false,
    o2: false,
    o3: false,
    pal: s.pal,
    col: s.colors,
    sel: true,
    rev: false,
    mi: false,
    set: 0,
    si: 0,
    m12: 0,
    bm: 0,
    n: '',
    ...sliders,
  };
}

/** Effect defaults as the slider values a card starts with. */
function defaultsFor(e: EffectMeta | undefined): Partial<WledSegmentOut> {
  const d = e?.defaults ?? {};
  return { sx: d.sx ?? 128, ix: d.ix ?? 128, c1: d.c1 ?? 128, c2: d.c2 ?? 128, c3: d.c3 ?? 16, o1: !!d.o1, o2: !!d.o2, o3: !!d.o3 };
}

export function Gallery() {
  const initial = useMemo(readHash, []);
  const [engine, setEngine] = useState<FxEngine | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [settings, setSettings] = useState<Settings>({ colors: initial.colors ?? PRESETS[0].colors, pal: initial.pal ?? 5 });
  const [favs, setFavs] = useState<number[]>(loadFavs);
  const [category, setCategory] = useState(() => (loadFavs().length ? 'Favorites' : 'Popular'));
  const toggleFav = (id: number) => {
    const next = favs.includes(id) ? favs.filter((x) => x !== id) : [...favs, id];
    setFavs(next);
    localStorage.setItem(FAV_KEY, JSON.stringify(next));
  };
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<number>(initial.fx ?? 28);
  const [sliders, setSliders] = useState<Partial<WledSegmentOut>>({});
  const [copied, setCopied] = useState(false);
  const canvases = useRef(new Map<number, HTMLCanvasElement>());
  const frameRef = useRef<Uint8Array | null>(null);
  const totalLeds = HOUSE_LEDS + PAGE * CARD_LEDS;

  useEffect(() => {
    createFxEngine(totalLeds)
      .then((e) => {
        e.setCustomPalettes(Object.fromEntries(CUSTOM_PALETTES.map((p, i) => [i, toWledPaletteFile(p)])));
        setEngine(e);
      })
      .catch((e: Error) => setError(e.message));
  }, [totalLeds]);

  const effects = useMemo(() => (engine ? engine.effects().filter((e) => !e.hidden && !(e.flags.includes('2') && !e.flags.includes('1'))) : []), [engine]);
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const match = (e: EffectMeta) => (category === 'Favorites' ? favs.includes(e.id) : CATEGORIES[category](e));
    const list = effects.filter((e) => (q ? e.name.toLowerCase().includes(q) : match(e)));
    // Starred effects always come first.
    const rank = new Map(favs.map((id, i) => [id, i]));
    return list.sort((a, b) => (rank.get(a.id) ?? 1e6 + a.id) - (rank.get(b.id) ?? 1e6 + b.id));
  }, [effects, category, query, favs]);
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE));
  const shown = useMemo(() => filtered.slice(page * PAGE, page * PAGE + PAGE), [filtered, page]);
  const meta = engine?.effects()[selected];
  useEffect(() => setPage(0), [category, query]);
  useEffect(() => setSliders(defaultsFor(meta)), [meta]);

  // Configure the strip: two house segments for the selected effect, one per visible card.
  useEffect(() => {
    if (!engine) return;
    const segs: WledSegmentOut[] = [segment(0, 0, LOWER, selected, settings, sliders), segment(1, LOWER, UPPER, selected, settings, sliders)];
    shown.forEach((e, i) => segs.push(segment(i + 2, HOUSE_LEDS + i * CARD_LEDS, CARD_LEDS, e.id, settings, defaultsFor(e))));
    engine.setState({ seg: segs });
  }, [engine, shown, selected, settings, sliders]);

  // Keep the URL shareable.
  useEffect(() => {
    const c = settings.colors.map(toHex).join('-');
    history.replaceState(null, '', `#fx=${selected}&pal=${settings.pal}&c=${c}`);
  }, [settings, selected]);

  // One animation loop renders every segment, then paints the card strips.
  const shownRef = useRef(shown);
  shownRef.current = shown;
  useEffect(() => {
    if (!engine) return;
    let raf = 0;
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      const f = engine.tick(now);
      frameRef.current = f;
      shownRef.current.forEach((e, i) => {
        const c = canvases.current.get(e.id);
        if (!c) return;
        const g = c.getContext('2d')!;
        const w = c.width / CARD_LEDS;
        const base = (HOUSE_LEDS + i * CARD_LEDS) * 3;
        for (let k = 0; k < CARD_LEDS; k++) {
          const p = base + k * 3;
          g.fillStyle = `rgb(${f[p]},${f[p + 1]},${f[p + 2]})`;
          g.fillRect(Math.floor(k * w), 0, Math.ceil(w), c.height);
        }
      });
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [engine]);

  const houseSource = useCallback(() => frameRef.current, []);
  const palStops = builtinStops(settings.pal, settings.colors);
  const setColor = (i: number, c: RGB) => setSettings((s) => ({ ...s, colors: s.colors.map((x, j) => (j === i ? c : x)) as [RGB, RGB, RGB] }));
  const usesPalette = meta?.usesPalette !== false;
  const colorLabels = meta?.colors ?? ['Foreground', 'Background', 'Third color'];

  const apiJson = JSON.stringify({ seg: { fx: selected, sx: sliders.sx, ix: sliders.ix, c1: sliders.c1, c2: sliders.c2, c3: sliders.c3, o1: sliders.o1, o2: sliders.o2, o3: sliders.o3, pal: settings.pal, col: settings.colors } });
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(apiJson);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard unavailable */
    }
  };

  return (
    <>
      <nav className="nav">
        <span className="brand">Roofline</span>
        <span className="muted">Effect gallery</span>
        <span className="nav-status">Runs WLED {WLED_VERSION}'s own effect code in your browser</span>
        <a href={REPO_URL} style={{ fontSize: 13, fontWeight: 500 }}>Roofline on GitHub</a>
      </nav>
      <div className="page gallery-page">
        <main style={{ gap: 18 }}>
          <div className="stack" style={{ gap: 6 }}>
            <h1>Every WLED effect, in your colors</h1>
            <p className="hint" style={{ fontSize: 14, maxWidth: 760 }}>
              These previews run the real effect code from WLED {WLED_VERSION}, compiled to WebAssembly, so they move the way your lights will. Pick colors and a palette, then tap an effect to see it on a house. Nothing here talks to any lights.
            </p>
          </div>
          <div className="row between" style={{ gap: 12 }}>
            <div className="row">
              {[...(favs.length ? ['Favorites'] : []), ...Object.keys(CATEGORIES)].map((c) => (
                <button key={c} className={`chip solid ${category === c && !query ? 'on' : ''}`} onClick={() => { setCategory(c); setQuery(''); }}>
                  {c}
                </button>
              ))}
            </div>
            <div className="field">
              <label htmlFor="q" className="label">
                Search {effects.length} effects
              </label>
              <input id="q" type="search" className="input on-panel" style={{ width: 240, maxWidth: '100%' }} value={query} onChange={(e) => setQuery(e.target.value)} />
            </div>
          </div>
          {error && <div className="banner"><div className="grow">Could not start the effect engine: {error}</div></div>}
          {!engine && !error && <p className="hint">Loading WLED…</p>}
          <div className="fx-grid">
            {shown.map((e) => (
              <div key={e.id} className={`look-card ${e.id === selected ? 'on' : ''}`} style={{ position: 'relative', padding: 0 }}>
                <button onClick={() => setSelected(e.id)} aria-pressed={e.id === selected} style={{ all: 'unset', cursor: 'pointer', padding: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <canvas
                    className="fx-strip"
                    width={240}
                    height={18}
                    ref={(c) => {
                      if (c) canvases.current.set(e.id, c);
                      else canvases.current.delete(e.id);
                    }}
                    aria-hidden="true"
                  />
                  <span className="strong" style={{ paddingRight: 34 }}>{e.name}</span>
                </button>
                <button
                  onClick={() => toggleFav(e.id)}
                  aria-label={favs.includes(e.id) ? `Remove ${e.name} from favorites` : `Add ${e.name} to favorites`}
                  aria-pressed={favs.includes(e.id)}
                  style={{ position: 'absolute', right: 4, bottom: 2, width: 44, height: 44, border: 0, background: 'transparent', color: favs.includes(e.id) ? 'var(--accent)' : 'var(--faint)', fontSize: 20, cursor: 'pointer' }}
                >
                  {favs.includes(e.id) ? '★' : '☆'}
                </button>
              </div>
            ))}
          </div>
          {engine && filtered.length === 0 && <p className="hint">No effects match.</p>}
          {pages > 1 && (
            <div className="row" style={{ gap: 10 }}>
              <button className="btn sm" disabled={page === 0} onClick={() => setPage(page - 1)}>
                Previous
              </button>
              <span className="muted">
                Page {page + 1} of {pages}
              </span>
              <button className="btn sm" disabled={page >= pages - 1} onClick={() => setPage(page + 1)}>
                Next
              </button>
            </div>
          )}
          <p className="hint">
            Star the effects you use; they stay at the top on this device. Effects marked sound reactive use WLED's simulated sound here. 2D matrix effects are left out. <a href={REPO_URL}>Roofline</a> is a self-hosted companion app for WLED and is not an official WLED project; WLED is licensed under the EUPL.
          </p>
        </main>
        <aside>
          <div className="panel">
            <div className="row between" style={{ alignItems: 'baseline' }}>
              <h2 style={{ fontSize: 20 }}>{meta?.name ?? 'Effect'}</h2>
              <span className="label">On a house</span>
            </div>
            <House source={houseSource} rooflines={ROOFLINES} ledCount={HOUSE_LEDS} points={HOUSE_POINTS} silhouette sparse ariaLabel={`${meta?.name ?? 'Effect'} on a house`} />
            <div className="stack">
              <span className="label">Colors</span>
              <div className="row" style={{ gap: 14 }}>
                {settings.colors.map((c, i) => (
                  <label key={i} className="row" style={{ gap: 8, opacity: colorLabels[i] || usesPalette ? 1 : 0.45 }}>
                    <input type="color" value={cssColor(c)} onChange={(e) => setColor(i, fromHex(e.target.value))} aria-label={colorLabels[i] ?? `Color ${i + 1}`} />
                    <span className="label">{colorLabels[i] ?? `Color ${i + 1}`}</span>
                  </label>
                ))}
              </div>
              <div className="row" style={{ gap: 6 }}>
                {PRESETS.map((p) => (
                  <button key={p.name} className="chip" style={{ minHeight: 36, padding: '0 12px', fontSize: 13 }} onClick={() => setSettings((s) => ({ ...s, colors: p.colors }))}>
                    {p.name}
                  </button>
                ))}
              </div>
            </div>
            <div className="field">
              <label htmlFor="pal" className="label">
                Palette
              </label>
              <select id="pal" className="select" value={settings.pal} onChange={(e) => setSettings((s) => ({ ...s, pal: Number(e.target.value) }))}>
                <optgroup label="From your colors">
                  <option value={5}>Your colors</option>
                  <option value={3}>Colors 1 and 2</option>
                  <option value={4}>Color gradient</option>
                  <option value={2}>Color 1 only</option>
                  <option value={0}>Effect's default palette</option>
                </optgroup>
                <optgroup label="Holiday palettes">
                  {CUSTOM_PALETTES.map((p, i) => (
                    <option key={p.name} value={200 - i}>
                      {p.name}
                    </option>
                  ))}
                </optgroup>
                <optgroup label="WLED built-in">
                  {(palNames as string[]).map((n, id) => (id > 5 ? <option key={id} value={id}>{n}</option> : null))}
                </optgroup>
              </select>
              {palStops && <span className="swatch bar" style={{ marginTop: 4, background: paletteCss(palStops) }} />}
              {!usesPalette && <span className="hint">{meta?.name} uses the colors directly, not a palette.</span>}
            </div>
            {(['sx', 'ix', 'c1', 'c2', 'c3'] as const).map((k, i) => {
              const label = meta?.sliders[i];
              if (!label) return null;
              const max = k === 'c3' ? 31 : 255;
              const v = Number(sliders[k] ?? (k === 'c3' ? 16 : 128));
              return (
                <div className="field" key={k}>
                  <label htmlFor={`s-${k}`} className="label">
                    {label}
                  </label>
                  <input id={`s-${k}`} type="range" min={0} max={max} value={v} onChange={(e) => setSliders((s) => ({ ...s, [k]: Number(e.target.value) }))} />
                </div>
              );
            })}
            {(['o1', 'o2', 'o3'] as const).map((k, i) => {
              const label = meta?.sliders[5 + i];
              if (!label) return null;
              return (
                <label key={k} className="check">
                  <input type="checkbox" checked={!!sliders[k]} onChange={(e) => setSliders((s) => ({ ...s, [k]: e.target.checked }))} />
                  {label}
                </label>
              );
            })}
            <div className="stack" style={{ gap: 6 }}>
              <span className="label">Send these settings to a WLED segment (JSON API)</span>
              <code style={{ fontSize: 12, padding: 10, borderRadius: 8, background: 'var(--bg)', overflowWrap: 'anywhere', color: 'var(--muted)' }}>{apiJson}</code>
              <button className="btn sm" onClick={copy}>
                {copied ? 'Copied' : 'Copy JSON'}
              </button>
            </div>
          </div>
        </aside>
      </div>
    </>
  );
}
