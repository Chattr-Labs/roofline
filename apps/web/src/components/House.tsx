// Canvas 2D house preview. Each LED is a small radial glow drawn with additive blending at its
// mapped position over the house photo. Without a map, each roofline is drawn as a straight
// row. The renderer takes "an array of RGB values per frame" from any source: the live peek
// at WLED, or a local simulation (later: WLED's own effects compiled to WebAssembly).

import { useEffect, useMemo, useRef, type ReactNode } from 'react';
import type { MapPoint, Roofline } from '@roofline/shared';

export type FrameSource = (t: number) => Uint8Array | null;

export interface HouseProps {
  source: FrameSource;
  rooflines: Roofline[];
  ledCount: number;
  points: MapPoint[] | null;
  photo?: { url: string; width: number; height: number } | null;
  /** Draw the stand-in house drawing (sample map with no photo). */
  silhouette?: boolean;
  mode?: 'lights' | 'map';
  sparse?: boolean;
  /** Dim the lights (e.g. "lights are off, this is a preview"). */
  dim?: boolean;
  overlay?: ReactNode;
  /** Map mode: LED indices drawn highlighted. */
  highlight?: Set<number>;
  ariaLabel?: string;
  onPointer?: (kind: 'down' | 'move' | 'up', x: number, y: number, e: PointerEvent) => void;
  className?: string;
  maxHeight?: number;
}

export const ROOFLINE_MAP_COLORS = ['#6CB6FF', '#F5B544', '#C792EA', '#5BD68A', '#FF9E64'];

/** Positions for every LED: mapped points, or one straight row per roofline. */
export function layoutPoints(rooflines: Roofline[], ledCount: number, points: MapPoint[] | null): Array<{ x: number; y: number; estimated: boolean } | null> {
  const out: Array<{ x: number; y: number; estimated: boolean } | null> = new Array(ledCount).fill(null);
  if (points && points.length) {
    for (const p of points) if (p.index < ledCount) out[p.index] = p;
    return out;
  }
  const ordered = [...rooflines].sort((a, b) => a.order - b.order);
  ordered.forEach((r, row) => {
    const y = (row + 1) / (ordered.length + 1);
    for (let k = 0; k < r.count; k++) {
      const x = 0.05 + 0.9 * (r.count > 1 ? k / (r.count - 1) : 0.5);
      if (r.start + k < ledCount) out[r.start + k] = { x, y, estimated: false };
    }
  });
  return out;
}

/** Part of the photo shown, as fractions of its width and height. */
export interface ViewBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * The part of the photo worth showing: the lights plus a margin, widened or heightened to a
 * landscape shape between 1.25:1 and 2.4:1, never past the photo's edges. A phone held upright
 * takes a tall photo with the house as a band across the middle; shown whole, the house is small,
 * and squeezed into a wide box, it is stretched.
 */
export function viewBox(points: Array<{ x: number; y: number } | null>, photoW: number, photoH: number): ViewBox {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const p of points) {
    if (!p) continue;
    x0 = Math.min(x0, p.x * photoW);
    y0 = Math.min(y0, p.y * photoH);
    x1 = Math.max(x1, p.x * photoW);
    y1 = Math.max(y1, p.y * photoH);
  }
  if (!Number.isFinite(x0)) return { x: 0, y: 0, w: 1, h: 1 };
  const margin = Math.max(24, 0.1 * Math.max(x1 - x0, y1 - y0));
  let w = Math.min(photoW, x1 - x0 + 2 * margin);
  let h = Math.min(photoH, y1 - y0 + 2 * margin);
  // Landscape between 1.25:1 and 2.4:1, as far as the photo allows.
  if (w / h < 1.25) w = Math.min(photoW, h * 1.25);
  if (w / h < 1.25) h = w / 1.25;
  if (w / h > 2.4) h = Math.min(photoH, w / 2.4);
  if (w / h > 2.4) w = h * 2.4;
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  const x = Math.max(0, Math.min(photoW - w, cx - w / 2));
  const y = Math.max(0, Math.min(photoH - h, cy - h / 2));
  return { x: x / photoW, y: y / photoH, w: w / photoW, h: h / photoH };
}

