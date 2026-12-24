import { defineConfig } from 'vitest/config';
import base from './vitest.config.js';

/** The real provider programs, against a local server and with a dummy key. */
export default defineConfig({
  ...base,
  test: {
    include: ['tests/contract/**/*.test.ts'],
    testTimeout: 60_000,
  },
});
