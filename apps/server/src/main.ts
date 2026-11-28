import { buildApp, configFromEnv } from './app.ts';

const app = await buildApp(configFromEnv());
await app.start();

const shutdown = async () => {
  setTimeout(() => process.exit(0), 3000).unref();
  await app.close().catch(() => {});
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
