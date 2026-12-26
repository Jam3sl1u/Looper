#!/usr/bin/env node
import { homedir } from 'node:os';
import { runCli } from './cli.js';

const controller = new AbortController();
// The first signal stops cleanly, so that no provider program is left. A second one ends at once.
for (const name of ['SIGINT', 'SIGTERM'] as const) {
  process.on(name, () => {
    if (controller.signal.aborted) process.exit(6);
    controller.abort();
  });
}

try {
  process.exitCode = await runCli(process.argv.slice(2), {
    env: process.env,
    home: homedir(),
    signal: controller.signal,
    stdout: (text) => process.stdout.write(text),
    stderr: (text) => process.stderr.write(text),
  });
} catch (error) {
  const text = error instanceof Error ? error.message : 'unknown error';
  process.stderr.write(`Unexpected error: ${text}\n`);
  process.exitCode = 1;
}
