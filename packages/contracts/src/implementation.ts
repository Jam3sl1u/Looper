import { z } from 'zod';
import { AgentQuestion } from './questions.js';
import { SchemaVersion } from './version.js';

/** What the implementer says it did. The engine checks it against the real Git diff. */
export const ImplementationReport = z.strictObject({
  schemaVersion: SchemaVersion,
  outcome: z.enum(['DONE', 'PARTIAL', 'INFEASIBLE']),
  addressed: z.array(z.strictObject({ findingId: z.string(), summary: z.string().max(2000) })),
  changedFiles: z.array(z.string()),
  testsAdded: z.array(z.string()),
  deviations: z.array(z.string()),
  remaining: z.array(z.string()),
  questions: z.array(AgentQuestion).max(10),
});
export type ImplementationReport = z.infer<typeof ImplementationReport>;
