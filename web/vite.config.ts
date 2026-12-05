import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The same bundle is served by the native engine (studio) and deployable as a static site
// (landing page + No Local Engine browser studio).
export default defineConfig({
  plugins: [react()],
  base: './',
  build: { outDir: 'dist', assetsDir: 'assets-ui', sourcemap: true, target: 'es2022', chunkSizeWarningLimit: 4000 },
  worker: { format: 'es' },
  optimizeDeps: { exclude: ['onnxruntime-web'] },
  server: {
    port: 5173,
    proxy: { '/api': 'http://127.0.0.1:7860', '/mcp': 'http://127.0.0.1:7860' },
  },
  test: { environment: 'node', include: ['src/**/*.test.ts'] },
} as never);
