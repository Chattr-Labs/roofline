// A fake WLED controller: enough of the JSON API, the /ws live stream, custom palette uploads
// and a DDP listener to develop every Roofline screen without hardware. Starts from responses
// recorded on a real WLED 16.0.1 controller.

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createSocket, type Socket } from 'node:dgram';
import { readFileSync } from 'node:fs';
import { WebSocketServer, type WebSocket } from 'ws';
import {
  fromWledPaletteFile,
  makeRand,
  renderLit,
  sampleHousePositions,
  simulateSegment,
  SLOT_PALETTES,
  type PaletteStop,
  type RGB,
} from '@roofline/shared';
import type { FxEngine } from '@roofline/fx-wasm';

const FIX = new URL('../fixtures/wled-16.0.1/', import.meta.url);
const fixture = (name: string) => JSON.parse(readFileSync(new URL(name, FIX), 'utf8'));

export interface MockOptions {
  httpPort?: number;
  ddpPort?: number;
  host?: string;
  /** Override the LED layout: counts per output, starting at LED 0. Default [442, 387] like the owner's house. */
  outputs?: number[];
  /** Realtime (DDP) timeout in ms. WLED default on the owner's controller is 2500. */
  realtimeTimeout?: number;
  /** Frames per second of the live stream. */
  liveFps?: number;
  log?: (msg: string) => void;
  /** Animate with WLED's real effect code when packages/fx-wasm is built (default true). */
  realEffects?: boolean;
}

type Seg = Record<string, unknown> & { id: number; start: number; stop: number };

export interface MockWled {
  http: Server;
  udp: Socket;
  port: number;
  ddpPort: number;
  state: Record<string, unknown> & { seg: Seg[] };
  /** Every POST /json/state body, newest last. */
  posts: unknown[];
  /** Current LED output (after brightness), RGB triples. */
  pixels(): Uint8Array;
  /** Simulate a power cycle: uptime restarts and the boot preset loads. */
  reboot(): void;
  /** Simulate someone using the WLED UI. */
  externalChange(patch: Record<string, unknown>): void;
  /** Render what a camera across the street would see right now (luma, 0..255). */
  camera(width: number, height: number): { width: number; height: number; data: Float32Array };
  close(): Promise<void>;
}

