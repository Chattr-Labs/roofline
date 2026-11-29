import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { silentLogger } from '../src/log.ts';
import { WledClient } from '../src/wled-client.ts';

// Behaves like the real controller: long responses are cut short while another request is in flight.
let server: Server;
async function startController(opts: { brokenFirst?: number } = {}) {
  const body = JSON.stringify(Array.from({ length: 400 }, (_, i) => `Effect ${i}@;;;1`));
  let inFlight = 0;
  let maxInFlight = 0;
  let broken = opts.brokenFirst ?? 0;
  server = createServer((_req, res) => {
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    const crowded = inFlight > 1;
    setTimeout(() => {
      const cut = crowded || broken-- > 0;
      res.setHeader('content-type', 'application/json');
      res.end(cut ? body.slice(0, 5501) : body);
      inFlight--;
    }, 20);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  return { host: `127.0.0.1:${port}`, maxInFlight: () => maxInFlight };
}

afterEach(() => new Promise<void>((r) => server.close(() => r())));

describe('WLED reads', () => {
  it('sends one read at a time, so the controller does not truncate responses', async () => {
    const c = await startController();
    const client = new WledClient({ host: c.host, log: silentLogger });
    const results = await Promise.all([client.getEffects(), client.getFxData(), client.getPaletteNames()]);
    expect(results.map((r) => r.length)).toEqual([400, 400, 400]);
    expect(c.maxInFlight()).toBe(1);
    client.close();
  });

  it('fetches a truncated response again', async () => {
    const c = await startController({ brokenFirst: 2 });
    const client = new WledClient({ host: c.host, log: silentLogger });
    expect(await client.getFxData()).toHaveLength(400);
    client.close();
  });

  it('gives up after three unreadable responses, and later reads still run', async () => {
    const c = await startController({ brokenFirst: 3 });
    const client = new WledClient({ host: c.host, log: silentLogger });
    await expect(client.getFxData()).rejects.toThrow(/unreadable JSON \(5501 bytes\)/);
    expect(await client.getEffects()).toHaveLength(400);
    client.close();
  });
});
