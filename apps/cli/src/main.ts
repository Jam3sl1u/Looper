#!/usr/bin/env node
import { homedir } from 'node:os';
import { createInterface } from 'node:readline/promises';
import { runCli } from './cli.js';
import { plain } from './text.js';

const controller = new AbortController();
// The first signal stops cleanly, so that no provider program is left. A second one ends at once.
for (const name of ['SIGINT', 'SIGTERM'] as const) {
  process.on(name, () => {
    if (controller.signal.aborted) process.exit(6);
    controller.abort();
  });
}

async function ask(question: string): Promise<string> {
  const lines = createInterface({ input: process.stdin, output: process.stderr });
  // On a terminal, Ctrl-C arrives here while the question is open.
  lines.on('SIGINT', () => {
    controller.abort();
  });
  try {
    return await lines.question(question, { signal: controller.signal });
  } finally {
    lines.close();
  }
}

try {
  process.exitCode = await runCli(process.argv.slice(2), {
    env: process.env,
    home: homedir(),
    cwd: process.cwd(),
    ...(process.stdin.isTTY && process.stderr.isTTY && { ask }),
    signal: controller.signal,
    stdout: (text) => process.stdout.write(text),
    stderr: (text) => process.stderr.write(text),
  });
} catch (error) {
  const text = error instanceof Error ? error.message : 'unknown error';
  process.stderr.write(`Unexpected error: ${plain(text)}\n`);
  process.exitCode = 1;
}
