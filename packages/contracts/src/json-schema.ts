import { z } from 'zod';
import { ImplementationReport } from './implementation.js';
import { RemediationPlan } from './plan.js';
import { ReviewResult } from './review.js';

/**
 * JSON Schema for the reports agents produce, to pass to a provider's structured output.
 * Results are always validated again with the Zod schema.
 */
export const agentOutputSchemas = {
  review: z.toJSONSchema(ReviewResult),
  plan: z.toJSONSchema(RemediationPlan),
  implementation: z.toJSONSchema(ImplementationReport),
} as const;
