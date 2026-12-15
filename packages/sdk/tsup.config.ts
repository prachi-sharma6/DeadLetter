import { defineConfig } from 'tsup';

// Published to npm: ESM + CommonJS + type declarations, no runtime dependencies. The redaction helper from
// @deadletter/shared is bundled in (it has no imports), so the package stands alone.
export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm', 'cjs'],
  platform: 'node',
  target: 'node20',
  outDir: 'dist',
  clean: true,
  dts: { compilerOptions: { composite: false, emitDeclarationOnly: false } },
  sourcemap: true,
  noExternal: [/^@deadletter\//],
});
