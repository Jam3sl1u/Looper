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
        find: '@reviewloop/api-client/node',
        replacement: fileURLToPath(new URL('./packages/api-client/src/node.ts', import.meta.url)),
      },
      // Exists only inside of VS Code.
      {
        find: 'vscode',
        replacement: fileURLToPath(new URL('./tests/support/vscode.ts', import.meta.url)),
      },
      {
        find: '@reviewloop/daemon',
        replacement: fileURLToPath(new URL('./apps/daemon/src/index.ts', import.meta.url)),
      },
      {
        find: /^@reviewloop\/([^/]+)$/,
        replacement: fileURLToPath(new URL('./packages/$1/src/index.ts', import.meta.url)),
      },
    ],
  },
  test: {
    include: ['packages/*/test/**/*.test.ts', 'apps/*/test/**/*.test.ts', 'tests/**/*.test.ts'],
    exclude: ['**/node_modules/**', 'tests/contract/**'],
    // Many tests start Git and sandboxed commands, which takes several seconds on macOS in CI.
    testTimeout: 60_000,
    // No test here may start a real provider program. The other two levels lift this.
    env: { REVIEWLOOP_NO_PROVIDERS: '1' },
  },
});
