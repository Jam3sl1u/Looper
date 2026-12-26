import { defineConfig } from 'vitest/config';
import base from './vitest.config.js';

if (process.env['REVIEWLOOP_LIVE'] !== '1') throw new Error('use pnpm test:live');

/** The real providers with the user's logins. Started by tests/live/start.mjs. */
export default defineConfig({
  ...base,
  test: {
    include: ['tests/live/**/*.live.ts'],
    testTimeout: 300_000,
    disableConsoleIntercept: true,
  },
});
