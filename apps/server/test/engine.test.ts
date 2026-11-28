import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  assembleMap,
  decodePass,
  makeScanPlan,
  type DecodedLed,
  type GrayImage,
  type PassFrames,
} from '@roofline/shared';
import { startTestApp, sleep, until } from './helpers.ts';

type App = Awaited<ReturnType<typeof startTestApp>>;
let t: App;

beforeEach(async () => {
  t = await startTestApp();
});
afterEach(async () => {
  await t.close();
});

const seg = (id: number) => t.mockState().seg.find((s) => s.id === id)!;

describe('applying looks', () => {
  it('sends the complete look for both rooflines', async () => {
    await t.api('POST', '/api/show', { target: { kind: 'look', id: 'candy-over-warm' } });
    const st = t.mockState();
    expect(st.on).toBe(true);
    expect(st.seg).toHaveLength(2);
    // Segment 0 is the lower roofline (LEDs 0..441), segment 1 the upper.
    expect(seg(0)).toMatchObject({ start: 0, stop: 442, fx: 0, pal: 5, n: 'Lower' });
    expect(seg(1)).toMatchObject({ start: 442, stop: 829, fx: 28, pal: 196, n: 'Upper' });
    const last = t.mock!.posts.at(-1) as Record<string, unknown>;
    expect(last).not.toHaveProperty('ps');
  });

  it('applies to the upper roofline only, keeping the lower one', async () => {
    await t.api('POST', '/api/show', { target: { kind: 'look', id: 'warm-white' } });
    await t.api('POST', '/api/show', { target: { kind: 'look', id: 'game-day' }, rooflineIds: ['upper'] });
    expect(seg(1)).toMatchObject({ fx: 28, pal: 195 });
    expect(seg(0)).toMatchObject({ fx: 0 });
    const snap = await t.api('GET', '/api/snapshot');
    expect(snap.showing.upper.lookId).toBe('game-day');
    expect(snap.showing.lower.lookId).toBe('warm-white');
  });

  it('wipes effect settings left behind by the previous look', async () => {
    await t.api('POST', '/api/show', { target: { kind: 'look', id: 'harvest' } });
    expect(seg(0).fx).toBe(80);
    await t.api('POST', '/api/show', { target: { kind: 'look', id: 'warm-white' } });
    expect(seg(0)).toMatchObject({ fx: 0, sx: 128, ix: 128, pal: 5 });
  });

  it('removes extra segments someone added in the WLED UI', async () => {
    t.mock!.externalChange({ seg: [{ id: 0, start: 0, stop: 100 }, { id: 2, start: 100, stop: 442 }] });
    expect(t.mockState().seg).toHaveLength(3);
    await t.api('POST', '/api/show', { target: { kind: 'look', id: 'warm-white' } });
    expect(t.mockState().seg.map((s) => [s.start, s.stop])).toEqual([
      [0, 442],
      [442, 829],
    ]);
  });
});

describe('changes outside Roofline', () => {
  it('flags them, does not fight them, and re-applies on request', async () => {
    await t.api('POST', '/api/show', { target: { kind: 'look', id: 'candy-over-warm' } });
    await sleep(1600); // past the own-write echo window
    const postsBefore = t.mock!.posts.length;
    t.mock!.externalChange({ seg: [{ id: 1, fx: 9 }] });
    await until(() => t.engine.outside.changed);
    expect(t.engine.outside.details.join()).toMatch(/Upper: fx is 9/);
    await t.engine.tick();
    expect(t.mock!.posts.length).toBe(postsBefore);
    expect(seg(1).fx).toBe(9);
    await t.api('POST', '/api/reapply');
    expect(seg(1).fx).toBe(28);
    expect(t.engine.outside.changed).toBe(false);
  });
});

describe('controller reboot', () => {
  it('puts the look back when the controller restarts', async () => {
    await t.api('POST', '/api/show', { target: { kind: 'look', id: 'harvest' } });
    await sleep(2100); // let the mock report an uptime above zero
    t.mock!.externalChange({}); // a state push carrying the current uptime
    await sleep(100);
    t.mock!.reboot();
    await until(() => t.mockState().seg.length === 2 && seg(0).fx === 80, 3000);
    expect(t.engine.outside.changed).toBe(false);
  });
});

