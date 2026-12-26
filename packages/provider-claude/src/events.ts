import type {
  SDKMessage,
  SDKRateLimitInfo,
  SDKResultMessage,
  SDKSystemMessage,
} from '@anthropic-ai/claude-agent-sdk';
import type { AgentEvent, ProviderErrorKind } from '@reviewloop/contracts';
import type { AgentRunRequest } from '@reviewloop/core/ports';
import { kindOf } from './errors.js';
import { permissionModeFor } from './settings.js';
import { REPORT_TOOL, toolsFor } from './tool-policy.js';

export interface Failure {
  readonly kind: ProviderErrorKind;
  readonly message: string;
}

const MAX_SUMMARY = 300;
/** Claude Code writes messages of its own under this name. */
const SYNTHETIC = '<synthetic>';

/** `claude-x-20260101` and `claude-x[1m]` are the model `claude-x`. */
const baseModel = (model: string): string => model.replace(/\[1m\]$/, '').replace(/-\d{8}$/, '');
export const isSameModel = (a: string, b: string): boolean => baseModel(a) === baseModel(b);

/** The file or pattern that a tool was used with. Never the content. */
function summaryOf(input: unknown): string {
  if (typeof input !== 'object' || input === null) return '';
  const { file_path, path, pattern, glob } = input as Record<string, unknown>;
  return [file_path, pattern, glob, path]
    .filter((value) => typeof value === 'string')
    .join(' ')
    .slice(0, MAX_SUMMARY);
}

/** What the program says about itself at the start must be what was asked for. */
export function startProblem(init: SDKSystemMessage, request: AgentRunRequest): Failure | null {
  const policy = (message: string): Failure => ({ kind: 'POLICY_VIOLATION', message });
  const expected = [...toolsFor(request.access), REPORT_TOOL];
  const unexpected = init.tools.filter((tool) => !expected.includes(tool));
  if (unexpected.length > 0) return policy(`it has the tools ${unexpected.join(', ')}`);
  const missing = expected.filter((tool) => !init.tools.includes(tool));
  if (missing.length > 0) {
    return { kind: 'CAPABILITY_MISSING', message: `it lacks the tools ${missing.join(', ')}` };
  }
  if (init.mcp_servers.length > 0) {
    return policy(`it started ${init.mcp_servers.map(({ name }) => name).join(', ')}`);
  }
  // Some are part of the program itself. An installed one has a directory here, never this word.
  const plugins = init.plugins.filter(({ path }) => path !== 'builtin');
  if (plugins.length > 0) {
    const names = plugins.map(({ name, path }) => `${name} (${path})`);
    return policy(`it loaded the plugins ${names.join(', ')}`);
  }
  if (init.permissionMode !== permissionModeFor(request.access)) {
    return policy(`it runs in the permission mode ${init.permissionMode}`);
  }
  // 'none' means a login, not a key.
  const expectedSource = request.billingMode === 'subscription' ? 'none' : 'ANTHROPIC_API_KEY';
  if (init.apiKeySource !== expectedSource) {
    return {
      kind: 'AUTH_MODE_MISMATCH',
      message: `it pays with "${init.apiKeySource}" although ${request.billingMode} is configured`,
    };
  }
  return isSameModel(init.model, request.model)
    ? null
    : { kind: 'MODEL_SUBSTITUTED', message: `it uses ${init.model} instead of ${request.model}` };
}

const usageOf = (result: SDKResultMessage): AgentEvent[] =>
  Object.entries(result.modelUsage).map(([model, usage]) => ({
    kind: 'usage',
    usage: {
      model,
      inputTokens: usage.inputTokens,
      cachedInputTokens: usage.cacheReadInputTokens,
      outputTokens: usage.outputTokens,
      providerCostEstimateUsd: usage.costUSD,
      raw: { ...usage },
    },
  }));

