import { defineConfig } from 'tsup';
// Bundle the API (and the shared core package) into one file for production.
export default defineConfig({
  entry: ['src/server.ts'],
  format: ['esm'],
  target: 'node20',
  platform: 'node',
  outDir: 'dist',
  clean: true,
  sourcemap: true,
  noExternal: ['@flowmetric/core'],
  loader: { '.sql': 'text' },
});
