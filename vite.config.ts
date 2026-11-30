import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const API_PORT = Number(process.env.API_PORT ?? 5978);

export default defineConfig({
  plugins: [react()],
  server: {
    port: Number(process.env.PORT ?? 5973),
    // Listen on all interfaces so the pocket is reachable from a phone on the
    // same Wi-Fi while the Mac is awake — same as the other apps.
    host: true,
    proxy: {
      '/api': `http://localhost:${API_PORT}`,
      '/uploads': `http://localhost:${API_PORT}`,
    },
  },
  build: { outDir: 'dist', emptyOutDir: true },
});