export async function startMockWled(opts: MockOptions = {}): Promise<MockWled> {
  const log = opts.log ?? (() => {});
  const outputs = opts.outputs ?? [442, 387];
  const ledCount = outputs.reduce((a, b) => a + b, 0);
  const info = fixture('info.json');
  info.leds.count = ledCount;
  info.leds.seglc = outputs.map(() => 1);
  info.ip = '127.0.0.1';
  info.name = 'WLED (mock)';
  const effects: string[] = fixture('eff.json');
  const fxdata: string[] = fixture('fxdata.json');
  const palNames: string[] = fixture('pal.json');
  const palx: Record<string, Array<number[] | string>> = fixture('palx-all.json');
  const files = new Map<string, string>();
  for (let i = 0; i < 4; i++) files.set(`/palette${i}.json`, readFileSync(new URL(`palette${i}.json`, FIX), 'utf8'));
  files.set('/presets.json', '{"0":{}}');
  files.set('/cfg.json', JSON.stringify(fixture('cfg-subset.json')));

  const recorded = fixture('state.json');
  const state: MockWled['state'] = { ...recorded, seg: [] };
  // Recorded controller: segment 0 "Bottom" 0..442, segment 1 "Top" 442..829.
  let start = 0;
  outputs.forEach((n, i) => {
    const base = recorded.seg[i] ?? recorded.seg[0];
    state.seg.push({ ...base, id: i, start, stop: start + n, len: n, n: base.n ?? '' });
    start += n;
  });

  const posts: unknown[] = [];
  const realtime = { until: 0, data: new Uint8Array(ledCount * 3) };
  const clients = new Set<WebSocket>();
  const live = new Set<WebSocket>();
  let t0 = Date.now();
  // Like a controller that has been running for a while; a simulated reboot resets it to 0.
  let uptimeBase = 3600;

  function customPalettes(): Array<{ id: number; stops: PaletteStop[] }> {
    const out: Array<{ id: number; stops: PaletteStop[] }> = [];
    for (let i = 0; i < 129; i++) {
      const f = files.get(`/palette${i}.json`);
      if (!f) break; // WLED stops at the first missing file
      try {
        out.push({ id: 200 - i, stops: fromWledPaletteFile(JSON.parse(f)) });
      } catch {
        break;
      }
    }
    return out;
  }

  function refreshInfo() {
    info.cpalcount = customPalettes().length;
    info.palcount = palNames.length + info.cpalcount;
    info.live = Date.now() < realtime.until;
    info.uptime = Math.floor((Date.now() - t0) / 1000) + uptimeBase;
  }

  function paletteStops(pal: number, col: RGB[]): PaletteStop[] {
    if (SLOT_PALETTES[pal]) return SLOT_PALETTES[pal]([col[0], col[1], col[2]]);
    const c = customPalettes().find((p) => p.id === pal);
    if (c) return c.stops;
    const entry = palx[String(pal)];
    if (Array.isArray(entry) && Array.isArray(entry[0])) {
      return (entry as number[][]).map(([pos, r, g, b]) => ({ pos, color: [r, g, b] as RGB }));
    }
    // "Default", random etc: use a rainbow
    return [
      { pos: 0, color: [255, 0, 0] },
      { pos: 85, color: [0, 255, 0] },
      { pos: 170, color: [0, 0, 255] },
      { pos: 255, color: [255, 0, 0] },
    ];
  }

  /** A rough stand-in for WLED's effects: right colors, plausible motion. */
  function render(now: number): Uint8Array {
    const out = new Uint8Array(ledCount * 3);
    if (now < realtime.until) {
      out.set(realtime.data);
      return out;
    }
    if (!state.on) return out;
    const master = Number(state.bri ?? 255) / 255;
    if (fx) {
      // WLED's own effect code (WebAssembly): the mock animates exactly like the controller.
      syncFx();
      const px = fx.tick(now - t0 + 1000);
      for (let i = 0; i < out.length; i++) out[i] = Math.round(px[i] * master);
      return out;
    }
    const t = (now - t0) / 1000;
    for (const s of state.seg) {
      if (!s.on || s.stop <= s.start) continue;
      const col = ((s.col as number[][]) ?? []).map((c) => [c[0] ?? 0, c[1] ?? 0, c[2] ?? 0]) as RGB[];
      while (col.length < 3) col.push([0, 0, 0]);
      simulateSegment(
        {
          fx: Number(s.fx ?? 0),
          sx: Number(s.sx ?? 128),
          ix: Number(s.ix ?? 128),
          colors: col,
          stops: paletteStops(Number(s.pal ?? 0), col),
          bri: master * (Number(s.bri ?? 255) / 255),
          on: true,
          rev: !!s.rev,
          grp: Number(s.grp ?? 1),
          spc: Number(s.spc ?? 0),
          of: Number(s.of ?? 0),
        },
        s.stop - s.start,
        t,
        out,
        s.start,
      );
    }
    return out;
  }

  // Optional real-effects engine; falls back to the approximate simulator if not built.
  let fx: FxEngine | null = null;
  let fxStateKey = '';
  let fxPaletteKey = '';
  if (opts.realEffects !== false) {
    try {
      const mod = await import('@roofline/fx-wasm');
      fx = await mod.createFxEngine(ledCount);
    } catch {
      fx = null;
    }
  }
  function syncFx() {
    if (!fx) return;
    const pk = customPalettes().map((p) => JSON.stringify(p.stops)).join('|');
    const sk = JSON.stringify(state.seg);
    if (pk !== fxPaletteKey) {
      fxPaletteKey = pk;
      fx.setCustomPalettes(Object.fromEntries(customPalettes().map((p) => [200 - p.id, JSON.parse(files.get(`/palette${200 - p.id}.json`) ?? '{}')])));
      fxStateKey = '';
      fx.setState({ seg: state.seg.map((g) => ({ ...g, pal: 0 })) as never });
    }
    if (sk !== fxStateKey) {
      fxStateKey = sk;
      fx.setState({ seg: state.seg as never });
    }
  }

  /** WLED stores `of` wrapped into 0..len-1 (json.cpp, deserializeSegment). */
  function normalizeOffset(raw: Record<string, unknown>, prev: Seg | null): Record<string, unknown> {
    if (typeof raw.of !== 'number') return raw;
    const start = typeof raw.start === 'number' ? raw.start : Number(prev?.start ?? 0);
    const stop = typeof raw.stop === 'number' ? raw.stop : Number(prev?.stop ?? 0);
    const len = Math.max(1, stop - start);
    let abs = Math.abs(Math.trunc(raw.of));
    if (abs > len - 1) abs %= len;
    return { ...raw, of: raw.of < 0 ? len - abs : abs };
  }

  function mergeState(body: Record<string, unknown>) {
    for (const [k, v] of Object.entries(body)) {
      if (k === 'seg' || k === 'v' || k === 'lv' || k === 'rmcpal') continue;
      if (k === 'on' && v === 't') state.on = !state.on;
      else state[k] = v;
    }
    if (typeof body.bri === 'number' && body.bri === 0) state.on = false;
    const segs = body.seg === undefined ? [] : Array.isArray(body.seg) ? body.seg : [body.seg];
    segs.forEach((raw: Record<string, unknown>, n: number) => {
      const id = typeof raw.id === 'number' ? raw.id : n;
      const idx = state.seg.findIndex((s) => s.id === id);
      if (raw.stop === 0) {
        if (idx >= 0) state.seg.splice(idx, 1);
        return;
      }
      // Like WLED: setting fx does not load the effect's defaults unless fxdef is true.
      raw = normalizeOffset(raw, idx >= 0 ? state.seg[idx] : null);
      if (idx >= 0) {
        Object.assign(state.seg[idx], raw, { id });
      } else if (typeof raw.start === 'number' && typeof raw.stop === 'number') {
        state.seg.push({ ...(recorded.seg[0] as Seg), ...raw, id } as Seg);
      }
      const s = state.seg.find((x) => x.id === id);
      if (s) {
        s.len = s.stop - s.start;
        if (raw.fxdef === true) {
          const d = (fxdata[Number(s.fx)] ?? '').split(';')[4] ?? '';
          for (const kv of d.split(',')) {
            const [a, b] = kv.split('=');
            if (a && b !== undefined) s[a] = Number(b);
          }
        }
        delete s.fxdef;
      }
    });
    state.seg.sort((a, b) => a.id - b.id);
    if (body.rmcpal === true) {
      const n = customPalettes().length;
      if (n > 0) files.delete(`/palette${n - 1}.json`);
    }
  }

  function broadcastState() {
    refreshInfo();
    const msg = JSON.stringify({ state: publicState(), info });
    for (const c of clients) c.send(msg);
  }

  function publicState() {
    return { ...state, ps: -1, pl: -1, seg: state.seg.map((s) => ({ ...s })) };
  }

  const http = createServer(async (req, res) => {
    try {
      await handle(req, res);
    } catch (e) {
      log(`mock error ${String(e)}`);
      res.writeHead(500).end(String(e));
    }
  });

  async function readBody(req: IncomingMessage): Promise<Buffer> {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    return Buffer.concat(chunks);
  }

  const json = (res: ServerResponse, body: unknown) => {
    res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
    res.end(JSON.stringify(body));
  };

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? '/', 'http://x');
    const p = url.pathname;
    refreshInfo();
    if (req.method === 'GET') {
      if (p === '/json/info') return json(res, info);
      if (p === '/json/state') return json(res, publicState());
      if (p === '/json/si') return json(res, { state: publicState(), info });
      if (p === '/json' || p === '/json/') return json(res, { state: publicState(), info, effects, palettes: palNames });
      if (p === '/json/eff') return json(res, effects);
      if (p === '/json/fxdata') return json(res, fxdata);
      if (p === '/json/pal') return json(res, palNames);
      if (p === '/json/palx') {
        const page = Number(url.searchParams.get('page') ?? 0);
        const ids = [...Array.from({ length: palNames.length }, (_, i) => i), ...customPalettes().map((c) => c.id)];
        const slice = ids.slice(page * 8, page * 8 + 8);
        const pOut: Record<string, unknown> = {};
        for (const id of slice) {
          const c = customPalettes().find((x) => x.id === id);
          pOut[id] = c ? c.stops.map((s) => [s.pos, ...s.color]) : palx[String(id)];
        }
        return json(res, { m: Math.ceil(ids.length / 8) - 1, p: pOut });
      }
      if (p === '/json/live') {
        const px = render(Date.now());
        const leds: string[] = [];
        for (let i = 0; i < ledCount; i++) leds.push(((px[i * 3] << 16) | (px[i * 3 + 1] << 8) | px[i * 3 + 2]).toString(16).padStart(6, '0'));
        return json(res, { leds, n: 1 });
      }
      if (p === '/edit' && url.searchParams.has('list')) {
        return json(
          res,
          [...files.entries()].map(([name, body]) => ({ name: name.slice(1), type: 'file', size: body.length })),
        );
      }
      if (p === '/camera') {
        const w = Number(url.searchParams.get('w') ?? 320);
        const h = Number(url.searchParams.get('h') ?? 160);
        const im = api.camera(w, h);
        res.writeHead(200, { 'content-type': 'application/octet-stream', 'x-width': String(im.width), 'x-height': String(im.height) });
        const bytes = new Uint8Array(im.data.length);
        for (let i = 0; i < bytes.length; i++) bytes[i] = Math.max(0, Math.min(255, Math.round(im.data[i])));
        return res.end(bytes);
      }
      if (files.has(p)) {
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(files.get(p));
      }
      res.writeHead(404).end('Not found');
      return;
    }
    if (req.method === 'POST') {
      const body = await readBody(req);
      if (p === '/json/state' || p === '/json/si' || p === '/json') {
        const parsed = JSON.parse(body.toString('utf8') || '{}');
        posts.push(parsed);
        log(`POST ${p} ${body.length} bytes`);
        mergeState(parsed);
        broadcastState();
        return json(res, parsed.v ? publicState() : { success: true });
      }
      if (p === '/upload') {
        const parsed = parseMultipart(body, String(req.headers['content-type'] ?? ''));
        if (!parsed) return res.writeHead(400).end('Bad upload');
        files.set(parsed.filename.startsWith('/') ? parsed.filename : `/${parsed.filename}`, parsed.content.toString('utf8'));
        log(`upload ${parsed.filename}`);
        broadcastState();
        res.writeHead(200).end('File Uploaded!');
        return;
      }
      if (p === '/reset') {
        res.writeHead(200).end('Rebooting...');
        return;
      }
    }
    res.writeHead(404).end('Not found');
  }

  const wss = new WebSocketServer({ noServer: true });
  http.on('upgrade', (req, socket, head) => {
    if (new URL(req.url ?? '/', 'http://x').pathname !== '/ws') return socket.destroy();
    wss.handleUpgrade(req, socket, head, (ws) => {
      clients.add(ws);
      refreshInfo();
      ws.send(JSON.stringify({ state: publicState(), info }));
      ws.on('message', (m) => {
        try {
          const body = JSON.parse(String(m));
          if (body.lv === true) live.add(ws);
          if (body.lv === false) live.delete(ws);
          const rest = { ...body };
          delete rest.lv;
          if (Object.keys(rest).length) {
            mergeState(rest);
            broadcastState();
          } else ws.send('{"success":true}');
        } catch {
          /* ignore */
        }
      });
      ws.on('close', () => {
        clients.delete(ws);
        live.delete(ws);
      });
    });
  });

  const liveTimer = setInterval(() => {
    if (live.size === 0) return;
    const px = render(Date.now());
    const frame = new Uint8Array(2 + px.length);
    frame[0] = 76; // 'L'
    frame[1] = 1;
    frame.set(px, 2);
    for (const c of live) c.send(frame);
  }, 1000 / (opts.liveFps ?? 15));

  // DDP: 10-byte header, then RGB data at byte offset given in header bytes 4..7.
  const udp = createSocket('udp4');
  let wasLive = false;
  udp.on('message', (msg) => {
    if (msg.length < 10) return;
    const flags = msg[0];
    const hasTime = (flags & 0x10) !== 0;
    const headerLen = hasTime ? 14 : 10;
    const offset = msg.readUInt32BE(4);
    const len = msg.readUInt16BE(8);
    const data = msg.subarray(headerLen, headerLen + len);
    realtime.data.set(data.subarray(0, Math.max(0, Math.min(data.length, realtime.data.length - offset))), offset);
    realtime.until = Date.now() + (opts.realtimeTimeout ?? 2500);
    if (!wasLive) {
      wasLive = true;
      broadcastState();
    }
  });
  const rtTimer = setInterval(() => {
    if (wasLive && Date.now() >= realtime.until) {
      wasLive = false;
      broadcastState();
    }
  }, 200);

  // Fake camera: LEDs at sample positions on a house outline.
  const camPositions = new Map<string, Array<{ x: number; y: number }>>();
  const camRand = makeRand(42);

  const api: MockWled = {
    http,
    udp,
    port: 0,
    ddpPort: 0,
    state,
    posts,
    pixels: () => render(Date.now()),
    reboot() {
      t0 = Date.now();
      uptimeBase = 0;
      state.on = true;
      state.seg = state.seg.slice(0, 1).map((x) => ({ ...x, fx: 115, stop: ledCount }));
      broadcastState();
    },
    externalChange(patch) {
      mergeState(patch);
      broadcastState();
    },
    camera(width, height) {
      const key = `${width}x${height}`;
      let pos = camPositions.get(key);
      if (!pos) {
        // Output 0 (lower roofline) first, like the owner's wiring.
        pos = sampleHousePositions(outputs, width, height);
        camPositions.set(key, pos);
      }
      const px = render(Date.now());
      return renderLit(
        { width, height, positions: pos, sigma: Math.max(0.8, width / 1200), peak: 200, gainJitter: 0.25, noise: 3 },
        (i) => px[i * 3] + px[i * 3 + 1] + px[i * 3 + 2] > 30,
        camRand,
      );
    },
    async close() {
      clearInterval(liveTimer);
      clearInterval(rtTimer);
      for (const c of clients) c.terminate();
      wss.close();
      await new Promise<void>((r) => http.close(() => r()));
      await new Promise<void>((r) => udp.close(() => r()));
    },
  };

  await new Promise<void>((r) => http.listen(opts.httpPort ?? 0, opts.host ?? '127.0.0.1', () => r()));
  await new Promise<void>((r) => udp.bind(opts.ddpPort ?? 0, opts.host ?? '127.0.0.1', () => r()));
  api.port = (http.address() as { port: number }).port;
  api.ddpPort = udp.address().port;
  t0 = Date.now();
  return api;
}

function parseMultipart(body: Buffer, contentType: string): { filename: string; content: Buffer } | null {
  const m = /boundary=(?:"([^"]+)"|([^;]+))/.exec(contentType);
  if (!m) return null;
  const boundary = Buffer.from(`--${m[1] ?? m[2]}`);
  const start = body.indexOf(boundary);
  if (start < 0) return null;
  const headerEnd = body.indexOf('\r\n\r\n', start);
  const headers = body.subarray(start, headerEnd).toString('utf8');
  const fn = /filename="([^"]*)"/.exec(headers);
  const end = body.indexOf(boundary, headerEnd);
  if (!fn || headerEnd < 0 || end < 0) return null;
  return { filename: fn[1], content: body.subarray(headerEnd + 4, end - 2) };
}