/** Follows the messages of one run. */
export class ClaudeRunReader {
  /** The report. Null if there was none. */
  output: unknown = null;
  completed = false;
  /** The first thing that went wrong. Later messages repeat it with less detail. */
  failure: Failure | null = null;
  /** The run must not go on. */
  mustStop = false;
  /** The program said how it runs. */
  started = false;
  /** When a limit ends. */
  resetsAt: number | null = null;

  constructor(private readonly request: AgentRunRequest) {}

  read(message: SDKMessage): AgentEvent[] {
    if (message.type === 'system') {
      if (message.subtype === 'init') return this.#start(message);
      if (message.subtype === 'model_refusal_fallback') {
        this.#fail(
          'MODEL_SUBSTITUTED',
          `${message.fallback_model} took over after a refusal`,
          true,
        );
        return [{ kind: 'servedModel', model: message.fallback_model }];
      }
      if (message.subtype === 'model_refusal_no_fallback') {
        this.#fail('PROVIDER_REFUSED', message.content);
      }
      return [];
    }
    if (message.type === 'rate_limit_event') return [this.#limit(message.rate_limit_info)];
    if (message.type === 'result') return this.#finish(message);
    if (message.type !== 'assistant') return [];

    const { content, model } = message.message;
    const texts = content.flatMap((block) => (block.type === 'text' ? [block.text] : []));
    if (message.error !== undefined) {
      this.#fail(kindOf(message.error), `${message.error}: ${texts.join(' ')}`);
      return [];
    }
    if (!this.started)
      this.#fail('POLICY_VIOLATION', 'it answered before saying how it runs', true);
    const events: AgentEvent[] = [];
    if (model !== SYNTHETIC) {
      const same = isSameModel(model, this.request.model);
      if (!same) this.#fail('MODEL_SUBSTITUTED', `${model} answered`, true);
      events.push({ kind: 'servedModel', model: same ? this.request.model : model });
    }
    for (const block of content) {
      if (block.type === 'text') events.push({ kind: 'message', text: block.text });
      else if (block.type === 'tool_use') {
        events.push({ kind: 'tool', name: block.name, summary: summaryOf(block.input) });
      }
    }
    return events;
  }

  #start(init: SDKSystemMessage): AgentEvent[] {
    this.started = true;
    const problem = startProblem(init, this.request);
    if (problem) this.#fail(problem.kind, problem.message, true);
    return [{ kind: 'session', sessionId: init.session_id }];
  }

  #limit(info: SDKRateLimitInfo): AgentEvent {
    const usingPaidOverage = info.isUsingOverage === true || info.overageInUse === true;
    if (usingPaidOverage && !this.request.allowPaidOverage) {
      this.#fail('PAID_OVERAGE_DETECTED', 'it started to charge beyond the plan', true);
    }
    const limited = info.status === 'rejected' && !usingPaidOverage;
    const resetsAt = info.resetsAt === undefined ? null : Math.round(info.resetsAt * 1000);
    if (limited) {
      this.resetsAt = resetsAt;
      if (info.errorCode === 'credits_required') {
        this.#fail('PAID_OVERAGE_DETECTED', 'it can only go on with paid credits');
      } else this.#fail('RATE_LIMITED', 'the limit of the plan is reached');
    }
    return { kind: 'rateLimit', limited, resetsAt, usingPaidOverage };
  }

  #finish(result: SDKResultMessage): AgentEvent[] {
    if (result.subtype === 'success' && !result.is_error) {
      this.completed = true;
      this.output = result.structured_output ?? null;
    } else if (result.subtype === 'error_max_structured_output_retries') {
      this.#fail('INVALID_AGENT_OUTPUT', 'it could not produce a report of the right form');
    } else {
      const text = result.subtype === 'success' ? result.result : result.errors.join(' ');
      this.#fail('PROVIDER_ERROR', text === '' ? result.subtype : text);
    }
    return usageOf(result);
  }

  #fail(kind: ProviderErrorKind, message: string, mustStop = false): void {
    // What forces a stop is more important than what was noticed before.
    if (this.failure === null || (mustStop && !this.mustStop)) this.failure = { kind, message };
    this.mustStop ||= mustStop;
  }
}
