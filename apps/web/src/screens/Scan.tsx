// Camera scan (docs/architecture.md). Step 1 sets up the camera and takes the background photo;
// step 2 runs a step-locked loop (server shows pattern k, we wait, grab a frame) and decodes
// each pass as soon as its frames are in; step 3 is the map review screen.

import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import {
  Aligner,
  applyWarp,
  assembleMap,
  brightening,
  decodePass,
  makeScanPlan,
  mergeScan,
  settleTime,
  type DecodedLed,
  type GrayImage,
  type MapPoint,
  type PassFrames,
  type ScanPlan,
  type TimedScore,
  type Warp,
} from '@roofline/shared';
import { request, useSnap, useStore } from '../store.tsx';
import { Segmented } from '../components/common.tsx';
import {
  SCAN_BASE_KEY,
  SCAN_RESULT_KEY,
  cameraAvailable,
  cameraGrabber,
  cropFrame,
  drawGray,
  openCamera,
  simulatedGrabber,
  type FrameGrabber,
  type StoredScanResult,
  uploadScanFrame,
} from '../lib/camera.ts';

type Phase = 'setup' | 'scanning' | 'finishing';
type Source = 'camera' | 'simulated';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

class Cancelled extends Error {}

export function Scan() {
  const snap = useSnap();
  const { showError } = useStore();
  const navigate = useNavigate();
  // Scanning from another spot adds lights the map only estimated; the photo and the rest stay.
  const adding = new URLSearchParams(useLocation().search).get('add') === '1';
  const cam = cameraAvailable();
  const mock = snap.controller.mock;
  const [source, setSource] = useState<Source>(cam.ok && !mock ? 'camera' : mock ? 'simulated' : 'camera');
  const [passes, setPasses] = useState<'4' | '8'>('4');
  const [phase, setPhase] = useState<Phase>('setup');
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [cameraReady, setCameraReady] = useState(false);
  const [paused, setPaused] = useState(false);
  const [progress, setProgress] = useState<{ frame: number; total: number; found: Record<string, number>; secondsLeft: number; pass: number; passes: number }>({
    frame: 0,
    total: 0,
    found: {},
    secondsLeft: 0,
    pass: 0,
    passes: 0,
  });

  const videoRef = useRef<HTMLVideoElement>(null);
  const simCanvasRef = useRef<HTMLCanvasElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const pausedRef = useRef(false);
  const cancelRef = useRef(false);
  const scanningRef = useRef(false);
  const lastFrameRef = useRef(-1);
  const wakeRef = useRef<{ release(): Promise<void> } | null>(null);

  const rooflines = [...snap.rooflines].sort((a, b) => a.order - b.order);
  const byStart = [...snap.rooflines].sort((a, b) => a.start - b.start);

  // Open the phone camera when chosen.
  useEffect(() => {
    if (source !== 'camera' || !cam.ok) return;
    let stopped = false;
    setCameraError(null);
    setCameraReady(false);
    openCamera()
      .then((stream) => {
        if (stopped) {
          for (const t of stream.getTracks()) t.stop();
          return;
        }
        streamRef.current = stream;
        const v = videoRef.current;
        if (v) {
          v.srcObject = stream;
          v.play().catch(() => {});
          v.onloadedmetadata = () => setCameraReady(true);
        }
      })
      .catch((e: Error) => setCameraError(e.name === 'NotAllowedError' ? 'Camera permission was refused. Allow camera access for this site and try again.' : e.message));
    return () => {
      stopped = true;
      for (const t of streamRef.current?.getTracks() ?? []) t.stop();
      streamRef.current = null;
    };
  }, [source, cam.ok]);

  // Simulated camera preview while setting up.
  useEffect(() => {
    if (source !== 'simulated' || phase !== 'setup') return;
    let stopped = false;
    const g = simulatedGrabber(1000, 500, (im) => simCanvasRef.current && drawGray(simCanvasRef.current, im));
    const loop = async () => {
      while (!stopped) {
        await g.grab().catch(() => {});
        await sleep(400);
      }
    };
    void loop();
    return () => {
      stopped = true;
    };
  }, [source, phase]);

  // Leaving the page mid-scan cancels it. Stop the scan and release the screen here directly:
  // run() may be waiting on a camera that has just been switched off.
  useEffect(
    () => () => {
      if (scanningRef.current) {
        cancelRef.current = true;
        void request('POST', '/api/scan/stop').catch(() => {});
        void wakeRef.current?.release().catch(() => {});
        wakeRef.current = null;
      }
    },
    [],
  );

  // The browser drops the wake lock when the page is hidden; ask again when it is back.
  useEffect(() => {
    if (phase !== 'scanning') return;
    const again = async () => {
      if (document.visibilityState !== 'visible' || wakeRef.current) return;
      try {
        wakeRef.current = (await (navigator as Navigator & { wakeLock?: { request(t: 'screen'): Promise<{ release(): Promise<void> }> } }).wakeLock?.request('screen')) ?? null;
      } catch {
        /* not available */
      }
    };
    document.addEventListener('visibilitychange', again);
    return () => document.removeEventListener('visibilitychange', again);
  }, [phase]);

  const waitWhilePaused = async () => {
    let idle = 0;
    while (pausedRef.current && !cancelRef.current) {
      await sleep(150);
      // Keep the server's scan alive while paused (it gives up after 90 s without a frame).
      if ((idle += 150) >= 30_000) {
        idle = 0;
        await request('POST', '/api/scan/frame', { frame: lastFrameRef.current }).catch(() => {});
      }
    }
    if (cancelRef.current) throw new Cancelled();
  };

  const run = useCallback(async () => {
    let grabber: FrameGrabber;
    if (source === 'camera') {
      if (!videoRef.current || !streamRef.current || !cameraReady) {
        showError('The camera is not ready yet.');
        return;
      }
      grabber = cameraGrabber(videoRef.current, streamRef.current);
    } else {
      grabber = simulatedGrabber(1000, 500, (im) => simCanvasRef.current && drawGray(simCanvasRef.current, im));
    }
    cancelRef.current = false;
    pausedRef.current = false;
    scanningRef.current = true;
    setPaused(false);
    setPhase('scanning');
    try {
      wakeRef.current = (await (navigator as Navigator & { wakeLock?: { request(t: 'screen'): Promise<{ release(): Promise<void> }> } }).wakeLock?.request('screen')) ?? null;
    } catch {
      wakeRef.current = null;
    }

    // What this scan saw, saved on the server with its frames for troubleshooting.
    const debug: Record<string, unknown> = { startedAt: new Date().toISOString(), userAgent: navigator.userAgent, source: grabber.kind, camera: grabber.info() };
    let uploads: Promise<void> = Promise.resolve();
    const save = (first: number, frames: GrayImage[], bounds: Parameters<typeof cropFrame>[1], warps: Array<Warp | null> = []) => {
      // A wide margin: frames are lined up, but keep room to check that offline.
      const crops = frames.map((im) => cropFrame(im, bounds, 64));
      uploads = uploads.then(async () => {
        for (let i = 0; i < crops.length; i++) await uploadScanFrame(first + i, crops[i], warps[i] ?? null).catch(() => {});
      });
    };

    try {
      const info = await request<{ ledCount: number; passes: number; frames: number }>('POST', '/api/scan/start', { passes: Number(passes) });
      const plan: ScanPlan = makeScanPlan(info.ledCount, info.passes);
      debug.plan = { ledCount: plan.ledCount, passes: plan.passes, bits: plan.bits, totalBits: plan.totalBits, frames: plan.frames.length };

      // The map this scan adds to: the one being reviewed, else the saved one.
      let base: MapPoint[] = [];
      if (adding) {
        try {
          base = JSON.parse(sessionStorage.getItem(SCAN_BASE_KEY) ?? 'null') ?? [];
        } catch {
          base = [];
        }
        if (!base.length) base = (await request<{ points: MapPoint[] }>('GET', '/api/map')).points;
        if (!base.some((p) => !p.estimated)) throw new Error('There is no scan to add to yet. Scan the house first.');
      }
      debug.adding = adding;

      // Background photo with every light dark (kept only for a first scan).
      await request('POST', '/api/scan/frame', { frame: -1 });
      await sleep(grabber.kind === 'camera' ? 600 : 60);
      const photo = adding ? null : await grabber.photo();

      // Time the camera: blink some lights and see when each change shows up. Phones deliver video
      // late, more so in the dark, and a frame read too early still shows the previous pattern.
      const dark = await grabber.grab();
      save(-1, [dark], null);
      // Every frame is lined up with this one (taken with the photo) before decoding: phones drift,
      // and video stabilization moves the picture by more than the gap between two lights (38 px
      // during the first real scan). It also keeps the points on the photo.
      const aligner = new Aligner(dark, 96);
      const watch = async (frame: number, rising: boolean) => {
        const samples: TimedScore[] = [{ t: 0, score: brightening(await grabber.grabOne(), dark) }];
        const start = performance.now();
        await request('POST', '/api/scan/frame', { frame });
        while (performance.now() - start < grabber.watchMs) {
          if (cancelRef.current) throw new Cancelled();
          const im = await grabber.grabOne();
          samples.push({ t: performance.now() - start, score: brightening(im, dark) });
        }
        return { settle: settleTime(samples, rising), samples: samples.map((x) => [Math.round(x.t), Math.round(x.score)]) };
      };
      const trials = [];
      for (let i = 0; i < 2; i++) trials.push(await watch(1, true), await watch(-1, false));
      debug.timing = trials;
      const delays = trials.map((t) => t.settle).filter((t): t is number => t !== null);
      if (delays.length === 0) throw new Error('The camera could not see the lights blink. Check that the lights are in the picture, then try again.');
      const settle = Math.round(Math.min(2500, Math.max(grabber.settleMs, Math.max(...delays) + 150)));
      debug.settleMs = settle;

      const leds: DecodedLed[] = [];
      const passResults: unknown[] = [];
      debug.passes = passResults;
      let size = { width: 0, height: 0 };
      const perPass = 2 + 2 * plan.totalBits;
      const t0 = performance.now();
      let k = 0;
      const found: Record<string, number> = {};
      const updateFound = () => {
        for (const r of snap.rooflines) found[r.id] = leds.filter((l) => l.index >= r.start && l.index < r.start + r.count).length;
      };
      // Lining frames up takes a moment per frame; it runs while waiting for the next pattern.
      const toAlign: Array<() => void> = [];
      const alignWaiting = () => {
        while (toAlign.length) toAlign.shift()!();
      };
      const lineUp = (im: GrayImage) =>
        new Promise<{ im: GrayImage; warp: Warp }>((resolve) =>
          toAlign.push(() => {
            const warp = aligner.warp(im);
            resolve({ im: applyWarp(im, warp), warp });
          }),
        );
      // Returns the lined-up frame wrapped, since awaiting a returned promise would wait for it.
      const show = async (frame: number): Promise<{ lined: Promise<{ im: GrayImage; warp: Warp }> }> => {
        await waitWhilePaused();
        lastFrameRef.current = frame;
        await request('POST', '/api/scan/frame', { frame });
        const settled = sleep(settle);
        alignWaiting();
        await settled;
        const im = await grabber.grab();
        if (cancelRef.current) throw new Cancelled();
        k++;
        const elapsed = (performance.now() - t0) / 1000;
        setProgress({
          frame: k,
          total: plan.frames.length,
          found: { ...found },
          secondsLeft: Math.round((elapsed / k) * (plan.frames.length - k)),
          pass: Math.floor((k - 1) / perPass),
          passes: plan.passes,
        });
        return { lined: lineUp(im) };
      };

      for (let pass = 0; pass < plan.passes; pass++) {
        const base = pass * perPass;
        const pending: Array<Promise<{ im: GrayImage; warp: Warp }>> = [];
        for (let i = 0; i < perPass; i++) pending.push((await show(base + i)).lined);
        alignWaiting();
        const frames = await Promise.all(pending);
        const ims = frames.map((f) => f.im);
        const [off, on] = ims;
        const bits: PassFrames['bits'] = [];
        for (let b = 0; b < plan.totalBits; b++) bits.push({ pos: ims[2 + 2 * b], neg: ims[3 + 2 * b] });
        size = { width: on.width, height: on.height };
        const result = decodePass(plan, { pass, off, on, bits });
        leds.push(...result.leds);
        const moved = Math.max(...frames.map((f) => Math.hypot(f.warp.c, f.warp.f)));
        passResults.push({ pass, candidates: result.candidates, decoded: result.leds.length, rejected: result.rejected, bounds: result.bounds, maxShift: Math.round(moved) });
        save(base, ims, result.bounds, frames.map((f) => f.warp));
        updateFound();
        setProgress((p) => ({ ...p, found: { ...found } }));
      }

      if (cancelRef.current) throw new Cancelled();
      setPhase('finishing');
      await request('POST', '/api/scan/stop');
      const strips = byStart.map((r) => ({ start: r.start, count: r.count }));
      debug.frame = size;
      let stored: StoredScanResult;
      if (adding) {
        debug.decoded = leds.length;
        const merged = mergeScan(base, leds, size.width, size.height, strips);
        debug.result = { seen: merged.seen, estimated: merged.estimated.length, outliers: merged.outliers.length, added: merged.added.length, common: merged.common };
        stored = {
          points: merged.points,
          estimated: merged.estimated,
          outliers: merged.outliers,
          seen: merged.seen,
          width: size.width,
          height: size.height,
          added: merged.added.length,
          common: merged.common,
        };
      } else {
        const map = assembleMap(leds, size.width, size.height, strips);
        debug.result = { seen: map.seen, estimated: map.estimated.length, outliers: map.outliers.length };
        stored = { points: map.points, estimated: map.estimated, outliers: map.outliers, seen: map.seen, width: size.width, height: size.height };
      }
      sessionStorage.setItem(SCAN_RESULT_KEY, JSON.stringify(stored));
      sessionStorage.removeItem(SCAN_BASE_KEY);
      if (photo) {
        const up = await fetch(`/api/photo?w=${photo.width}&h=${photo.height}`, { method: 'POST', headers: { 'content-type': 'image/jpeg' }, body: photo.blob });
        if (!up.ok) showError('The background photo could not be saved.');
      }
      // Frames go up during the scan; give the last ones a moment.
      await Promise.race([uploads, sleep(15_000)]);
      // Only take the user to the review if they are still on this page.
      if (!cancelRef.current) navigate('/map?review=1');
    } catch (e) {
      await request('POST', '/api/scan/stop').catch(() => {});
      debug.error = e instanceof Cancelled ? 'cancelled' : (e as Error).message;
      if (!(e instanceof Cancelled)) showError(`Scan stopped: ${(e as Error).message}`);
      setPhase('setup');
    } finally {
      void request('POST', '/api/scan/debug/meta', debug).catch(() => {});
      scanningRef.current = false;
      await wakeRef.current?.release().catch(() => {});
      wakeRef.current = null;
    }
  }, [source, passes, cameraReady, showError, navigate]);

  const cancel = () => {
    cancelRef.current = true;
    pausedRef.current = false;
    setPaused(false);
  };
  const togglePause = () => {
    pausedRef.current = !pausedRef.current;
    setPaused(pausedRef.current);
  };

  const scanning = phase !== 'setup';
  const current = rooflines.find((r) => (progress.found[r.id] ?? 0) < r.count * 0.98) ?? rooflines[rooflines.length - 1];
  const remainingNames = rooflines.filter((r) => r !== current && (progress.found[r.id] ?? 0) < r.count * 0.5).map((r) => r.name.toLowerCase());

  const cameraView = (
    <div style={{ position: 'relative', border: '1px solid #39424F', borderRadius: 14, overflow: 'hidden', background: '#000' }}>
      {source === 'camera' ? (
        <video ref={videoRef} className="video" playsInline muted style={{ border: 0, borderRadius: 0 }} />
      ) : (
        <canvas ref={simCanvasRef} style={{ display: 'block', width: '100%', aspectRatio: '2 / 1' }} />
      )}
      <span className="overlay" style={{ position: 'absolute', left: 10, top: 10, padding: '4px 10px', borderRadius: 999, background: 'rgba(15,18,22,0.85)', fontSize: 12, fontWeight: 500 }}>
        {source === 'camera' ? 'Camera' : 'Simulated camera'}
      </span>
    </div>
  );

  const leftText =
    phase === 'finishing'
      ? 'Building the map…'
      : `${remainingNames.length ? `${cap(remainingNames.join(' and '))} roofline${remainingNames.length > 1 ? 's are' : ' is'} next. ` : ''}${timeLeft(progress.secondsLeft)}${paused ? ' Paused.' : ''}`;
  const showCamera = !(source === 'camera' && !cam.ok);

  // One tree for both steps so the <video> element (and its stream) is never remounted.
  return (
    <div className="phone">
      <div className="stack" style={{ gap: 6 }}>
        <span className="step">{scanning ? 'Step 2 of 3' : 'Step 1 of 3'}</span>
        <h1 style={{ fontSize: 26 }}>{scanning ? 'Scanning your rooflines' : adding ? 'Scan from another spot' : 'Set up the camera'}</h1>
      </div>
      {!scanning && mock ? (
        <Segmented<Source>
          value={source}
          options={[
            ['camera', 'Phone camera'],
            ['simulated', 'Simulated camera'],
          ]}
          onChange={setSource}
          label="Camera"
        />
      ) : null}
      {!showCamera ? (
        <div className="banner">
          <div className="grow">
            {cam.reason}
            {mock && ' With the mock controller you can use the simulated camera instead.'}
          </div>
        </div>
      ) : null}
      {showCamera ? cameraView : null}
      {!scanning && source === 'camera' && cameraError ? (
        <div className="banner">
          <div className="grow">{cameraError}</div>
        </div>
      ) : null}
      {scanning ? (
        <div className="stack">
          {rooflines.map((r) => {
            const pct = Math.min(100, Math.round(((progress.found[r.id] ?? 0) / Math.max(1, r.count)) * 100));
            return (
              <div className="stack" key={r.id}>
                <div className="row between">
                  <span className="strong">{r.name} roofline</span>
                  <span className="muted">{pct}% found</span>
                </div>
                <div className="progress" role="img" aria-label={`${r.name} roofline, ${pct} percent found`}>
                  <div style={{ width: `${pct}%` }} />
                </div>
              </div>
            );
          })}
          <div className="stack" style={{ gap: 4 }}>
            <div className="progress" role="progressbar" aria-label="Scan progress" aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.frame} style={{ height: 4 }}>
              <div style={{ width: `${progress.total ? (progress.frame / progress.total) * 100 : 0}%`, background: '#F5B544', height: 4 }} />
            </div>
            <span className="label">{leftText}</span>
          </div>
        </div>
      ) : null}
      <div className="panel" style={{ gap: 12, padding: 16, lineHeight: 1.45 }}>
        {(scanning
          ? [
              'Keep the phone still. A tripod, a fence post or the car roof all work.',
              'The lights blink in a pattern so the camera can tell each one apart.',
              'Lights hidden behind a gable or tree are filled in from their neighbors.',
            ]
          : adding
            ? [
                'Stand where you can see the lights that were hidden, with most of the other lights still in the picture: lights seen from both spots line the two scans up.',
                'Keep the phone still. A tripod, a fence post or the car roof all work.',
                'Your house photo stays as it is. Lights already on the map keep their places.',
              ]
            : [
                'Wait until after dark. Stand across the street so the whole house fits in the picture.',
                'Keep the phone still. A tripod, a fence post or the car roof all work.',
                'The lights go dark for a photo of the house, then blink in patterns for a minute or two.',
              ]
        ).map((tip, i) => (
          <div className="tip" key={i}>
            <b>{i + 1}</b>
            <span>{tip}</span>
          </div>
        ))}
      </div>
      {!scanning ? (
        <div className="stack">
          <span className="label">Lights</span>
          <Segmented<'4' | '8'>
            value={passes}
            options={[
              ['4', 'Normal'],
              ['8', 'Dense lights or far away'],
            ]}
            onChange={setPasses}
            label="Scan passes"
          />
          <p className="hint">The dense setting lights fewer bulbs at a time so neighbors do not blur together. It takes twice as long.</p>
        </div>
      ) : null}
      <div style={{ marginTop: 'auto', display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 12 }}>
        {scanning ? (
          <>
            <button className="btn" onClick={cancel} disabled={phase === 'finishing'}>
              Cancel
            </button>
            <button className="btn primary" onClick={togglePause} disabled={phase === 'finishing'}>
              {paused ? 'Resume scan' : 'Pause scan'}
            </button>
          </>
        ) : (
          <>
            <Link to="/map" className="btn">
              Back
            </Link>
            <button className="btn primary" disabled={(source === 'camera' && (!cam.ok || !cameraReady)) || !snap.controller.online} onClick={() => void run()}>
              Start scan
            </button>
          </>
        )}
      </div>
      {!scanning && !snap.controller.online ? <p className="hint">The WLED controller is offline, so the lights cannot blink.</p> : null}
    </div>
  );
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function timeLeft(s: number): string {
  if (!s) return 'Starting…';
  if (s < 50) return `About ${Math.max(5, Math.round(s / 5) * 5)} seconds left.`;
  const m = Math.round(s / 60);
  return m <= 1 ? 'About a minute left.' : `About ${m} minutes left.`;
}
