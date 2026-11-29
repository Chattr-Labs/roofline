import { startMockWled } from './mock.ts';

const port = Number(process.env.MOCK_WLED_PORT ?? 8090);
const ddpPort = Number(process.env.MOCK_WLED_DDP_PORT ?? 4048);
const host = process.env.MOCK_WLED_HOST ?? '127.0.0.1';
const outputs = process.env.MOCK_WLED_OUTPUTS?.split(',').map(Number);

const mock = await startMockWled({ httpPort: port, ddpPort, host, outputs, log: (m) => console.log(`[mock-wled] ${m}`) });
console.log(`[mock-wled] listening on http://${host}:${mock.port} (DDP udp ${mock.ddpPort})`);
