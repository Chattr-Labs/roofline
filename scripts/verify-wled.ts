// Check the assumptions in HANDOFF section 6 against a real controller.
//
//   node scripts/verify-wled.ts 192.168.x.x            read-only checks
//   node scripts/verify-wled.ts 192.168.x.x --write    also write tests (lights stay off,
//                                                      state is saved first and restored after)
//
// Write tests: apply a compiled look with on:false and read it back (do effect defaults leak
// in? are extra segments removed?), and upload a temporary custom palette to the next free
// slot, check it is live without a reboot, then remove it again with {"rmcpal":true}.

import {
  compileState,
  customPaletteId,
  defaultSegmentLook,
  parseFxData,
  type Roofline,
  type WledInfo,
  type WledSegmentOut,
  type WledStateIn,
} from '@roofline/shared';

const host = process.argv[2];
const write = process.argv.includes('--write');
if (!host) {
  console.error('usage: node scripts/verify-wled.ts <controller-host> [--write]');
  process.exit(2);
}
const base = `http://${host}`;
const get = async <T>(p: string): Promise<T> => (await fetch(base + p, { signal: AbortSignal.timeout(5000) })).json() as Promise<T>;
const post = async (p: string, body: unknown) =>
  fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(5000) });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (ok: boolean, msg: string) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${msg}`);
  if (!ok) failures++;
};

const info = await get<WledInfo>('/json/info');
console.log(`WLED ${info.ver} (${info.vid}) ${info.leds.count} LEDs ${info.leds.rgbw ? 'RGBW' : 'RGB'}, maxseg ${info.leds.maxseg}`);
const effects = parseFxData(await get<string[]>('/json/eff'), await get<string[]>('/json/fxdata'));
check(effects.length === info.fxcount, `effect metadata parsed for all ${info.fxcount} effects`);
const pal = await get<string[]>('/json/pal');
check(pal[5] === '* Colors Only', `palette 5 is "* Colors Only" (got "${pal[5]}")`);
const files = await get<Array<{ name: string }>>('/edit?list=/');
const slots = files.map((f) => /^\/?palette(\d+)\.json$/.exec(f.name)?.[1]).filter(Boolean).map(Number).sort((a, b) => a - b);
console.log(`custom palette files: ${slots.map((s) => `palette${s}.json`).join(', ') || 'none'}`);
if (slots.length) {
  let page = 0;
  let max = 0;
  const ids = new Set<number>();
  do {
    const r = await get<{ m: number; p: Record<string, unknown> }>(`/json/palx?page=${page}`);
    for (const k of Object.keys(r.p)) ids.add(Number(k));
    max = r.m;
    page++;
  } while (page <= max);
  check(ids.has(customPaletteId(slots[0], info.ver)), `palette${slots[0]}.json is palette id ${customPaletteId(slots[0], info.ver)}`);
}

// Live stream format
await new Promise<void>((resolve) => {
  const ws = new WebSocket(`ws://${host}/ws`);
  ws.binaryType = 'arraybuffer';
  let frames = 0;
  let len = 0;
  ws.onopen = () => ws.send(JSON.stringify({ lv: true }));
  ws.onmessage = (e) => {
    if (typeof e.data === 'string') return;
    const b = new Uint8Array(e.data as ArrayBuffer);
    if (b[0] === 76) {
      frames++;
      len = b.length;
    }
  };
  setTimeout(() => {
    ws.send(JSON.stringify({ lv: false }));
    ws.close();
    check(frames > 5, `live stream: ${frames} frames in 2 s, ${len} bytes (expected ${2 + info.leds.count * 3})`);
    resolve();
  }, 2000);
});

