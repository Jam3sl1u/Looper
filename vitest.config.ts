import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    // Run workspace packages from source, so tests never see a stale build.
    alias: [
      {
        find: '@reviewloop/core/ports',
        replacement: fileURLToPath(new URL('./packages/core/src/ports/index.ts', import.meta.url)),
      },
      {
        find: /^@reviewloop\/([^/]+)$/,
        replacement: fileURLToPath(new URL('./packages/$1/src/index.ts', import.meta.url)),
      },
    ],
  },
  test: {
    include: ['packages/*/test/**/*.test.ts', 'tests/**/*.test.ts'],
    // Live provider tests get their own opt-in command in Phase 3.
    exclude: ['**/node_modules/**', 'tests/live/**'],
  },
});
