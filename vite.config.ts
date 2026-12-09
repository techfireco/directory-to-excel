import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'node:path';

/** Cross-origin isolation lets the in-browser OCR use several CPU threads. */
const CROSS_ORIGIN_ISOLATION = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};

export default defineConfig({
  root: path.resolve(__dirname, 'client'),
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@shared': path.resolve(__dirname, 'shared'),
    },
  },
  server: {
    port: 5173,
    headers: CROSS_ORIGIN_ISOLATION,
    proxy: {
      '/api': {
        target: 'http://localhost:3001',
        changeOrigin: true,
      },
    },
  },
  // ONNX Runtime ships its own WebAssembly; let it resolve that file itself.
  optimizeDeps: {
    exclude: ['onnxruntime-web'],
  },
  worker: {
    format: 'es',
    // ONNX Runtime re-loads its own file for each extra CPU thread; it must
    // live in its own chunk, apart from our worker's message handler.
    rollupOptions: {
      output: {
        manualChunks: (id: string) => (id.includes('onnxruntime-web') ? 'onnxruntime' : undefined),
      },
    },
  },
  preview: {
    headers: CROSS_ORIGIN_ISOLATION,
  },
  build: {
    outDir: path.resolve(__dirname, 'dist/client'),
    emptyOutDir: true,
  },
});
