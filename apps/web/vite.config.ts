import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const server = `http://127.0.0.1:${process.env.SERVER_PORT ?? 8080}`;

export default defineConfig({
  plugins: [react()],
  server: {
    port: Number(process.env.WEB_PORT ?? 5173),
    // localhost and IP addresses are always allowed; add names with DEV_ALLOWED_HOSTS=a,b
    allowedHosts: ['.local', '.ts.net', ...(process.env.DEV_ALLOWED_HOSTS?.split(',').filter(Boolean) ?? [])],
    proxy: {
      '/api': { target: server, ws: true },
    },
  },
});