function drawSilhouette(ctx: CanvasRenderingContext2D, w: number, h: number) {
  const sx = w / 100;
  const sy = h / 50;
  const poly = (pts: number[], fill: string) => {
    ctx.beginPath();
    for (let i = 0; i < pts.length; i += 2) ctx[i ? 'lineTo' : 'moveTo'](pts[i] * sx, pts[i + 1] * sy);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
  };
  const rect = (x: number, y: number, rw: number, rh: number, fill: string) => {
    ctx.fillStyle = fill;
    ctx.fillRect(x * sx, y * sy, rw * sx, rh * sy);
  };
  rect(0, 0, 100, 50, '#0B0E13');
  rect(0, 44, 100, 6, '#10151B');
  poly([24, 13, 35, 5, 46, 13, 54, 13, 67, 3, 80, 13, 80, 30, 24, 30], '#19202A');
  poly([5, 30, 16, 23, 27, 30, 60, 30, 71, 24, 82, 30, 95, 30, 95, 44, 5, 44], '#1E2631');
  rect(31, 15, 8, 9, '#2A3442');
  rect(62, 14, 10, 10, '#2A3442');
  rect(9, 33, 15, 11, '#252E3A');
  rect(36, 34, 9, 7, '#2A3442');
  rect(50, 33, 5, 11, '#2F3A49');
  rect(66, 33, 10, 8, '#2A3442');
  rect(86, 34, 6, 7, '#2A3442');
}

