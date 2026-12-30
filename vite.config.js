import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
export default defineConfig({
  plugins: [react()],
  build: { assetsInlineLimit: 0 }, // the page's security policy only allows fonts served as files
  // changeOrigin + a rewritten Origin satisfy the server's same-site check during `npm run dev`
  server: { host: '127.0.0.1', proxy: { '/api': { target: 'http://127.0.0.1:4321', changeOrigin: true, headers: { origin: 'http://127.0.0.1:4321' } } } },
});
