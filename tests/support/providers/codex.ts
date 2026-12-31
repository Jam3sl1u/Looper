import type { CodexProgram } from '@reviewloop/provider-codex';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeTmpDir } from '../tmp-dir.js';

export interface CodexRun {
  /** Lines of output. Objects are printed as JSON. */
  readonly lines: readonly unknown[];
  readonly stderr?: string;
  readonly exit?: number;
  /** Ignores SIGTERM and never ends, with a child process. */
  readonly hang?: boolean;
}
export interface CodexPlan {
  /** What `login status` says. */
  readonly login?: string;
  readonly loginExit?: number;
  readonly models?: readonly string[];
  readonly modelsText?: string;
  /** One for each run. The last one repeats. */
  readonly runs?: readonly CodexRun[];
}
export interface CodexCall {
  readonly args: readonly string[];
  readonly stdin: string;
  readonly schema: unknown;
  readonly env: Readonly<Record<string, string>>;
  readonly pids: readonly number[];
}

/** A program that behaves like Codex, for the adapter to start. */
export function makeCodexProgram(plan: CodexPlan = {}) {
  const root = makeTmpDir();
  const file = join(root, 'plan.json');
  writeFileSync(file, JSON.stringify({ runs: [], ...plan }));
  const script = join(import.meta.dirname, 'codex-program.mjs');
  const program: CodexProgram = {
    command: [process.execPath, script, file],
    root,
    pathDirs: ['/codex-helpers'],
  };
  return {
    program,
    /** Decides what every run from now on does. */
    setRun(run: CodexRun): void {
      writeFileSync(file, JSON.stringify({ ...plan, runs: [run] }));
    },
    calls: (): CodexCall[] =>
      existsSync(`${file}.log`)
        ? readFileSync(`${file}.log`, 'utf8')
            .trim()
            .split('\n')
            .map((line) => JSON.parse(line) as CodexCall)
        : [],
  };
}

export const THREAD = { type: 'thread.started', thread_id: 'thread-1' };
export const say = (text: string) => ({
  type: 'item.completed',
  item: { id: 'i', type: 'agent_message', text },
});
export const DONE = {
  type: 'turn.completed',
  usage: { input_tokens: 10, cached_input_tokens: 4, output_tokens: 3 },
};
/** A run that ends with this answer. */
export const codexAnswer = (output: unknown): CodexRun => ({
  lines: [THREAD, { type: 'turn.started' }, say(JSON.stringify(output)), DONE],
});
export const codexFailure = (message: string): CodexRun => ({
  lines: [THREAD, { type: 'turn.failed', error: { message } }],
  exit: 1,
});