describe('manual override', () => {
  it('holds until the lights turn off, then the schedule resumes', async () => {
    await t.api('POST', '/api/show', { target: { kind: 'look', id: 'harvest' } });
    let snap = await t.api('GET', '/api/snapshot');
    expect(snap.runtime.manual).not.toBeNull();
    expect(snap.showing.upper.source).toBe('manual');
    snap = await t.api('POST', '/api/power', { on: false });
    expect(t.mockState().on).toBe(false);
    expect(snap.runtime.manual).toBeNull();
    expect(snap.showing.upper.source).not.toBe('manual');
  });

  it('"Back to the schedule" clears it immediately', async () => {
    await t.api('POST', '/api/show', { target: { kind: 'look', id: 'harvest' } });
    const snap = await t.api('POST', '/api/follow');
    expect(snap.runtime.manual).toBeNull();
  });
});

describe('palettes', () => {
  it('never overwrites palettes it does not own and reuses its freed slots', async () => {
    const files = async () => (await (await fetch(`http://127.0.0.1:${t.mock!.port}/edit?list=/`)).json() as Array<{ name: string }>).map((f: { name: string }) => f.name);
    const orig = await (await fetch(`http://127.0.0.1:${t.mock!.port}/palette0.json`)).text();
    const r = await t.api('POST', '/api/palettes', {
      name: 'Hanukkah',
      stops: [
        { pos: 0, color: [0, 56, 184] },
        { pos: 255, color: [255, 255, 255] },
      ],
    });
    expect(r.palette.deviceSlot).toBe(8);
    expect(r.palette.synced).toBe(true);
    expect(await files()).toContain('palette8.json');
    expect(await (await fetch(`http://127.0.0.1:${t.mock!.port}/palette0.json`)).text()).toBe(orig);

    await t.api('DELETE', `/api/palettes/${r.palette.id}`);
    const again = await t.api('POST', '/api/palettes', { name: 'Valentines', stops: [{ pos: 0, color: [255, 0, 80] }] });
    expect(again.palette.deviceSlot).toBe(8);
  });

  it('refuses to delete a palette a look uses', async () => {
    await expect(t.api('DELETE', '/api/palettes/candy-cane')).rejects.toMatchObject({ status: 409 });
  });

  it('re-uploads an edited palette so the lights change', async () => {
    const pal = (await t.api('GET', '/api/snapshot')).palettes.find((p: { id: string }) => p.id === 'candy-cane');
    await t.api('POST', '/api/palettes', { ...pal, stops: [{ pos: 0, color: [0, 255, 0] }, { pos: 255, color: [255, 255, 255] }] });
    const file = (await (await fetch(`http://127.0.0.1:${t.mock!.port}/palette4.json`)).json()) as { palette: string[] };
    expect(file.palette[1]).toBe('00ff00');
  });
});

describe('looks API', () => {
  it('refuses to delete a look a playlist or the schedule uses', async () => {
    await expect(t.api('DELETE', '/api/looks/harvest')).rejects.toMatchObject({ status: 409 });
  });
  it('saves a new look with "Same as upper"', async () => {
    const r = await t.api('POST', '/api/looks', {
      name: 'Red',
      segments: { upper: { fx: 0, colors: [[255, 0, 0]] } },
      sameAs: { lower: 'upper' },
    });
    await t.api('POST', '/api/show', { target: { kind: 'look', id: r.look.id } });
    expect(seg(0).col).toEqual([[255, 0, 0], [0, 0, 0], [0, 0, 0]]);
    expect(seg(1).col).toEqual([[255, 0, 0], [0, 0, 0], [0, 0, 0]]);
  });
});

describe('rooflines', () => {
  it('rejects overlapping rooflines', async () => {
    await expect(
      t.api('PUT', '/api/rooflines', {
        rooflines: [
          { id: 'upper', name: 'Upper', start: 400, count: 429 },
          { id: 'lower', name: 'Lower', start: 0, count: 442 },
        ],
      }),
    ).rejects.toMatchObject({ status: 400 });
  });
});

