import type { SandboxCommand, SandboxRunner } from '@reviewloop/security';
import { quoteArgs } from '@reviewloop/security';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeTmpDir } from '../tmp-dir.js';

export interface ToolUse {
  readonly name: string;
  readonly input: Readonly<Record<string, unknown>>;
}
export interface ClaudeRun {
  /** Changes what the program says about itself at the start. */
  readonly init?: Readonly<Record<string, unknown>>;
  readonly noInit?: boolean;
  /** Asks the hook for each of these, and does it if allowed. */
  readonly useTools?: readonly ToolUse[];
  /** Strings are printed as they are. `$MODEL` stands for the requested model. */
  readonly messages: readonly unknown[];
  readonly stderr?: string;
  readonly exit?: number;
  /** Ignores SIGTERM and never ends, with a child process. */
  readonly hang?: boolean;
}
export interface ClaudePlan {
  /** What `auth status` says. */
  readonly auth?: unknown;
  readonly models?: readonly string[];
  /** Needed for `lastPid`. */
  readonly recordPid?: boolean;
  /** Changes the answer to the first request of the SDK. */
  readonly initialize?: object;
  /** One for each run. The last one repeats. */
  readonly runs?: readonly ClaudeRun[];
}
export interface ClaudeCall {
  readonly args: readonly string[];
  readonly prompt: unknown;
  readonly system: unknown;
  readonly env: Readonly<Record<string, string>>;
  /** Whether each use of a tool was allowed. */
  readonly tools: readonly boolean[];
  readonly pids: readonly number[];
}

/** A program that behaves like Claude, for the adapter to start. */
export function makeClaudeProgram(plan: ClaudePlan = {}) {
  const root = makeTmpDir();
  const file = join(root, 'plan.json');
  writeFileSync(file, JSON.stringify({ runs: [], ...plan }));
  const program = join(root, 'claude');
  const script = join(import.meta.dirname, 'claude-program.mjs');
  const command = quoteArgs([process.execPath, script, file]);
  writeFileSync(program, `#!/bin/sh\nexec ${command} "$@"\n`, { mode: 0o755 });
  return {
    program,
    root,
    /** The process that was started last. Needs `recordPid`. */
    lastPid: () => Number(readFileSync(`${file}.pid`, 'utf8')),
    /** Decides what every run from now on does. */
    setRun(run: ClaudeRun): void {
      writeFileSync(file, JSON.stringify({ ...plan, runs: [run] }));
    },
    calls: (): ClaudeCall[] =>
      existsSync(`${file}.log`)
        ? readFileSync(`${file}.log`, 'utf8')
            .trim()
            .split('\n')
            .map((line) => JSON.parse(line) as ClaudeCall)
        : [],
  };
}

/** Contains nothing, and records what it was asked to contain. */
export function makeOpenSandbox(): SandboxRunner & { readonly commands: SandboxCommand[] } {
  const commands: SandboxCommand[] = [];
  return {
    name: 'none',
    commands,
    check: () => ({ ok: true, problems: [] }),
    wrap(command) {
      commands.push(command);
      return Promise.resolve({ argv: command.argv, env: command.env, release: () => undefined });
    },
    close: () => Promise.resolve(),
  };
}

const usage = { input_tokens: 10, output_tokens: 3 };
export const assistant = (
  text: string,
  more: { readonly model?: string; readonly error?: string } = {},
) => ({
  type: 'assistant',
  parent_tool_use_id: null,
  message: {
    id: 'm',
    type: 'message',
    role: 'assistant',
    model: more.model ?? '$MODEL',
    content: [{ type: 'text', text }],
    usage,
  },
  ...(more.error !== undefined && { error: more.error }),
});
export const claudeResult = (change: Readonly<Record<string, unknown>> = {}) => ({
  type: 'result',
  subtype: 'success',
  is_error: false,
  duration_ms: 1,
  duration_api_ms: 1,
  num_turns: 1,
  result: '',
  stop_reason: 'end_turn',
  total_cost_usd: 0.01,
  usage,
  modelUsage: {
    $MODEL: { inputTokens: 10, outputTokens: 3, cacheReadInputTokens: 4, costUSD: 0.01 },
  },
  permission_denials: [],
  ...change,
});
/** A run that ends with this report. */
export const claudeAnswer = (output: unknown, useTools?: readonly ToolUse[]): ClaudeRun => ({
  ...(useTools && { useTools }),
  messages: [assistant('Here is the report.'), claudeResult({ structured_output: output })],
});
/** How Claude reports that the service refused: a message with a code, then a failed result. */
export const claudeFailure = (error: string, text: string): ClaudeRun => ({
  messages: [
    assistant(text, { model: '<synthetic>', error }),
    claudeResult({ is_error: true, result: text }),
  ],
  exit: 1,
});
export const rateLimit = (info: Readonly<Record<string, unknown>>) => ({
  type: 'rate_limit_event',
  rate_limit_info: info,
});
