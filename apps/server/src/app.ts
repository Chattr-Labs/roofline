import Fastify, { type FastifyServerOptions } from 'fastify';
import fastifyStatic from '@fastify/static';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startMockWled, type MockWled } from '@roofline/mock-wled';
import { createAuth, newSecret } from './auth.ts';
import { openDb } from './db.ts';
import { Engine } from './engine.ts';
import { createLogger, type Logger } from './log.ts';
import { registerRoutes } from './routes.ts';
import { seedSampleContent, seedSampleMap } from './seed.ts';
import { WledClient } from './wled-client.ts';
import { startMqttBridge, type MqttBridge } from './mqtt.ts';

export interface AppConfig {
  port: number;
  host: string;
  dataDir: string;
  /** Controller address, or "mock" to run the built-in fake controller. */
  wledHost: string;
  wledDdpPort?: number;
  mqttUrl?: string;
  mqttPrefix?: string;
  /** Host names the server answers to (comma-separated ALLOWED_HOSTS). Empty = any. */
  allowedHosts?: string[];
  /** If set, the app asks for this password (ROOFLINE_PASSWORD or ROOFLINE_PASSWORD_FILE). */
  password?: string;
  /** Fastify trustProxy (TRUST_PROXY): a hop count or proxy addresses. Lets the sign-in limit see visitors' own addresses. */
  trustProxy?: number | string[];
  logLevel?: string;
  /** Seed sample looks/palettes/schedule when the database is empty. */
  seed?: boolean;
  webDist?: string;
  applyOnStart?: boolean;
  logger?: Logger;
  /** Clock for the schedule; tests set it. */
  now?: () => Date;
}

export function configFromEnv(env = process.env): AppConfig {
  return {
    port: Number(env.PORT ?? 8080),
    host: env.HOST ?? '0.0.0.0',
    dataDir: env.DATA_DIR ?? resolve('data'),
    wledHost: env.WLED_HOST ?? 'mock',
    wledDdpPort: env.WLED_DDP_PORT ? Number(env.WLED_DDP_PORT) : undefined,
    mqttUrl: env.MQTT_URL || undefined,
    mqttPrefix: env.MQTT_PREFIX || undefined,
    allowedHosts: env.ALLOWED_HOSTS ? env.ALLOWED_HOSTS.split(',').map((h) => h.trim()).filter(Boolean) : undefined,
    password: env.ROOFLINE_PASSWORD || (env.ROOFLINE_PASSWORD_FILE ? readFileSync(env.ROOFLINE_PASSWORD_FILE, 'utf8').trim() : '') || undefined,
    trustProxy: parseTrustProxy(env.TRUST_PROXY),
    logLevel: env.LOG_LEVEL ?? 'info',
    seed: env.SEED !== '0',
    applyOnStart: env.APPLY_ON_START !== '0',
  };
}

/** TRUST_PROXY: a hop count or the proxies' addresses. Not "true", which believes any client's claimed address. */
function parseTrustProxy(v: string | undefined): AppConfig['trustProxy'] {
  if (!v) return undefined;
  if (/^(true|false)$/i.test(v.trim())) {
    throw new Error('TRUST_PROXY must be the number of proxies in front of Roofline (usually 1) or their addresses, not true/false: "true" would let anyone fake their address');
  }
  if (/^\d+$/.test(v.trim())) return Number(v);
  return v.split(',').map((s) => s.trim()).filter(Boolean);
}

/** A hop count means: trust that many proxies nearest this server. */
function trustProxyOption(v: AppConfig['trustProxy']): FastifyServerOptions['trustProxy'] {
  return typeof v === 'number' ? (_addr: string, hop: number) => hop < v : (v ?? false);
}

export async function buildApp(cfg: AppConfig) {
  const log = cfg.logger ?? createLogger(cfg.logLevel);
  mkdirSync(cfg.dataDir, { recursive: true });

  let mock: MockWled | null = null;
  let host = cfg.wledHost;
  let ddpPort = cfg.wledDdpPort;
  if (host === 'mock') {
    mock = await startMockWled({ log: (m) => log.debug(`[mock] ${m}`) });
    host = `127.0.0.1:${mock.port}`;
    ddpPort = mock.ddpPort;
    log.info(`Using the built-in mock WLED controller at ${host}`);
  }

  const db = openDb(join(cfg.dataDir, 'roofline.db'));
  const client = new WledClient({ host, ddpPort, log });
  const engine = new Engine({ db, client, log, mock: !!mock, applyOnStart: cfg.applyOnStart, now: cfg.now });

  const options: FastifyServerOptions = { logger: false, bodyLimit: 4 * 1024 * 1024, forceCloseConnections: true, trustProxy: trustProxyOption(cfg.trustProxy) };
  const app = Fastify(options);
  const auth = createAuth({
    password: cfg.password,
    secret: () => {
      let s = db.getKv<string | null>('authSecret', null);
      if (!s) db.setKv('authSecret', (s = newSecret()));
      return s;
    },
  });
  if (auth.required) log.info('Password required (ROOFLINE_PASSWORD is set)');
  registerRoutes(app, { engine, dataDir: cfg.dataDir, mockUrl: mock ? `http://${host}` : null, allowedHosts: cfg.allowedHosts, auth });

  const here = fileURLToPath(new URL('.', import.meta.url));
  const webDist = cfg.webDist ?? resolve(here, '../../web/dist');
  if (existsSync(webDist)) {
    await app.register(fastifyStatic, { root: webDist, wildcard: false });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/')) return reply.status(404).send({ error: 'Not found' });
      return reply.sendFile('index.html');
    });
  }

  // First connection creates rooflines from the controller; then seed sample content.
  try {
    await engine.refreshDevice();
  } catch (e) {
    log.warn(`Could not reach WLED at ${host}: ${(e as Error).message}`);
  }
  if (cfg.seed && seedSampleContent(db)) {
    log.info('Added sample looks, palettes, schedule and playlist');
    await engine.syncPalettes().catch(() => {});
  }
  if (mock) seedSampleMap(db);

  let mqtt: MqttBridge | null = null;
  if (cfg.mqttUrl) mqtt = startMqttBridge({ url: cfg.mqttUrl, prefix: cfg.mqttPrefix, engine, log });

  return {
    app,
    engine,
    db,
    mock,
    mqtt,
    async start() {
      await engine.start();
      await app.listen({ port: cfg.port, host: cfg.host });
      log.info(`Roofline listening on http://${cfg.host}:${cfg.port}`);
    },
    async close() {
      engine.stop();
      await mqtt?.close();
      await app.close();
      client.close();
      engine.removeAllListeners();
      await engine.idle();
      await mock?.close();
      db.close();
    },
  };
}
