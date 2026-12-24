import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // The dev proxy follows the API's PORT (default 4000), so both can move together: PORT=4100 npm run dev
  server: { port: 5173, proxy: { '/api': `http://localhost:${process.env.PORT ?? 4000}` } },
  build: {
    chunkSizeWarningLimit: 1200,
    rollupOptions: { output: { manualChunks: (id) => (id.includes('echarts') || id.includes('zrender') ? 'charts' : id.includes('node_modules') ? 'vendor' : undefined) } },
  },
  test: { environment: 'jsdom', setupFiles: './src/setupTests.ts' },
});
