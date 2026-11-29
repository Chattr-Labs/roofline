// The only module that talks to the WLED controller. Every write is logged at debug level.

import { EventEmitter } from 'node:events';
import { createSocket, type Socket } from 'node:dgram';
import WebSocket from 'ws';
import type { WledInfo, WledStateIn, WledStateOut } from '@roofline/shared';
import type { Logger } from './log.ts';

export interface WledClientOptions {
  host: string; // "192.168.1.50" or "127.0.0.1:8090"
  ddpPort?: number;
  log: Logger;
  timeoutMs?: number;
}

export interface WledClientEvents {
  state: [WledStateIn, WledInfo | null];
  live: [Uint8Array];
  online: [boolean];
}

export class WledClient extends EventEmitter<WledClientEvents> {
  readonly host: string;
  readonly ddpPort: number;
  private log: Logger;
  private timeoutMs: number;
  private ws: WebSocket | null = null;
  private wsWanted = false;
  private liveWanted = false;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private udp: Socket | null = null;
  private ddpSeq = 1;
  private reads: Promise<unknown> = Promise.resolve();
  online = false;
  lastError: string | null = null;

  constructor(opts: WledClientOptions) {
    super();
    this.host = opts.host;
    this.ddpPort = opts.ddpPort ?? 4048;
    this.log = opts.log;
    this.timeoutMs = opts.timeoutMs ?? 4000;
  }

  get baseUrl() {
    return `http://${this.host}`;
  }

  private setOnline(v: boolean, err?: string) {
    this.lastError = v ? null : (err ?? this.lastError);
    if (this.online !== v) {
      this.online = v;
      this.emit('online', v);
    }
  }

  private async request(path: string, init: RequestInit = {}): Promise<Response> {
    try {
      const res = await fetch(`${this.baseUrl}${path}`, { ...init, signal: AbortSignal.timeout(this.timeoutMs) });
      if (!res.ok) throw new Error(`WLED ${path} returned ${res.status}`);
      this.setOnline(true);
      return res;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      this.setOnline(false, msg);
      throw e;
    }
  }

  /**
   * Reads go one at a time: given parallel requests, the controller cuts long responses short
   * (seen on v16.0.1: /json/fxdata ending at 5501 bytes). A body that still does not parse is
   * fetched again.
   */
  getJson<T>(path: string): Promise<T> {
    const run = this.reads.then(() => this.readJson<T>(path));
    this.reads = run.catch(() => {});
    return run;
  }

  private async readJson<T>(path: string, attempts = 3): Promise<T> {
    for (let i = 1; ; i++) {
      const text = await (await this.request(path)).text();
      try {
        return JSON.parse(text) as T;
      } catch (e) {
        if (i >= attempts) throw new Error(`WLED ${path} sent unreadable JSON (${text.length} bytes): ${(e as Error).message}`);
        this.log.debug(`WLED ${path} sent unreadable JSON (${text.length} bytes), retrying`);
      }
    }
  }

  getInfo() {
    return this.getJson<WledInfo>('/json/info');
  }
  getState() {
    return this.getJson<WledStateIn>('/json/state');
  }
  getEffects() {
    return this.getJson<string[]>('/json/eff');
  }
  getFxData() {
    return this.getJson<string[]>('/json/fxdata');
  }
  getPaletteNames() {
    return this.getJson<string[]>('/json/pal');
  }

  /** Every palette's colour stops, all pages of /json/palx. */
  async getPaletteColors(): Promise<Record<string, unknown>> {
    const out: Record<string, unknown> = {};
    let page = 0;
    let max = 0;
    do {
      const r = await this.getJson<{ m: number; p: Record<string, unknown> }>(`/json/palx?page=${page}`);
      Object.assign(out, r.p);
      max = r.m;
      page++;
    } while (page <= max && page < 40);
    return out;
  }

  /** Throws if the list cannot be read: callers must not mistake a failure for "no files". */
  async listFiles(): Promise<Array<{ name: string; size: number }>> {
    const list = await this.getJson<unknown>('/edit?list=/');
    if (!Array.isArray(list)) throw new Error('unexpected file list from controller');
    return list as Array<{ name: string; size: number }>;
  }

  async readFile(name: string): Promise<unknown | null> {
    try {
      return await this.getJson(`/${name.replace(/^\//, '')}`);
    } catch {
      return null;
    }
  }

