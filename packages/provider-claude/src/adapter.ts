import { query } from '@anthropic-ai/claude-agent-sdk';
import type { AgentEventSink, BillingMode } from '@reviewloop/contracts';
import {
  type AgentRunRequest,
  type AgentRunResult,
  correctionRequest,
  type ProviderAdapter,
  ProviderError,
} from '@reviewloop/core/ports';
import { type Environment, SandboxError, type SandboxRunner } from '@reviewloop/security';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ClaudeRunReader } from './events.js';
import { CAPABILITIES, checkClaude } from './health.js';
import { ContainedProcess } from './process.js';
import { findClaude } from './program.js';
import { CLAUDE_HOSTS, claudeEnv, claudeOptions, claudeSandbox, policyHook } from './settings.js';
import { createToolPolicy } from './tool-policy.js';

export interface ClaudeOptions {
  /** Variables to choose from. Only those on a list reach the program. */
  readonly env: Environment;
  readonly sandbox: SandboxRunner;
  readonly redact: (text: string) => string;
  readonly now: () => number;
  /** For tests. Otherwise the program that belongs to the SDK. */
  readonly program?: string;
  /** For tests with a local server. Needs API billing, so that no real login can be sent to it. */
  readonly baseUrl?: string;
  readonly killAfterMs?: number;
}

const MAX_MESSAGE = 600;
/** What the sandbox programs print when they cannot start a command. */
const SANDBOX_FAILED = /^(bwrap|apply-seccomp|sandbox-exec): /m;

/** Runs planning and implementation agents with the Claude Agent SDK. */
export function createClaudeAdapter(options: ClaudeOptions): ProviderAdapter {
  const { env: source, sandbox, redact, now, baseUrl } = options;
  const program = () => options.program ?? findClaude(source);
  const cancelled = () => new ProviderError('CANCELLED', 'the run was stopped');
  const stopIfAborted = (signal: AbortSignal): void => {
    if (signal.aborted) throw cancelled();
  };

  /** A directory of its own, which is removed afterwards. */
  async function withTmp<T>(work: (dir: string) => Promise<T>): Promise<T> {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'rl-claude-')));
    try {
      return await work(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  async function runIn(
    tmp: string,
    request: AgentRunRequest,
    sink: AgentEventSink,
    signal: AbortSignal,
  ): Promise<AgentRunResult> {
    const claude = program();
    const env = {
      ...claudeEnv(source, request.billingMode),
      TMPDIR: tmp,
      // On macOS Claude Code ignores TMPDIR and uses /tmp, where the sandbox lets nobody write.
      CLAUDE_CODE_TMPDIR: tmp,
      ...(baseUrl !== undefined && { ANTHROPIC_BASE_URL: baseUrl }),
    };
    const hosts = baseUrl === undefined ? CLAUDE_HOSTS : [new URL(baseUrl).hostname];
    const reader = new ClaudeRunReader(request);
    const decide = createToolPolicy(request);
    const hook = policyHook(decide, (tool, reason) => {
      sink({ kind: 'warning', message: `${tool} was denied: ${reason}` });
    });

    const abortController = new AbortController();
    let contained: ContainedProcess | undefined;
    // The SDK gives the program two seconds to end by itself. That is too kind here.
    const stop = (): void => {
      void contained?.close();
      abortController.abort();
    };
    signal.addEventListener('abort', stop, { once: true });
    let thrown: unknown;
    try {
      const messages = query({
        prompt: request.repair ? correctionRequest(request.repair.errors) : request.prompt.task,
        options: {
          ...claudeOptions(request, hook),
          abortController,
          env,
          pathToClaudeCodeExecutable: claude,
          spawnClaudeCodeProcess: ({ command, args, env: complete }) => {
            contained = new ContainedProcess({
              cwd: request.workspace,
              onSpawn: request.onSpawn,
              ...(options.killAfterMs !== undefined && { killAfterMs: options.killAfterMs }),
              contain: () =>
                sandbox.wrap({
                  argv: [command, ...args],
                  env: Object.fromEntries(
                    Object.entries(complete).flatMap(([name, value]) =>
                      value === undefined ? [] : [[name, value]],
                    ),
                  ),
                  ...claudeSandbox({
                    program: claude,
                    workspace: request.workspace,
                    access: request.access,
                    tmp,
                    env,
                  }),
                  hosts,
                }),
            });
            return contained;
          },
        },
      });
      for await (const message of messages) {
        for (const event of reader.read(message)) sink(event);
        if (reader.mustStop) {
          stop();
          break;
        }
      }
    } catch (error) {
      thrown = error;
    } finally {
      signal.removeEventListener('abort', stop);
      stop();
      await contained?.close();
    }

    const refused = contained?.error;
    if (refused instanceof SandboxError) {
      throw new ProviderError('SANDBOX_UNAVAILABLE', refused.message, { cause: refused });
    }
    if (refused) throw refused;
    stopIfAborted(signal);
    const { failure, resetsAt } = reader;
    if (failure) {
      throw new ProviderError(failure.kind, describe(failure.message), {
        resetsAt: failure.kind === 'RATE_LIMITED' ? resetsAt : null,
        cause: thrown,
      });
    }
    if (thrown !== undefined || !reader.completed) {
      const why = thrown instanceof Error ? thrown.message : 'it ended without a result';
      const text = `${why} ${contained?.stderr ?? ''}`;
      if (!reader.started && SANDBOX_FAILED.test(contained?.stderr ?? '')) {
        throw new ProviderError('SANDBOX_UNAVAILABLE', describe(text), { cause: thrown });
      }
      throw new ProviderError('PROVIDER_ERROR', describe(text), { cause: thrown });
    }
    return { output: reader.output };
  }

  function describe(text: string): string {
    const clean = redact(text).replace(/\s+/g, ' ').trim();
    return `Claude: ${clean.length > MAX_MESSAGE ? `${clean.slice(0, MAX_MESSAGE)} …` : clean}`;
  }

  return {
    id: 'claude',
    capabilities: () => CAPABILITIES,
    // async, so that a missing program is a rejection
    async checkHealth(configured: BillingMode, signal) {
      const claude = program();
      const env = claudeEnv(source, configured);
      return withTmp((cwd) => checkClaude({ program: claude, env, cwd, now: now(), signal }));
    },
    async run(request, sink, signal) {
      if (baseUrl !== undefined && request.billingMode !== 'apiKey') {
        throw new ProviderError('CAPABILITY_MISSING', 'another address needs API billing');
      }
      stopIfAborted(signal);
      return withTmp((tmp) => runIn(tmp, request, sink, signal));
    },
  };
}
