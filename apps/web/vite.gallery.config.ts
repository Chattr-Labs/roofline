// Builds only the public effect gallery as a static site (GitHub Pages).
//   GALLERY_BASE=/roofline/ pnpm --filter @roofline/web build:gallery
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';

export default defineConfig({
  plugins: [react()],
  base: process.env.GALLERY_BASE ?? './',
  build: {
    outDir: 'dist-gallery',
    emptyOutDir: true,
    rollupOptions: { input: { index: resolve(import.meta.dirname, 'gallery.html') } },
  },
});