  /** The one write path for state. */
  async postState(payload: WledStateOut | Record<string, unknown>): Promise<void> {
    const body = JSON.stringify(payload);
    this.log.debug(`WLED POST /json/state ${body}`);
    await this.request('/json/state', { method: 'POST', headers: { 'content-type': 'application/json' }, body });
  }

  /** Upload a file to the controller's filesystem (used for custom palettes). */
  async uploadFile(name: string, content: string): Promise<void> {
    const path = name.startsWith('/') ? name : `/${name}`;
    this.log.debug(`WLED upload ${path} ${content}`);
    const form = new FormData();
    form.append('data', new Blob([content], { type: 'application/json' }), path);
    await this.request('/upload', { method: 'POST', body: form });
  }

  // ---------- WebSocket: state pushes and live LED stream ----------

  /** Keep a WebSocket open to receive state changes (used to spot changes made outside Roofline). */
  connect() {
    this.wsWanted = true;
    this.openWs();
  }

  setLive(on: boolean) {
    this.liveWanted = on;
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ lv: on }));
  }

  private openWs() {
    if (!this.wsWanted || this.ws) return;
    const ws = new WebSocket(`ws://${this.host}/ws`, { handshakeTimeout: this.timeoutMs });
    ws.binaryType = 'nodebuffer';
    this.ws = ws;
    ws.on('open', () => {
      this.log.info(`WLED websocket connected to ${this.host}`);
      if (this.liveWanted) ws.send(JSON.stringify({ lv: true }));
    });
    ws.on('message', (data, isBinary) => {
      if (isBinary) {
        const b = data as Buffer;
        // Live stream: 'L', version, [w, h for 2D], then RGB triples.
        const header = b[1] === 2 ? 4 : 2;
        if (b.length > header && b[0] === 76) {
          const n = Math.floor((b.length - header) / 3) * 3;
          this.emit('live', new Uint8Array(b.buffer, b.byteOffset + header, n));
        }
        return;
      }
      try {
        const msg = JSON.parse(String(data));
        if (msg.state) this.emit('state', msg.state as WledStateIn, (msg.info as WledInfo) ?? null);
      } catch {
        /* ignore */
      }
    });
    const retry = () => {
      if (this.ws === ws) this.ws = null;
      if (!this.wsWanted || this.reconnectTimer) return;
      this.reconnectTimer = setTimeout(() => {
        this.reconnectTimer = null;
        this.openWs();
      }, 3000);
    };
    ws.on('close', retry);
    ws.on('error', (e) => {
      this.log.debug(`WLED websocket error: ${e.message}`);
      ws.terminate();
      retry();
    });
  }

  // ---------- DDP realtime ----------

  /**
   * Send one frame of RGB pixels over DDP (UDP). WLED shows it until its realtime timeout
   * passes without another frame, then returns to its previous state.
   */
  sendDdp(rgb: Uint8Array) {
    if (!this.udp) {
      this.udp = createSocket('udp4');
      // Without a listener a failed send (unresolvable host, no route) would crash the process.
      this.udp.on('error', (e) => this.log.warn(`DDP send failed: ${e.message}`));
    }
    const host = this.host.split(':')[0];
    const MAX = 1440; // 480 pixels per packet
    for (let offset = 0; offset < rgb.length; offset += MAX) {
      const chunk = rgb.subarray(offset, Math.min(rgb.length, offset + MAX));
      const last = offset + MAX >= rgb.length;
      const header = Buffer.alloc(10);
      header[0] = 0x40 | (last ? 0x01 : 0); // version 1, push on last packet
      header[1] = this.ddpSeq & 0x0f;
      header[2] = 0x0b; // RGB, 8 bits per channel
      header[3] = 0x01; // default output device
      header.writeUInt32BE(offset, 4);
      header.writeUInt16BE(chunk.length, 8);
      this.udp.send(Buffer.concat([header, Buffer.from(chunk)]), this.ddpPort, host, (err) => {
        if (err) this.log.warn(`DDP send failed: ${err.message}`);
      });
    }
    this.ddpSeq = (this.ddpSeq % 15) + 1;
  }

  close() {
    this.wsWanted = false;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.ws?.terminate();
    this.ws = null;
    this.udp?.close();
    this.udp = null;
  }
}
