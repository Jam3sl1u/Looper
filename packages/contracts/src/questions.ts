import { z } from 'zod';
import { ClientKind } from './enums.js';
import { idSchema, Timestamp } from './ids.js';

/** A question an agent raises inside its report. Fields are nullable, never optional. */
export const AgentQuestion = z.strictObject({
  /** Stable name of the topic. The same topic is not asked twice in one job. */
  topicKey: z.string().regex(/^[a-z0-9-]{3,64}$/),
  findingId: z.string().nullable(),
  question: z.string().min(1).max(2000),
  context: z.string().max(4000),
  whyItMatters: z.string().max(2000),
  paths: z.array(z.string()).max(20),
  choices: z
    .array(
      z.strictObject({
        id: z.string(),
        label: z.string().max(200),
        consequence: z.string().max(1000),
      }),
    )
    .max(6),
  recommendedChoiceId: z.string().nullable(),
  blocking: z.boolean(),
});
export type AgentQuestion = z.infer<typeof AgentQuestion>;

export const Answer = z
  .strictObject({
    id: idSchema('answer'),
    questionId: idSchema('question'),
    choiceId: z.string().min(1).nullable(),
    text: z.string().min(1).max(10_000).nullable(),
    actor: z.string().min(1),
    client: ClientKind,
    createdAt: Timestamp,
  })
  .refine((a) => a.choiceId !== null || a.text !== null, 'needs a choice or a text');
export type Answer = z.infer<typeof Answer>;
