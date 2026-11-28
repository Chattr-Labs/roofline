import { buildApp, configFromEnv } from './app.ts';

const app = await buildApp(configFromEnv());
await app.start();

const shutdown = async () => {
  await app.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
