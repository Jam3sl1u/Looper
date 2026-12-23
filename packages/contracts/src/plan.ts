import { z } from 'zod';
import { Disposition } from './enums.js';
import { AgentQuestion } from './questions.js';
import { SchemaVersion } from './version.js';

export const FindingDisposition = z.strictObject({
  findingId: z.string(),
  disposition: Disposition,
  rationale: z.string().min(1).max(4000),
  duplicateOf: z.string().nullable(),
});
export type FindingDisposition = z.infer<typeof FindingDisposition>;

export const PlanTarget = z.strictObject({
  findingIds: z.array(z.string()).min(1),
  rootCause: z.string().max(4000),
  changes: z.array(z.strictObject({ path: z.string(), intent: z.string().max(2000) })).min(1),
  order: z.int().nonnegative(),
  constraints: z.array(z.string()),
  regressionRisk: z.string().max(2000),
  tests: z.array(z.string()),
  acceptance: z.array(z.string()).min(1),
});
export type PlanTarget = z.infer<typeof PlanTarget>;

export const RemediationPlan = z.strictObject({
  schemaVersion: SchemaVersion,
  dispositions: z.array(FindingDisposition),
  targets: z.array(PlanTarget),
  questions: z.array(AgentQuestion).max(10),
});
export type RemediationPlan = z.infer<typeof RemediationPlan>;
