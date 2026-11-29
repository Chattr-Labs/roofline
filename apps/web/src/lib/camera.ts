// Frame sources for the camera scan: the phone camera, or the mock controller's simulated camera.

import { averageImages, rgbaToGray, type GrayImage } from '@roofline/shared';

export interface FrameGrabber {
  kind: 'camera' | 'simulated';
  /** Shortest settle time after the server confirms a pattern, in ms; the scan measures the real one. */
  settleMs: number;
  /** How long to watch for a change in the lights when timing the camera, in ms. */
  watchMs: number;
  /** One luma frame (averaged over a couple of captures for a real camera). */
  grab(): Promise<GrayImage>;
  /** The next single luma frame, as soon as it arrives. */
  grabOne(): Promise<GrayImage>;
  /** What the camera reports about itself (resolution, frame rate), for troubleshooting. */
  info(): Record<string, unknown>;
  /** A JPEG of what the camera sees now, for the background photo. */
  photo(): Promise<{ blob: Blob; width: number; height: number }>;
  stop(): void;
}

export function cameraAvailable(): { ok: boolean; reason: string | null } {
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    return { ok: false, reason: 'Open Roofline over HTTPS, e.g. with tailscale serve, to use the camera.' };
  }
  return { ok: true, reason: null };
}

export async function openCamera(): Promise<MediaStream> {
  return navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 } },
  });
}

const MAX_WIDTH = 1280;

export function cameraGrabber(video: HTMLVideoElement, stream: MediaStream): FrameGrabber {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  // Never wait forever: if the camera stops delivering frames (page hidden, track ended, video
  // removed), give up after a moment so the scan loop can notice and stop.
  const nextFrame = () =>
    new Promise<void>((resolve, reject) => {
      if (stream.getVideoTracks().every((t) => t.readyState === 'ended') || !video.isConnected) {
        reject(new Error('The camera stopped'));
        return;
      }
      const v = video as HTMLVideoElement & { requestVideoFrameCallback?: (cb: () => void) => number };
      const timer = setTimeout(() => (video.isConnected ? resolve() : reject(new Error('The camera stopped'))), 1500);
      if (v.requestVideoFrameCallback)
        v.requestVideoFrameCallback(() => {
          clearTimeout(timer);
          resolve();
        });
      else {
        clearTimeout(timer);
        setTimeout(resolve, 40);
      }
    });
  const capture = (): GrayImage => {
    const w = video.videoWidth;
    const h = video.videoHeight;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    ctx.drawImage(video, 0, 0, w, h);
    const scale = Math.max(1, Math.ceil(w / MAX_WIDTH));
    return rgbaToGray(ctx.getImageData(0, 0, w, h).data, w, h, scale);
  };
  return {
    kind: 'camera',
    settleMs: 300,
    watchMs: 2000,
    async grabOne() {
      await nextFrame();
      return capture();
    },
    info() {
      const t = stream.getVideoTracks()[0];
      return { ...(t?.getSettings() ?? {}), label: t?.label, videoWidth: video.videoWidth, videoHeight: video.videoHeight };
    },
    async grab() {
      await nextFrame();
      const a = capture();
      await nextFrame();
      const b = capture();
      return averageImages([a, b]);
    },
    async photo() {
      await nextFrame();
      const w = video.videoWidth;
      const h = video.videoHeight;
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      c.getContext('2d')!.drawImage(video, 0, 0, w, h);
      const blob = await new Promise<Blob>((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('Could not capture photo'))), 'image/jpeg', 0.85));
      return { blob, width: w, height: h };
    },
    stop() {
      for (const t of stream.getTracks()) t.stop();
    },
  };
}

