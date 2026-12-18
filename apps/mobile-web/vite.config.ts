import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const host = process.env.NEXUS_HOST ?? 'http://127.0.0.1:4477';

export default defineConfig({
  plugins: [react()],
  build: { outDir: 'dist', emptyOutDir: true, target: 'es2020' },
  server: {
    host: true,
    port: 5173,
    proxy: { '/v1': { target: host, ws: true, changeOrigin: false } },
  },
});
