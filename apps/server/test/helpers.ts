import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildApp } from '../src/app.ts';
import { createLogger, silentLogger } from '../src/log.ts';

/** A clock that runs at real speed from today's local noon, when the sample schedule has the lights off. */
function middayClock() {
  const noon = new Date();
  noon.setHours(12, 0, 0, 0);
  const offset = noon.getTime() - Date.now();
  return () => new Date(Date.now() + offset);
}

export async function startTestApp(opts: { seed?: boolean; mqttUrl?: string; debug?: boolean; password?: string; trustProxy?: number | string[]; dataDir?: string } = {}) {
  const dataDir = opts.dataDir ?? mkdtempSync(join(tmpdir(), 'roofline-test-'));
  const built = await buildApp({
    port: 0,
    host: '127.0.0.1',
    dataDir,
    wledHost: 'mock',
    seed: opts.seed ?? true,
    mqttUrl: opts.mqttUrl,
    password: opts.password,
    trustProxy: opts.trustProxy,
    logger: opts.debug ? createLogger('debug') : silentLogger,
    webDist: join(dataDir, 'no-web'),
    now: middayClock(),
  });
  await built.start();
  const addr = built.app.server.address() as { port: number };
  const base = `http://127.0.0.1:${addr.port}`;
  const api = async <T = any>(method: string, path: string, body?: unknown): Promise<T> => {
    const r = await fetch(`${base}${path}`, {
      method,
      headers: body !== undefined ? { 'content-type': 'application/json' } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const j = (await r.json()) as any;
    if (!r.ok) throw Object.assign(new Error(j.error ?? r.statusText), { status: r.status });
    return j as T;
  };
  return {
    ...built,
    base,
    api,
    mockState: () => built.mock!.state,
    dataDir,
    async close(keepData = false) {
      await built.close();
      if (!keepData) rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function until(fn: () => boolean | Promise<boolean>, ms = 3000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await fn()) return;
    await sleep(25);
  }
  throw new Error('condition not met in time');
}
