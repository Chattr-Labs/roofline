import { defineConfig } from 'vitest/config';
export default defineConfig({ test: { name: 'fx-wasm', include: ['test/**/*.test.ts'] } });
