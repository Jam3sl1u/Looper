import { z } from 'zod';
import { BillingMode, Effort, ProviderId } from './enums.js';
import { Timestamp } from './ids.js';

export const ProviderCapabilities = z.strictObject({
  structuredOutput: z.boolean(),
  resume: z.boolean(),
  approvalCallback: z.boolean(),
  reportsServedModel: z.boolean(),
  reportsRateLimitReset: z.boolean(),
  reportsUsage: z.boolean(),
});
export type ProviderCapabilities = z.infer<typeof ProviderCapabilities>;

/** Login state without any account detail: no email, organization or token. */
export const ProviderHealth = z.strictObject({
  provider: ProviderId,
  installed: z.boolean(),
  version: z.string().nullable(),
  /** AMBIGUOUS means the login could not be classified, and must stop a job. */
  login: z.enum(['LOGGED_IN', 'LOGGED_OUT', 'AMBIGUOUS']),
  billingMode: BillingMode.nullable(),
  /** Null when the provider cannot list models. */
  models: z.array(z.strictObject({ id: z.string(), efforts: z.array(Effort) })).nullable(),
  capabilities: ProviderCapabilities,
  problems: z.array(z.strictObject({ message: z.string(), remedy: z.string() })),
  checkedAt: Timestamp,
});
export type ProviderHealth = z.infer<typeof ProviderHealth>;

const tokenCount = z.int().nonnegative().nullable();

/** Only what the provider reported. Null means not reported; nothing is estimated here. */
export const UsageRecord = z.strictObject({
  model: z.string().min(1),
  inputTokens: tokenCount,
  cachedInputTokens: tokenCount,
  outputTokens: tokenCount,
  providerCostEstimateUsd: z.number().nonnegative().nullable(),
  raw: z.record(z.string(), z.unknown()),
});
export type UsageRecord = z.infer<typeof UsageRecord>;

/** Provider events in one common form. Text is untrusted and must be redacted before storage. */
export const AgentEvent = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('session'), sessionId: z.string().min(1) }),
  z.strictObject({ kind: z.literal('message'), text: z.string() }),
  z.strictObject({ kind: z.literal('tool'), name: z.string(), summary: z.string() }),
  z.strictObject({
    kind: z.literal('rateLimit'),
    limited: z.boolean(),
    resetsAt: Timestamp.nullable(),
    usingPaidOverage: z.boolean().nullable(),
  }),
  z.strictObject({ kind: z.literal('servedModel'), model: z.string().min(1) }),
  z.strictObject({ kind: z.literal('usage'), usage: UsageRecord }),
  z.strictObject({ kind: z.literal('warning'), message: z.string() }),
]);
export type AgentEvent = z.infer<typeof AgentEvent>;

/** Must not throw. Called in the order the provider produced the events. */
export type AgentEventSink = (event: AgentEvent) => void;
