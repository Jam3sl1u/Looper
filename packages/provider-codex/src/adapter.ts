import { Codex } from '@openai/codex-sdk';
import type { AgentEventSink, BillingMode } from '@reviewloop/contracts';
import {
  type AgentRunRequest,
  type AgentRunResult,
  correctionRequest,
  type ProviderAdapter,
  ProviderError,
} from '@reviewloop/core/ports';
import { type Environment, prepareLaunch } from '@reviewloop/security';
import { classifyCodexError } from './errors.js';
import { CodexRunReader } from './events.js';
import { CAPABILITIES, checkCodex } from './health.js';
import { type CodexProgram, findCodex } from './program.js';
import { toStrictSchema } from './schema.js';
import {
  codexEnv,
  configOverrides,
  gitDirectories,
  LAUNCH_ARGS,
  SDK_PROBE,
  threadOptions,
} from './settings.js';

export interface CodexOptions {
  /** Variables to choose from. Only those on a list reach the program. */
  readonly env: Environment;
  readonly redact: (text: string) => string;
  readonly now: () => number;
  /** For tests. Otherwise the program that belongs to the SDK. */
  readonly program?: CodexProgram;
  /** For tests with a local server. Needs API billing, so that no real login can be sent to it. */
  readonly baseUrl?: string;
  readonly killAfterMs?: number;
}

/** The SDK has no field for instructions. The task marks its untrusted parts itself. */
const inputOf = ({ prompt, repair }: AgentRunRequest): string =>
  repair
    ? correctionRequest(repair.errors)
    : `# Instructions\n\n${prompt.system}\n\n# Task\n\n${prompt.task}`;

function parseAnswer(text: string | null): unknown {
  try {
    return text === null ? null : JSON.parse(text);
  } catch {
    return text; // The engine says what is wrong with it, and asks again.
  }
}

/** Runs review agents with the Codex SDK. */
export function createCodexAdapter(options: CodexOptions): ProviderAdapter {
  const { env: source, redact, now, baseUrl } = options;
  const stopIfAborted = (signal: AbortSignal): void => {
    if (signal.aborted) throw cancelled();
  };
  const cancelled = () => new ProviderError('CANCELLED', 'the run was stopped');
  const program = () => options.program ?? findCodex(source);

  async function run(
    request: AgentRunRequest,
    sink: AgentEventSink,
    signal: AbortSignal,
  ): Promise<AgentRunResult> {
    if (request.access !== 'read-only') {
      throw new ProviderError('CAPABILITY_MISSING', 'Codex is only used for reading');
    }
    if (baseUrl !== undefined && request.billingMode !== 'apiKey') {
      throw new ProviderError('CAPABILITY_MISSING', 'another address needs API billing');
    }
    stopIfAborted(signal);
    const codex = program();
    const launch = await prepareLaunch({
      command: codex.command,
      insert: LAUNCH_ARGS,
      probe: SDK_PROBE,
      onSpawn: request.onSpawn,
      ...(options.killAfterMs !== undefined && { killAfterMs: options.killAfterMs }),
    });
    const reader = new CodexRunReader(request.model);
    try {
      const sdk = new Codex({
        codexPathOverride: launch.path,
        configOverrides: configOverrides({
          billingMode: request.billingMode,
          readable: [codex.root, ...gitDirectories(request.workspace)],
        }),
        env: { ...codexEnv(source, request.billingMode, codex), ...launch.env },
        ...(baseUrl !== undefined && { baseUrl }),
      });
      const settings = threadOptions(request);
      const thread = request.repair
        ? sdk.resumeThread(request.repair.sessionId, settings)
        : sdk.startThread(settings);
      const { events } = await thread.runStreamed(inputOf(request), {
        outputSchema: toStrictSchema(request.outputSchema),
        signal,
      });
      for await (const event of events) {
        const common = reader.read(event);
        if (common) sink(common);
      }
    } catch (error) {
      const refused = launch.error();
      if (refused !== undefined) throw refused;
      stopIfAborted(signal);
      const own = reader.failure ?? reader.lastError ?? '';
      const text = error instanceof Error ? error.message : 'unknown error';
      throw classifyCodexError(own === '' ? text : own, redact, error);
    } finally {
      await launch.close();
    }
    stopIfAborted(signal);
    if (!reader.completed || reader.failure !== null) {
      const text = reader.failure ?? reader.lastError ?? 'it ended without finishing its answer';
      throw classifyCodexError(text, redact);
    }
    return { output: parseAnswer(reader.answer) };
  }

  return {
    id: 'codex',
    capabilities: () => CAPABILITIES,
    // async, so that a missing program is a rejection
    async checkHealth(configured: BillingMode, signal) {
      const codex = program();
      const env = codexEnv(source, configured, codex);
      return checkCodex({ program: codex, env, configured, source, now: now(), signal });
    },
    run,
  };
}
