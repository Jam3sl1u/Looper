import {
  AgentRole,
  BillingMode,
  Effort,
  ProviderId,
  Severity,
  Sha256,
} from '@reviewloop/contracts';
import { z } from 'zod';
import { StorageError } from './error.js';

const Command = z.object({
  name: z.string(),
  argv: z.array(z.string()).min(1),
  network: z.union([z.boolean(), z.array(z.string())]),
  env: z.array(z.string()),
  timeout: z.number().positive().nullable(),
});
const Agent = z.object({ provider: ProviderId, model: z.string().min(1), effort: Effort });
const count = z.int().positive();
const ms = z.number().positive();

/**
 * The settings the engine reads from a job's frozen configuration. Other settings are ignored. The
 * config package owns the format; a test checks that this still fits.
 */
export const JobConfig = z.object({
  config: z.object({
    agents: z.object({
      initialReview: Agent,
      planning: Agent,
      implementation: Agent,
      followUp: Agent,
      finalVerification: Agent.extend({ policy: z.enum(['off', 'risk-based', 'always']) }),
    } satisfies Record<AgentRole, z.ZodType>),
    providers: z.record(z.string(), z.object({ billingMode: BillingMode })),
    workflow: z.object({
      maxIterations: count,
      maxRepeatedFindingAttempts: count,
      minimumActionableSeverity: Severity,
    }),
    limits: z.object({
      maxChangedFiles: count,
      maxChangedLines: count,
      maxFinalReviews: count,
      jobActiveTime: ms,
    }),
    timeouts: z.object({
      review: ms,
      planning: ms,
      implementation: ms,
      check: ms,
      setup: ms,
      healthProbe: ms,
    }),
    riskTriggers: z.object({
      iterations: count,
      changedLines: count,
      changedFiles: count,
      severity: Severity,
    }),
    findings: z.object({ sameThreshold: z.number(), possibleDuplicateThreshold: z.number() }),
    validation: z.object({ allowWaivingNewFailures: z.boolean() }),
    setup: z.array(Command),
    checks: z.array(Command.extend({ required: z.boolean() })),
    riskPaths: z.array(z.string()),
    testGlobs: z.array(z.string()),
  }),
  /** Hash of the text of each prompt, by role. */
  prompts: z.record(z.enum([...AgentRole.options, 'constraints']), Sha256),
});
export type JobConfig = z.infer<typeof JobConfig>;
export type PromptName = keyof JobConfig['prompts'];

export function parseJobConfig(json: string): JobConfig {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch (error) {
    throw new StorageError('ROW_INVALID', 'the job configuration is not JSON', { cause: error });
  }
  const result = JobConfig.safeParse(value);
  if (result.success) return result.data;
  const fields = result.error.issues.map((issue) => issue.path.join('.')).join(', ');
  throw new StorageError('ROW_INVALID', `the job configuration does not fit: ${fields}`);
}