if (write) {
  const saved = await get<WledStateIn>('/json/state');
  console.log(`saved current state (on=${saved.on}, ${saved.seg.length} segments)`);
  try {
    const n = info.leds.count;
    const half = Math.floor(n / 2);
    const rooflines: Roofline[] = [
      { id: 'a', name: 'Test A', start: 0, count: half, order: 0 },
      { id: 'b', name: 'Test B', start: half, count: n - half, order: 1 },
    ];
    // Chase with deliberately unusual sliders: if WLED loaded effect defaults they would differ.
    const chase = defaultSegmentLook({ fx: 28, sx: 77, ix: 33, c1: 11, c2: 22, c3: 3, o1: true, colors: [[1, 2, 3], [4, 5, 6], [7, 8, 9]] });
    const palette65 = defaultSegmentLook({ fx: 65, sx: 99, ix: 44, c1: 200, o1: false, o3: false, source: { kind: 'builtin', pal: 11 } });
    // Add an extra segment first, to check it gets removed.
    await post('/json/state', { on: false, seg: [{ id: 2, start: n - 10, stop: n }] });
    await sleep(300);
    const { state } = compileState({ rooflines, segments: { a: chase, b: palette65 }, palettes: [], power: false, brightness: 100, transition: 0, maxSegments: info.leds.maxseg, wledVersion: info.ver });
    await post('/json/state', state);
    await sleep(500);
    const back = await get<WledStateIn>('/json/state');
    check(back.on === false, 'lights stayed off');
    check(back.seg.length === 2, `extra segments removed (${back.seg.length} left)`);
    const sent = state.seg.filter((s): s is WledSegmentOut => 'fx' in s);
    for (const s of sent) {
      const d = back.seg.find((x) => x.id === s.id);
      const keys = ['start', 'stop', 'fx', 'sx', 'ix', 'c1', 'c2', 'c3', 'o1', 'o2', 'o3', 'pal'] as const;
      const diff = keys.filter((k) => d?.[k] !== s[k]).map((k) => `${k}: sent ${s[k]} got ${String(d?.[k])}`);
      check(diff.length === 0, `segment ${s.id} (${effects[s.fx].name}) read back exactly${diff.length ? ` — ${diff.join(', ')}` : ''}`);
      check(JSON.stringify(d?.col) === JSON.stringify(s.col), `segment ${s.id} colors read back exactly`);
    }

    // Custom palette upload: next free slot, live without reboot, then removed again.
    const slot = slots.length ? slots[slots.length - 1] + 1 : 0;
    const form = new FormData();
    form.append('data', new Blob([JSON.stringify({ palette: [0, 'ff0000', 127, 'ff0000', 128, '00ff00', 255, '00ff00'] })], { type: 'application/json' }), `/palette${slot}.json`);
    await fetch(`${base}/upload`, { method: 'POST', body: form });
    await sleep(800);
    const info2 = await get<WledInfo>('/json/info');
    check(info2.cpalcount === slots.length + 1, `uploaded palette${slot}.json is loaded without a reboot (cpalcount ${info.cpalcount} -> ${info2.cpalcount})`);
    await post('/json/state', { rmcpal: true });
    await sleep(800);
    const info3 = await get<WledInfo>('/json/info');
    const files3 = await get<Array<{ name: string }>>('/edit?list=/');
    check(info3.cpalcount === info.cpalcount && !files3.some((f) => f.name.replace(/^\//, '') === `palette${slot}.json`), `temporary palette removed again (cpalcount ${info3.cpalcount})`);
  } finally {
    const restore = { on: saved.on, bri: saved.bri, transition: 0, mainseg: saved.mainseg ?? 0, seg: [...saved.seg.map((s) => ({ ...s })), ...Array.from({ length: Math.max(0, info.leds.maxseg - saved.seg.length) }, (_, i) => ({ id: saved.seg.length + i, stop: 0 }))] };
    await post('/json/state', restore);
    await sleep(500);
    const after = await get<WledStateIn>('/json/state');
    check(after.seg.length === saved.seg.length && after.on === saved.on, 'original state restored');
  }
}

console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
