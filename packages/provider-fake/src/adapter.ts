import type { AgentRole, ProviderCapabilities, ProviderHealth } from '@reviewloop/contracts';
import { type AgentRunRequest, type ProviderAdapter, ProviderError } from '@reviewloop/core/ports';
import type { FakeScript } from './script.js';

export interface FakeProviderOptions {
  readonly script: FakeScript;
  readonly capabilities?: Partial<ProviderCapabilities>;
  /** Changes the healthy default. Called on every health check. */
  readonly health?: () => Partial<ProviderHealth>;
}
export interface FakeProvider extends ProviderAdapter {
  /** Every request so far, in order. */
  readonly calls: readonly AgentRunRequest[];
}

const cancelled = () => new ProviderError('CANCELLED', 'the run was aborted');
function stopIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw cancelled();
}

/** Waits, or forever when `ms` is null. Rejects on abort. */
function wait(ms: number | null, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = ms === null ? undefined : setTimeout(done, ms);
    function stop(): void {
      clearTimeout(timer);
      reject(cancelled());
    }
    function done(): void {
      signal.removeEventListener('abort', stop);
      resolve();
    }
    signal.addEventListener('abort', stop, { once: true });
    if (signal.aborted) stop();
  });
}

/** A provider that follows a script. It calls no model and starts no process. */
export function createFakeProvider(options: FakeProviderOptions): FakeProvider {
  const calls: AgentRunRequest[] = [];
  const counts = new Map<AgentRole, number>();
  const capabilities: ProviderCapabilities = {
    structuredOutput: true,
    resume: true,
    approvalCallback: false,
    reportsServedModel: true,
    reportsRateLimitReset: true,
    reportsUsage: true,
    ...options.capabilities,
  };
  return {
    id: 'fake',
    calls,
    capabilities: () => capabilities,
    checkHealth(_configured, signal) {
      if (signal.aborted) return Promise.reject(cancelled());
      return Promise.resolve({
        provider: 'fake',
        installed: true,
        version: null,
        login: 'LOGGED_IN',
        billingMode: 'subscription',
        models: null,
        capabilities,
        problems: [],
        checkedAt: 0,
        ...options.health?.(),
      });
    },
    async run(request, sink, signal) {
      calls.push(request);
      const nth = (counts.get(request.role) ?? 0) + 1;
      counts.set(request.role, nth);
      stopIfAborted(signal);
      request.onSpawn(null);
      const step = await options.script({ request, nth });
      step.events?.forEach(sink);
      if (step.delayMs !== undefined) await wait(step.delayMs, signal);
      stopIfAborted(signal);
      await step.edit?.(request.workspace);
      if (step.answer === 'hang') await wait(null, signal);
      else if ('error' in step.answer) {
        const { error, message = `scripted ${error}`, resetsAt = null } = step.answer;
        throw new ProviderError(error, message, { resetsAt });
      } else return { output: step.answer.output };
      throw cancelled();
    },
  };
}