/** The mock controller's fake camera: raw 8-bit luma from /api/dev/camera. */
export function simulatedGrabber(width = 1000, height = 500, onFrame?: (im: GrayImage) => void): FrameGrabber {
  const fetchFrame = async (): Promise<GrayImage> => {
    const r = await fetch(`/api/dev/camera?w=${width}&h=${height}`);
    if (!r.ok) throw new Error('The simulated camera is only available with the mock controller');
    const w = Number(r.headers.get('x-width')) || width;
    const h = Number(r.headers.get('x-height')) || height;
    const bytes = new Uint8Array(await r.arrayBuffer());
    const im = { width: w, height: h, data: Float32Array.from(bytes) };
    onFrame?.(im);
    return im;
  };
  return {
    kind: 'simulated',
    settleMs: 30,
    watchMs: 500,
    grab: fetchFrame,
    grabOne: fetchFrame,
    info: () => ({ width, height }),
    async photo() {
      const im = await fetchFrame();
      const c = document.createElement('canvas');
      c.width = im.width;
      c.height = im.height;
      const ctx = c.getContext('2d')!;
      const img = ctx.createImageData(im.width, im.height);
      for (let i = 0; i < im.data.length; i++) {
        // Lift the dark background a little so the stand-in "photo" is visible.
        const v = Math.min(255, im.data[i] * 1.6 + 6);
        img.data[i * 4] = v;
        img.data[i * 4 + 1] = v;
        img.data[i * 4 + 2] = v * 1.08;
        img.data[i * 4 + 3] = 255;
      }
      ctx.putImageData(img, 0, 0);
      const blob = await new Promise<Blob>((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('Could not capture photo'))), 'image/jpeg', 0.85));
      return { blob, width: im.width, height: im.height };
    },
    stop() {},
  };
}

export interface FrameCrop {
  bytes: Uint8Array;
  x: number;
  y: number;
  w: number;
  h: number;
  step: number;
}

/**
 * 8-bit copy of the part of a frame where lights were found (with a margin), or of the whole
 * frame at half resolution if none were. Taken right away so the full frame can be freed.
 */
export function cropFrame(im: GrayImage, bounds: { x: number; y: number; width: number; height: number } | null, margin = 24): FrameCrop {
  const step = bounds ? 1 : 2;
  const x = bounds ? Math.max(0, bounds.x - margin) : 0;
  const y = bounds ? Math.max(0, bounds.y - margin) : 0;
  const x1 = bounds ? Math.min(im.width, bounds.x + bounds.width + margin) : im.width;
  const y1 = bounds ? Math.min(im.height, bounds.y + bounds.height + margin) : im.height;
  const w = Math.ceil((x1 - x) / step);
  const h = Math.ceil((y1 - y) / step);
  const bytes = new Uint8Array(w * h);
  for (let r = 0; r < h; r++) {
    const row = (y + r * step) * im.width + x;
    for (let c = 0; c < w; c++) bytes[r * w + c] = Math.max(0, Math.min(255, Math.round(im.data[row + c * step])));
  }
  return { bytes, x, y, w, h, step };
}

/** Send a frame crop to the server (gzipped where the browser can), kept with the latest scan for troubleshooting. */
export async function uploadScanFrame(k: number, c: FrameCrop, warp: { a: number; b: number; c: number; d: number; e: number; f: number } | null = null): Promise<void> {
  let body: Blob = new Blob([c.bytes as BlobPart]);
  let gz = 0;
  if (typeof CompressionStream !== 'undefined') {
    body = await new Response(body.stream().pipeThrough(new CompressionStream('gzip'))).blob();
    gz = 1;
  }
  const q = new URLSearchParams({ k: String(k), x: String(c.x), y: String(c.y), w: String(c.w), h: String(c.h), step: String(c.step), gz: String(gz) });
  // Saved frames are already lined up with the reference; the warp records how far each had moved.
  if (warp) q.set('warp', [warp.a, warp.b, warp.c, warp.d, warp.e, warp.f].map((v) => v.toFixed(4)).join(','));
  await fetch(`/api/scan/debug/frame?${q}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body });
}

/** Draw a luma frame into a canvas (simulated camera view). */
export function drawGray(canvas: HTMLCanvasElement, im: GrayImage) {
  if (canvas.width !== im.width || canvas.height !== im.height) {
    canvas.width = im.width;
    canvas.height = im.height;
  }
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(im.width, im.height);
  for (let i = 0; i < im.data.length; i++) {
    const v = im.data[i];
    img.data[i * 4] = v;
    img.data[i * 4 + 1] = v;
    img.data[i * 4 + 2] = v;
    img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
}

export const SCAN_RESULT_KEY = 'roofline-scan-result';
/** The map a scan from another spot adds to (the one on the review screen, saved or not). */
export const SCAN_BASE_KEY = 'roofline-scan-base';

export interface StoredScanResult {
  points: Array<{ index: number; x: number; y: number; estimated: boolean }>;
  estimated: number[];
  outliers: number[];
  seen: number;
  width: number;
  height: number;
  /** A scan from another spot: lights it placed that were only estimated, and lights seen from both. */
  added?: number;
  common?: number;
}
