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
    t.mock!.externalChange({}); // a state push carrying the current uptime (about an hour)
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
  it('stores grouping, spacing and offset and sends them to the controller', async () => {
    const r = await t.api('POST', '/api/looks', {
      name: 'Every third bulb',
      segments: { upper: { fx: 0, grp: 1, spc: 2, of: -1 }, lower: { fx: 0 } },
      sameAs: {},
    });
    expect(r.look.segments.upper).toMatchObject({ grp: 1, spc: 2, of: -1 });
    expect(r.look.segments.lower).toMatchObject({ grp: 1, spc: 0, of: 0 });
    await t.api('POST', '/api/show', { target: { kind: 'look', id: r.look.id } });
    const upper = t.mockState().seg.find((s) => s.n === 'Upper')!;
    expect([upper.grp, upper.spc, upper.of]).toEqual([1, 2, upper.stop - upper.start - 1]);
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
    expect(info.frames).toBe(96);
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

describe('review regressions', () => {
  it('never overwrites palettes it did not create when the file list cannot be read', async () => {
    const orig = await (await fetch(`http://127.0.0.1:${t.mock!.port}/palette0.json`)).text();
    const listFiles = t.engine.client.listFiles.bind(t.engine.client);
    t.engine.client.listFiles = async () => {
      throw new Error('timeout');
    };
    const pal = t.db.listPalettes()[0];
    t.db.savePalette({ ...pal, synced: false });
    await t.engine.syncPalettes();
    t.engine.client.listFiles = listFiles;
    expect(await (await fetch(`http://127.0.0.1:${t.mock!.port}/palette0.json`)).text()).toBe(orig);
  });

  it('moves a palette instead of overwriting a slot someone else now uses', async () => {
    const pal = t.db.listPalettes().find((p) => p.id === 'candy-cane')!;
    const foreign = JSON.stringify({ palette: [0, '123456', 255, '654321'] });
    const form = new FormData();
    form.append('data', new Blob([foreign]), `/palette${pal.deviceSlot}.json`);
    await fetch(`http://127.0.0.1:${t.mock!.port}/upload`, { method: 'POST', body: form });
    await t.engine.syncPalettes();
    expect(await (await fetch(`http://127.0.0.1:${t.mock!.port}/palette${pal.deviceSlot}.json`)).text()).toBe(foreign);
    const moved = t.db.listPalettes().find((p) => p.id === 'candy-cane')!;
    expect(moved.deviceSlot).not.toBe(pal.deviceSlot);
    expect(moved.synced).toBe(true);
  });

  it('refuses malformed schedule rules', async () => {
    await expect(t.api('POST', '/api/rules', { target: { kind: 'look', id: 'harvest' }, match: { kind: 'range' } })).rejects.toMatchObject({ status: 400 });
    await expect(t.api('POST', '/api/rules', { target: { kind: 'look', id: 'nope' }, match: { kind: 'always' } })).rejects.toMatchObject({ status: 400 });
  });

  it('survives a malformed rule already in the database', async () => {
    t.db.raw.prepare("INSERT INTO schedule_rule (id, priority, target, match, enabled, color) VALUES ('bad', 0, '{\"kind\":\"look\",\"id\":\"harvest\"}', '{\"kind\":\"range\"}', 1, '#fff')").run();
    const snap = await t.api('GET', '/api/snapshot');
    expect(snap.rules.some((r: { id: string }) => r.id === 'bad')).toBe(true);
  });

  it('keeps the manual pick when both rooflines are switched off on their own', async () => {
    await t.api('POST', '/api/show', { target: { kind: 'look', id: 'harvest' } });
    await t.engine.setRooflineDark('upper', true);
    await t.engine.setRooflineDark('lower', true);
    await t.engine.tick();
    expect(t.engine.lightsOn()).toBe(true);
    expect(t.db.getRuntime().dark.sort()).toEqual(['lower', 'upper']);
    expect(t.mockState().seg.every((s) => !s.on)).toBe(true);
  });

  it('puts the power back after trying a look while the lights were off', async () => {
    expect(t.engine.lightsOn()).toBe(false); // daytime in tests, schedule says off
    const look = t.db.listLooks().find((l) => l.id === 'game-day')!;
    await t.engine.tryOn('Game day', { upper: look.segments.upper }, 0.3);
    expect(t.mockState().on).toBe(true);
    await until(() => t.mockState().on === false, 2000);
    expect(t.db.getRuntime().powerOverride).toBeNull();
  });

  it('does not switch lights on when Home Assistant owns on/off', async () => {
    await t.api('PUT', '/api/settings', { powerOwner: 'home-assistant' });
    await t.api('POST', '/api/show', { target: { kind: 'look', id: 'harvest' } });
    expect(t.mockState().on).toBe(false);
    expect(t.db.getRuntime().manual).not.toBeNull();
  });

  it('keeps "same as weekdays" weekend off time across partial saves', async () => {
    await t.api('PUT', '/api/settings', { offTimeWeekend: null });
    await t.api('PUT', '/api/settings', { transition: 1 });
    expect(t.db.getSettings().offTimeWeekend).toBeNull();
  });

  it('saves morning settings and keeps them across partial saves', async () => {
    await t.api('PUT', '/api/settings', { morning: { enabled: true, on: '06:15', sunriseOffsetMinutes: 30 } });
    await t.api('PUT', '/api/settings', { morning: { on: 'nonsense' } });
    await t.api('PUT', '/api/settings', { transition: 1 });
    expect(t.db.getSettings().morning).toEqual({ enabled: true, on: '06:15', sunriseOffsetMinutes: 30 });
    const snap = await t.api('GET', '/api/snapshot');
    expect(snap.schedule.window).toMatch(/^(evening|morning)$/);
  });

  it('advances a playlist shown outside the schedule window', async () => {
    const r = await t.api('POST', '/api/playlists', { name: 'Quick', steps: [{ lookId: 'warm-white', duration: 5 }, { lookId: 'game-day', duration: 5 }], transition: 0 });
    await t.api('POST', '/api/rules', { target: { kind: 'playlist', id: r.playlist.id }, match: { kind: 'always' }, priority: -1 });
    await t.api('POST', '/api/power', { on: true }); // daytime: on by hand, outside the window
    expect(t.engine.showing().upper.lookId).toBe('warm-white');
    await until(() => t.engine.showing().upper.lookId === 'game-day', 6500);
  }, 10000);
});

describe('favorite effects', () => {
  it('starts with a starter set and stores the owner\'s picks, validated', async () => {
    expect(t.db.getSettings().favoriteEffects.length).toBeGreaterThan(0);
    const snap = await t.api('PUT', '/api/settings', { favoriteEffects: [28, 80, 80, -1, 999, 'x', 2] });
    expect(snap.settings.favoriteEffects).toEqual([28, 80, 2]);
    await t.api('PUT', '/api/settings', { transition: 1 });
    expect(t.db.getSettings().favoriteEffects).toEqual([28, 80, 2]);
  });
  it('stores starred WLED palettes, built-ins only', async () => {
    expect(t.db.getSettings().favoritePalettes.length).toBeGreaterThan(0);
    const snap = await t.api('PUT', '/api/settings', { favoritePalettes: [48, 48, 5, 2, 300, 'x', 31] });
    expect(snap.settings.favoritePalettes).toEqual([48, 31]);
    await t.api('PUT', '/api/settings', { transition: 1 });
    expect(t.db.getSettings().favoritePalettes).toEqual([48, 31]);
  });
});

describe('per-section colors', () => {
  it('shows a section in its own look', async () => {
    await t.api('PUT', '/api/map', { sections: [{ id: 'left', rooflineId: 'upper', name: 'Left gable', first: 442, last: 499 }] });
    const r = await t.api('POST', '/api/looks', {
      name: 'Green gable',
      segments: { upper: { fx: 0, colors: [[255, 0, 0]] }, lower: { fx: 0, colors: [[255, 0, 0]] } },
      sameAs: {},
      sections: { left: { fx: 0, colors: [[0, 255, 0]] }, ghost: { fx: 0 } },
    });
    expect(Object.keys(r.look.sections)).toEqual(['left']);
    await t.api('POST', '/api/show', { target: { kind: 'look', id: r.look.id } });
    const segs = t.mockState().seg.map((s) => [s.start, s.stop, (s.col as number[][])[0].join(',')]);
    expect(segs).toEqual([
      [0, 442, '255,0,0'],
      [442, 500, '0,255,0'],
      [500, 829, '255,0,0'],
    ]);
  });
});

describe('outside changes right after an apply', () => {
  it('are still noticed (rechecked after the echo window)', async () => {
    await t.api('POST', '/api/show', { target: { kind: 'look', id: 'candy-over-warm' } });
    t.mock!.externalChange({ seg: [{ id: 1, fx: 9 }] });
    await until(() => t.engine.outside.changed, 4000);
    expect(t.engine.outside.details.join()).toMatch(/fx is 9/);
  });
});

describe('manual playlist epochs', () => {
  it('a pick on one roofline does not restart the playlist on the other', async () => {
    const r = await t.api('POST', '/api/playlists', { name: 'Slow', steps: [{ lookId: 'warm-white', duration: 600 }, { lookId: 'game-day', duration: 600 }] });
    await t.api('POST', '/api/show', { target: { kind: 'playlist', id: r.playlist.id } });
    const before = t.db.getRuntime().manualSinceBy!.lower;
    await sleep(20);
    await t.api('POST', '/api/show', { target: { kind: 'look', id: 'harvest' }, rooflineIds: ['upper'] });
    expect(t.db.getRuntime().manualSinceBy!.lower).toBe(before);
    expect(t.db.getRuntime().manualSinceBy!.upper).not.toBe(before);
  });
});

describe('web review regressions (server side)', () => {
  it('trying a look on the real lights includes its section looks', async () => {
    await t.api('PUT', '/api/map', { sections: [{ id: 'left', rooflineId: 'upper', name: 'Left gable', first: 442, last: 499 }] });
    const look = { name: 'Gable test', segments: { upper: { fx: 0, colors: [[255, 0, 0]] } }, sameAs: { lower: 'upper' }, sections: { left: { fx: 0, colors: [[0, 255, 0]] } } };
    await t.api('POST', '/api/try', { look, label: 'Gable test' });
    expect(t.mockState().seg.find((s) => s.start === 442)).toMatchObject({ stop: 500 });
    t.engine.cancelTry(false);
  });

  it('refuses to delete a palette a section look uses', async () => {
    await t.api('PUT', '/api/map', { sections: [{ id: 'left', rooflineId: 'upper', name: 'Left gable', first: 442, last: 499 }] });
    const p = await t.api('POST', '/api/palettes', { name: 'Only in a section', stops: [{ pos: 0, color: [1, 2, 3] }] });
    await t.api('POST', '/api/looks', { name: 'Uses it', segments: { upper: { fx: 0 } }, sameAs: {}, sections: { left: { fx: 28, source: { kind: 'palette', paletteId: p.palette.id } } } });
    await expect(t.api('DELETE', `/api/palettes/${p.palette.id}`)).rejects.toMatchObject({ status: 409 });
  });
});

describe('scan troubleshooting frames', () => {
  const post = (path: string, body: Uint8Array) =>
    fetch(`${t.base}${path}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body });

  it('keeps frames of a recent scan only, within its frame numbers', async () => {
    expect((await post('/api/scan/debug/frame?k=0&x=0&y=0&w=2&h=2', new Uint8Array(4))).status).toBe(409);
    await t.api('POST', '/api/scan/start', { passes: 4 });
    expect((await post('/api/scan/debug/frame?k=0&x=0&y=0&w=2&h=2', new Uint8Array(4))).status).toBe(200);
    expect((await post('/api/scan/debug/frame?k=96&x=0&y=0&w=2&h=2', new Uint8Array(4))).status).toBe(400);
    await t.api('POST', '/api/scan/stop');
  });

  it('stops taking frames past the size limit', async () => {
    await t.api('POST', '/api/scan/start', { passes: 4 });
    const big = new Uint8Array(15 * 1024 * 1024);
    const codes = [];
    for (let k = 0; k < 5; k++) codes.push((await post(`/api/scan/debug/frame?k=${k}&x=0&y=0&w=1&h=1`, big)).status);
    expect(codes).toEqual([200, 200, 200, 200, 413]);
    await t.api('POST', '/api/scan/stop');
  });
});
