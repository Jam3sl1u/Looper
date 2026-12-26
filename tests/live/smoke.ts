import {
  type AgentEvent,
  type AgentRole,
  agentOutputSchemas,
  ImplementationReport,
  RemediationPlan,
  ReviewResult,
} from '@reviewloop/contracts';
import type { EffectiveConfig } from '@reviewloop/config';
import { healthProblem } from '@reviewloop/core';
import type { ProviderAdapter } from '@reviewloop/core/ports';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** One for each model and access that the default profile uses. */
export const SMOKE_ROLES = ['initialReview', 'planning', 'implementation', 'followUp'] as const;
type SmokeRole = (typeof SMOKE_ROLES)[number];

const REVIEW = {
  output: agentOutputSchemas.review,
  schema: ReviewResult,
  access: 'read-only',
  task: 'Read greeting.txt. Do not judge it. Then answer with verdict READY_TO_MERGE, reviewedCommit "0", reviewedContentHash "0", the text of the file as the summary, and empty lists.',
} as const;
const TASKS = {
  initialReview: REVIEW,
  followUp: REVIEW,
  planning: {
    output: agentOutputSchemas.plan,
    schema: RemediationPlan,
    access: 'read-only',
    task: 'There is nothing to plan. Read greeting.txt, then answer with empty lists.',
  },
  implementation: {
    output: agentOutputSchemas.implementation,
    schema: ImplementationReport,
    access: 'workspace-write',
    task: 'Replace the word "Hello" in greeting.txt by "Goodbye". Then answer with outcome DONE, greeting.txt as the only changed file, and all other lists empty.',
  },
} as const;

export interface SmokeResult {
  readonly role: AgentRole;
  readonly billing: string;
  readonly requested: string;
  readonly served: string;
  readonly usage: string;
}

/** Makes one small run as the engine would. Throws if anything is not as it should be. */
export async function smoke(options: {
  readonly role: SmokeRole;
  readonly config: EffectiveConfig;
  readonly providers: Readonly<Record<'codex' | 'claude', ProviderAdapter>>;
  /** A repository with `greeting.txt`, which says "Hello world". */
  readonly workspace: string;
  readonly signal: AbortSignal;
}): Promise<SmokeResult> {
  const { role, config, providers, workspace, signal } = options;
  const { provider, model, effort } = config.agents[role];
  const { billingMode } = config.providers[provider];
  const adapter = providers[provider];
  const problem = healthProblem(await adapter.checkHealth(billingMode, signal), {
    billingMode,
    model,
    effort,
  });
  if (problem) throw new Error(`${problem.reason}: ${problem.detail}`);

  const { output: outputSchema, schema, access, task } = TASKS[role];
  const events: AgentEvent[] = [];
  const result = await adapter.run(
    {
      attemptId: `smoke-${role}`,
      role,
      model,
      effort,
      access,
      workspace,
      prompt: { system: 'You are part of a connection test. Do only what the task says.', task },
      outputSchema,
      billingMode,
      allowPaidOverage: false,
      onSpawn: () => undefined,
    },
    (event) => events.push(event),
    signal,
  );
  const report = schema.parse(result.output);
  const text = readFileSync(join(workspace, 'greeting.txt'), 'utf8').trim();
  const expected = role === 'implementation' ? 'Goodbye world' : 'Hello world';
  if (text !== expected) throw new Error(`greeting.txt says "${text}" after ${role}`);
  if ('summary' in report && !report.summary.includes('Hello world')) {
    throw new Error('the reviewer could not read greeting.txt');
  }
  const served = events.flatMap((event) => (event.kind === 'servedModel' ? [event.model] : []));
  const usage = events.flatMap((event) =>
    event.kind === 'usage'
      ? [`${event.usage.inputTokens ?? '?'} in, ${event.usage.outputTokens ?? '?'} out`]
      : [],
  );
  return {
    role,
    billing: billingMode,
    requested: `${model} (${effort})`,
    served: [...new Set(served)].join(', ') || 'not reported',
    usage: usage.join('; ') || 'not reported',
  };
}
