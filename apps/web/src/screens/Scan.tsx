// Camera scan (HANDOFF section 8). Step 1 sets up the camera and takes the background photo;
// step 2 runs a step-locked loop (server shows pattern k, we wait, grab a frame) and decodes
// each pass as soon as its frames are in; step 3 is the map review screen.

import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { assembleMap, decodePass, makeScanPlan, type DecodedLed, type GrayImage, type PassFrames, type ScanPlan } from '@roofline/shared';
import { request, useSnap, useStore } from '../store.tsx';
import { Segmented } from '../components/common.tsx';
import {
  SCAN_RESULT_KEY,
  cameraAvailable,
  cameraGrabber,
  drawGray,
  openCamera,
  simulatedGrabber,
  type FrameGrabber,
  type StoredScanResult,
} from '../lib/camera.ts';

type Phase = 'setup' | 'scanning' | 'finishing';
type Source = 'camera' | 'simulated';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

class Cancelled extends Error {}

export function Scan() {
  const snap = useSnap();
  const { showError } = useStore();
  const navigate = useNavigate();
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

    try {
      const info = await request<{ ledCount: number; passes: number; frames: number }>('POST', '/api/scan/start', { passes: Number(passes) });
      const plan: ScanPlan = makeScanPlan(info.ledCount, info.passes);

      // Background photo with every light dark.
      await request('POST', '/api/scan/frame', { frame: -1 });
      await sleep(grabber.kind === 'camera' ? 600 : 60);
      const photo = await grabber.photo();

      const leds: DecodedLed[] = [];
      let size = { width: 0, height: 0 };
      const perPass = 2 + 2 * plan.totalBits;
      const t0 = performance.now();
      let k = 0;
      const found: Record<string, number> = {};
      const updateFound = () => {
        for (const r of snap.rooflines) found[r.id] = leds.filter((l) => l.index >= r.start && l.index < r.start + r.count).length;
      };
      const show = async (frame: number): Promise<GrayImage> => {
        await waitWhilePaused();
        lastFrameRef.current = frame;
        await request('POST', '/api/scan/frame', { frame });
        await sleep(grabber.settleMs);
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
        return im;
      };

      for (let pass = 0; pass < plan.passes; pass++) {
        const base = pass * perPass;
        const off = await show(base);
        const on = await show(base + 1);
        const bits: PassFrames['bits'] = [];
        for (let b = 0; b < plan.totalBits; b++) {
          const pos = await show(base + 2 + 2 * b);
          const neg = await show(base + 3 + 2 * b);
          bits.push({ pos, neg });
        }
        size = { width: on.width, height: on.height };
        leds.push(...decodePass(plan, { pass, off, on, bits }).leds);
        updateFound();
        setProgress((p) => ({ ...p, found: { ...found } }));
      }

      if (cancelRef.current) throw new Cancelled();
      setPhase('finishing');
      await request('POST', '/api/scan/stop');
      const map = assembleMap(
        leds,
        size.width,
        size.height,
        byStart.map((r) => ({ start: r.start, count: r.count })),
      );
      const stored: StoredScanResult = {
        points: map.points,
        estimated: map.estimated,
        outliers: map.outliers,
        seen: map.seen,
        width: size.width,
        height: size.height,
      };
      sessionStorage.setItem(SCAN_RESULT_KEY, JSON.stringify(stored));
      const up = await fetch(`/api/photo?w=${photo.width}&h=${photo.height}`, { method: 'POST', headers: { 'content-type': 'image/jpeg' }, body: photo.blob });
      if (!up.ok) showError('The background photo could not be saved.');
      // Only take the user to the review if they are still on this page.
      if (!cancelRef.current) navigate('/map?review=1');
    } catch (e) {
      await request('POST', '/api/scan/stop').catch(() => {});
      if (!(e instanceof Cancelled)) showError(`Scan stopped: ${(e as Error).message}`);
      setPhase('setup');
    } finally {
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
        <h1 style={{ fontSize: 26 }}>{scanning ? 'Scanning your rooflines' : 'Set up the camera'}</h1>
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
          : [
              'Wait until after dark. Stand across the street so the whole house fits in the picture.',
              'Keep the phone still. A tripod, a fence post or the car roof all work.',
              'The lights go dark for a photo of the house, then blink in patterns for about a minute.',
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