export function House(props: HouseProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const propsRef = useRef(props);
  propsRef.current = props;
  const photoRef = useRef<HTMLImageElement | null>(null);
  const photoUrl = props.photo?.url ?? null;
  // Photo size in pixels; without a photo, the 2:1 stand-in drawing.
  const pw = props.photo?.width ?? 2;
  const ph = props.photo?.height ?? 1;
  // Crop to the lights on a photo. Worked out once per photo and set of points, not on every
  // drag on the map page, so the view does not move under a finger.
  const pointCount = props.points?.length ?? 0;
  const view = useMemo(
    () => (props.photo && props.points?.length ? viewBox(layoutPoints(props.rooflines, props.ledCount, props.points), pw, ph) : { x: 0, y: 0, w: 1, h: 1 }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [photoUrl, pw, ph, pointCount, props.ledCount],
  );
  const viewRef = useRef(view);
  viewRef.current = view;
  const sizeRef = useRef({ pw, ph });
  sizeRef.current = { pw, ph };

  useEffect(() => {
    if (!photoUrl) {
      photoRef.current = null;
      return;
    }
    const img = new Image();
    let current = true;
    img.onload = () => {
      if (current) photoRef.current = img; // a slower, older photo must not replace a newer one
    };
    img.src = photoUrl;
    return () => {
      current = false;
    };
  }, [photoUrl]);

  useEffect(() => {
    const canvas = canvasRef.current!;
    const ctx = canvas.getContext('2d')!;
    let raf = 0;
    let sprites = new Map<number, HTMLCanvasElement>();
    let spriteSize = 0;
    let lastPoints: unknown = undefined;
    let lastRooflines: unknown = undefined;
    let lastCount = -1;
    let layout: ReturnType<typeof layoutPoints> = [];
    let medianStep = 0.01; // typical distance between neighbouring LEDs, in photo pixels
    let rooflineOf: Int16Array = new Int16Array(0);

    const sprite = (r: number, g: number, b: number, radius: number) => {
      const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
      let s = sprites.get(key);
      if (!s) {
        s = document.createElement('canvas');
        const d = Math.ceil(radius * 2);
        s.width = d;
        s.height = d;
        const c = s.getContext('2d')!;
        const grad = c.createRadialGradient(d / 2, d / 2, 0, d / 2, d / 2, d / 2);
        const q = (v: number) => (v >> 3) << 3;
        const rgb = `${q(r)},${q(g)},${q(b)}`;
        grad.addColorStop(0, `rgba(${Math.min(255, q(r) + 60)},${Math.min(255, q(g) + 60)},${Math.min(255, q(b) + 60)},1)`);
        grad.addColorStop(0.12, `rgba(${rgb},1)`);
        grad.addColorStop(0.35, `rgba(${rgb},0.35)`);
        grad.addColorStop(1, `rgba(${rgb},0)`);
        c.fillStyle = grad;
        c.fillRect(0, 0, d, d);
        sprites.set(key, s);
        if (sprites.size > 6000) sprites = new Map();
      }
      return s;
    };

    const draw = (now: number) => {
      raf = requestAnimationFrame(draw);
      const p = propsRef.current;
      const wrap = wrapRef.current;
      if (!wrap) return;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const cw = wrap.clientWidth;
      const ch = wrap.clientHeight;
      if (canvas.width !== Math.round(cw * dpr) || canvas.height !== Math.round(ch * dpr)) {
        canvas.width = Math.round(cw * dpr);
        canvas.height = Math.round(ch * dpr);
      }
      const W = canvas.width;
      const H = canvas.height;
      if (p.points !== lastPoints || p.rooflines !== lastRooflines || p.ledCount !== lastCount) {
        lastPoints = p.points;
        lastRooflines = p.rooflines;
        lastCount = p.ledCount;
        layout = layoutPoints(p.rooflines, p.ledCount, p.points);
        const { pw: sw, ph: sh } = sizeRef.current;
        const steps: number[] = [];
        for (let i = 1; i < layout.length; i++) {
          const a = layout[i - 1];
          const b = layout[i];
          if (a && b) steps.push(Math.hypot((a.x - b.x) * sw, (a.y - b.y) * sh));
        }
        steps.sort((x, y) => x - y);
        medianStep = Math.max(1e-4 * sw, steps[Math.floor(steps.length / 2)] ?? 0.01 * sw);
        rooflineOf = new Int16Array(p.ledCount).fill(-1);
        const ordered = [...p.rooflines].sort((a, b) => a.order - b.order);
        ordered.forEach((r, i) => {
          for (let k = r.start; k < Math.min(p.ledCount, r.start + r.count); k++) rooflineOf[k] = i;
        });
      }

      // Photo coordinates (0..1) to canvas pixels, through the crop.
      const v = viewRef.current;
      const X = (x: number) => ((x - v.x) / v.w) * W;
      const Y = (y: number) => ((y - v.y) / v.h) * H;
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
      const photo = photoRef.current;
      if (photo) {
        const iw = photo.naturalWidth;
        const ih = photo.naturalHeight;
        ctx.drawImage(photo, v.x * iw, v.y * ih, v.w * iw, v.h * ih, 0, 0, W, H);
        if (p.mode === 'map') {
          ctx.fillStyle = 'rgba(11,14,19,0.35)';
          ctx.fillRect(0, 0, W, H);
        }
      } else if (p.silhouette) drawSilhouette(ctx, W, H);
      else {
        ctx.fillStyle = '#0B0E13';
        ctx.fillRect(0, 0, W, H);
      }

      const n = p.ledCount;
      if (p.mode === 'map') {
        const r = Math.max(1.5, (W / 1000) * (p.sparse ? 2.2 : 2.6)) * (n > 600 ? 0.9 : 1.2);
        for (let i = 0; i < n; i++) {
          const pt = layout[i];
          if (!pt) continue;
          const hl = p.highlight?.has(i);
          ctx.fillStyle = pt.estimated ? '#FF6B6B' : ROOFLINE_MAP_COLORS[Math.max(0, rooflineOf[i]) % ROOFLINE_MAP_COLORS.length];
          ctx.globalAlpha = p.highlight && p.highlight.size && !hl ? 0.45 : 1;
          ctx.beginPath();
          ctx.arc(X(pt.x), Y(pt.y), hl ? r * 1.8 : r, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.globalAlpha = 1;
        return;
      }

      const frame = p.source(now / 1000);
      // Glow size: about 2.5 LED spacings in a typical layout, smaller for dense strips.
      const radius = Math.max(3, W * (p.sparse ? 0.011 : 0.014) * (n > 600 ? 0.85 : 1));
      if (Math.abs(radius - spriteSize) > 0.5) {
        sprites = new Map();
        spriteSize = radius;
      }
      ctx.globalCompositeOperation = 'lighter';
      // Overlapping glows add up. Along a strip about 2r/d sprites cover each point, each
      // contributing ~35 % of its peak, so scale alpha to keep the summed light near the LED colour.
      const overlap = (2 * radius) / Math.max(0.5, (medianStep * W) / (v.w * sizeRef.current.pw));
      const densityAlpha = Math.max(0.08, Math.min(0.9, 1.6 / Math.max(1, overlap * 0.7)));
      ctx.globalAlpha = densityAlpha * (p.dim ? 0.5 : 1);
      for (let i = 0; i < n; i++) {
        const pt = layout[i];
        if (!pt) continue;
        let r = 0;
        let g = 0;
        let b = 0;
        if (frame && frame.length >= (i + 1) * 3) {
          r = frame[i * 3];
          g = frame[i * 3 + 1];
          b = frame[i * 3 + 2];
        }
        if (r + g + b < 6) {
          // Unlit bulb: a faint dot so the strip is still visible.
          ctx.globalCompositeOperation = 'source-over';
          ctx.fillStyle = 'rgba(57,66,79,0.55)';
          ctx.fillRect(X(pt.x) - 1, Y(pt.y) - 1, 2 * dpr, 2 * dpr);
          ctx.globalCompositeOperation = 'lighter';
          continue;
        }
        const s = sprite(r, g, b, radius);
        ctx.drawImage(s, X(pt.x) - radius, Y(pt.y) - radius);
      }
      // Bulb cores: drawn opaque (not additive) so a lone bright LED stays visible while
      // dense runs cannot add up past their real colour.
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = p.dim ? 0.55 : 1;
      const core = Math.max(1.2 * dpr, radius * 0.28);
      if (frame) {
        for (let i = 0; i < n; i++) {
          const pt = layout[i];
          if (!pt || frame.length < (i + 1) * 3) continue;
          const r = frame[i * 3];
          const g = frame[i * 3 + 1];
          const b = frame[i * 3 + 2];
          if (r + g + b < 6) continue;
          ctx.fillStyle = `rgb(${r},${g},${b})`;
          ctx.fillRect(X(pt.x) - core / 2, Y(pt.y) - core / 2, core, core);
        }
      }
      ctx.globalAlpha = 1;
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current!;
    // Pointer positions go out in photo coordinates (0..1), like the points.
    const rel = (e: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      const v = viewRef.current;
      return [v.x + ((e.clientX - rect.left) / rect.width) * v.w, v.y + ((e.clientY - rect.top) / rect.height) * v.h] as const;
    };
    const down = (e: PointerEvent) => {
      if (!propsRef.current.onPointer) return;
      canvas.setPointerCapture(e.pointerId);
      const [x, y] = rel(e);
      propsRef.current.onPointer('down', x, y, e);
    };
    const move = (e: PointerEvent) => {
      const [x, y] = rel(e);
      propsRef.current.onPointer?.('move', x, y, e);
    };
    const up = (e: PointerEvent) => {
      const [x, y] = rel(e);
      propsRef.current.onPointer?.('up', x, y, e);
    };
    canvas.addEventListener('pointerdown', down);
    canvas.addEventListener('pointermove', move);
    canvas.addEventListener('pointerup', up);
    canvas.addEventListener('pointercancel', up);
    return () => {
      canvas.removeEventListener('pointerdown', down);
      canvas.removeEventListener('pointermove', move);
      canvas.removeEventListener('pointerup', up);
      canvas.removeEventListener('pointercancel', up);
    };
  }, []);

  // The box keeps the crop's shape; a height limit narrows it instead of stretching the picture.
  const aspect = (view.w * pw) / (view.h * ph);
  return (
    <div
      ref={wrapRef}
      className={`house ${props.className ?? ''}`}
      style={{ aspectRatio: String(aspect), width: props.maxHeight ? `min(100%, ${Math.round(props.maxHeight * aspect)}px)` : undefined, marginInline: 'auto' }}
      role="img"
      aria-label={props.ariaLabel ?? 'Preview of the lights on the house'}
    >
      <canvas ref={canvasRef} style={{ cursor: props.onPointer ? 'crosshair' : undefined }} />
      {props.overlay}
    </div>
  );
}
