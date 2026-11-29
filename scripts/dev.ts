// pnpm dev: starts the Roofline server (with the built-in mock WLED controller unless
// WLED_HOST is set) and the Vite dev server. Pass --host to make Vite listen on all interfaces.
import { spawn } from 'node:child_process';

const serverPort = process.env.PORT ?? '8080';
const webPort = process.env.WEB_PORT ?? '5173';
const extra = process.argv.slice(2);

const procs = [
  spawn('node', ['--watch', 'apps/server/src/main.ts'], {
    stdio: 'inherit',
    env: { ...process.env, PORT: serverPort, HOST: process.env.HOST ?? '127.0.0.1', WLED_HOST: process.env.WLED_HOST ?? 'mock', DATA_DIR: process.env.DATA_DIR ?? 'data/dev' },
  }),
  spawn('pnpm', ['--filter', '@roofline/web', 'exec', 'vite', '--port', webPort, ...extra], {
    stdio: 'inherit',
    env: { ...process.env, SERVER_PORT: serverPort },
  }),
];
const stop = () => {
  for (const p of procs) p.kill('SIGTERM');
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
for (const p of procs) p.on('exit', (code) => code && code !== 0 && console.error(`process exited with ${code}`));
