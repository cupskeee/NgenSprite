import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The same bundle is served by the native engine (studio) and deployable as a static site
// (landing page + No Local Engine browser studio).
// NGS_ORT=wasm builds the in-browser LiliPixel runtime against the WASM-only onnxruntime build
// (14.5 MB wasm) instead of the WebGPU-capable one (28.7 MB). Default: webgpu. The hosted site keeps
// webgpu and splits the large wasm into parts instead (scripts/split-assets.mjs, run by build:site).
const ORT_FLAVOR = process.env.NGS_ORT === 'wasm' ? 'wasm' : 'webgpu';
const ortAlias = ORT_FLAVOR === 'wasm'
  ? [
      { find: /^onnxruntime-web\/webgpu$/, replacement: 'onnxruntime-web/wasm' },
      { find: /^onnxruntime-web\/ort-wasm-simd-threaded\.asyncify\.wasm/, replacement: 'onnxruntime-web/ort-wasm-simd-threaded.wasm' },
      { find: /^onnxruntime-web\/ort-wasm-simd-threaded\.asyncify\.mjs/, replacement: 'onnxruntime-web/ort-wasm-simd-threaded.mjs' },
    ]
  : [];

export default defineConfig({
  plugins: [react()],
  define: { __ORT_FLAVOR__: JSON.stringify(ORT_FLAVOR) },
  resolve: { alias: ortAlias },
  base: './',
  build: { outDir: 'dist', assetsDir: 'assets-ui', sourcemap: true, target: 'es2022', chunkSizeWarningLimit: 4000 },
  worker: { format: 'es' },
  optimizeDeps: { exclude: ['onnxruntime-web'] },
  // Cross-origin isolation (multithreaded WASM). Static hosts should send the same two headers.
  preview: { headers: { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' } },
  server: {
    headers: { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' },
    port: 5173,
    proxy: { '/api': 'http://127.0.0.1:7860', '/mcp': 'http://127.0.0.1:7860' },
  },
  test: { environment: 'node', include: ['src/**/*.test.ts'] },
} as never);