describe('try on the real lights', () => {
  it('shows a look briefly and puts the previous one back', async () => {
    await t.api('POST', '/api/show', { target: { kind: 'look', id: 'warm-white' } });
    const look = (await t.api('GET', '/api/snapshot')).looks.find((l: { id: string }) => l.id === 'game-day');
    await t.engine.tryOn('Game day', { upper: look.segments.upper, lower: look.segments.upper }, 0.4);
    expect(seg(1).fx).toBe(28);
    await until(() => seg(1).fx === 0, 2000);
  });
});

describe('playlists', () => {
  it('runs steps on the server', async () => {
    const r = await t.api('POST', '/api/playlists', {
      name: 'Quick',
      steps: [
        { lookId: 'warm-white', duration: 5 },
        { lookId: 'game-day', duration: 5 },
      ],
      transition: 0,
    });
    await t.api('POST', '/api/show', { target: { kind: 'playlist', id: r.playlist.id } });
    expect(seg(1).fx).toBe(0);
    await until(() => seg(1).fx === 28, 6500);
    const snap = await t.api('GET', '/api/snapshot');
    expect(snap.showing.upper.playlist.stepIndex).toBe(1);
  }, 10000);
});

describe('camera scan, end to end through DDP and the mock camera', () => {
  it('maps every LED close to where the mock camera sees it', async () => {
    const W = 1000;
    const H = 500;
    const info = await t.api('POST', '/api/scan/start', { passes: 4 });
    expect(info.frames).toBe(80);
    const plan = makeScanPlan(info.ledCount, info.passes);
    const grab = async (k: number): Promise<GrayImage> => {
      await t.api('POST', '/api/scan/frame', { frame: k });
      await sleep(5);
      const r = await fetch(`${t.base}/api/dev/camera?w=${W}&h=${H}`);
      const b = new Uint8Array(await r.arrayBuffer());
      return { width: W, height: H, data: Float32Array.from(b) };
    };
    const leds: DecodedLed[] = [];
    let k = 0;
    for (let pass = 0; pass < plan.passes; pass++) {
      const pf: PassFrames = { pass, off: await grab(k++), on: await grab(k++), bits: [] };
      for (let b = 0; b < plan.totalBits; b++) pf.bits.push({ pos: await grab(k++), neg: await grab(k++) });
      leds.push(...decodePass(plan, pf).leds);
    }
    await t.api('POST', '/api/scan/stop');
    const map = assembleMap(leds, W, H, [
      { start: 0, count: 442 },
      { start: 442, count: 387 },
    ]);
    expect(map.seen).toBeGreaterThan(780);
    // Compare with the sample map (same outline the mock camera uses).
    const truth = new Map(t.db.listMapPoints().map((p) => [p.index, p]));
    let far = 0;
    for (const p of map.points) {
      const q = truth.get(p.index)!;
      if (Math.hypot((p.x - q.x) * W, (p.y - q.y) * H) > 3) far++;
    }
    expect(far).toBeLessThan(20);
    // After the scan the look comes back.
    await until(() => t.mock!.posts.length > 0 && t.mockState().seg.length === 2, 3000);
  }, 30000);
});

describe('cross-site protection', () => {
  it('refuses writes from another origin', async () => {
    const r = await fetch(`${t.base}/api/power`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain', origin: 'https://evil.example' },
      body: '{"on":true}',
    });
    expect(r.status).toBe(403);
  });
  it('allows same-origin writes', async () => {
    const r = await fetch(`${t.base}/api/follow`, { method: 'POST', headers: { origin: t.base } });
    expect(r.status).toBe(200);
  });
});

describe('default host allowlist', async () => {
  const { defaultHostAllowed } = await import('../src/routes.ts');
  it('accepts IPs and local names, refuses public domains', () => {
    for (const ok of ['192.168.1.20', '::1', 'localhost', 'roofline.local', 'box.taile1234.ts.net', 'nas']) expect(defaultHostAllowed(ok), ok).toBe(true);
    for (const bad of ['evil.example.com', 'rebind.attacker.net']) expect(defaultHostAllowed(bad), bad).toBe(false);
  });
});
