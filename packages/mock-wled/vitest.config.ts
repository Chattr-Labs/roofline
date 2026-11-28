import { defineConfig } from 'vitest/config';
export default defineConfig({ test: { name: 'mock-wled', include: ['test/**/*.test.ts'] } });
