import type { AgentQuestion } from '@reviewloop/contracts';
import { DISPUTE_CHOICES, type DisputeChoice, type TrackedFinding } from '../findings/index.js';
import type { AttemptRecord, JobRecord, QuestionRecord } from '../ports/index.js';
import { ENGINE_TOPIC_PREFIX } from '../rules/index.js';
import type { EngineDeps } from './types.js';

type Deps = Pick<EngineDeps, 'store' | 'clock' | 'ids'>;

const DISPUTE_TOPIC = `${ENGINE_TOPIC_PREFIX}dispute-`;
export const isDisputeQuestion = ({ topicKey }: Pick<QuestionRecord, 'topicKey'>): boolean =>
  topicKey.startsWith(DISPUTE_TOPIC);

const engineQuestion = (
  topic: string,
  question: string,
  more: Partial<AgentQuestion> = {},
): AgentQuestion => ({
  topicKey: `${ENGINE_TOPIC_PREFIX}${topic}`,
  findingId: null,
  question,
  context: '',
  whyItMatters: 'The job cannot continue without it.',
  paths: [],
  choices: [],
  recommendedChoiceId: null,
  blocking: true,
  ...more,
});

const CHOICE_TEXT: Readonly<Record<DisputeChoice, readonly [string, string]>> = {
  fix: ['Fix it', 'The planner must plan a fix.'],
  reject: ['It is not a defect', 'The finding is closed for this job.'],
  defer: ['Real, but not now', 'The finding is reported at the end and does not block.'],
};

/** Planner and reviewer still disagree, so the user decides. */
export function disputeQuestion({ ref, record, dispute }: TrackedFinding): AgentQuestion {
  return engineQuestion(
    `dispute-${ref.toLowerCase()}`,
    `Reviewer and planner disagree about ${ref}: ${record.title}`.slice(0, 2000),
    {
      findingId: ref,
      context: `Reviewer: ${record.body.description}\n\nPlanner: ${dispute?.rationale ?? ''}`.slice(
        0,
        4000,
      ),
      paths: record.file === null ? [] : [record.file],
      choices: (Object.keys(DISPUTE_CHOICES) as DisputeChoice[]).map((id) => ({
        id,
        label: CHOICE_TEXT[id][0],
        consequence: CHOICE_TEXT[id][1],
      })),
    },
  );
}

export const blockedReviewQuestion = (summary: string): AgentQuestion =>
  engineQuestion(
    'review-blocked',
    'The reviewer could not review the branch. How should it go on?',
    {
      context: summary.slice(0, 4000),
    },
  );

export const infeasiblePlanQuestion = (iteration: number, reasons: string): AgentQuestion =>
  engineQuestion(
    `plan-infeasible-${iteration}`,
    'Two plans could not be carried out. What should the implementer do?',
    { context: reasons.slice(0, 4000) },
  );

/** Stores questions and returns the IDs of the blocking ones. Call inside a transaction. */
export function askQuestions(
  { store, clock, ids }: Deps,
  jobId: JobRecord['id'],
  attemptId: AttemptRecord['id'],
  questions: readonly AgentQuestion[],
  findings: readonly TrackedFinding[],
): string[] {
  const asked = store.questions.listByJob(jobId);
  const open = new Map(asked.filter((q) => q.status === 'OPEN').map((q) => [q.topicKey, q]));
  const topics = new Set(asked.map((q) => q.topicKey));
  const refs = new Map(findings.map((f) => [f.ref, f.record.id]));
  const blocking: string[] = [];
  for (const question of questions) {
    const known = open.get(question.topicKey);
    // A note is not worth asking twice. A blocking question takes its place.
    if (!question.blocking && topics.has(question.topicKey)) continue;
    if (known?.blocking) {
      blocking.push(known.id);
      continue;
    }
    if (known) store.questions.withdraw(known.id);
    const { id } = store.questions.insert({
      id: ids.next('question'),
      jobId,
      attemptId,
      findingId: question.findingId === null ? null : (refs.get(question.findingId) ?? null),
      topicKey: question.topicKey,
      blocking: question.blocking,
      question,
      createdAt: clock.now(),
    });
    if (question.blocking) blocking.push(id);
  }
  return blocking;
}

export const answeredTopics = (questions: readonly QuestionRecord[]): ReadonlySet<string> =>
  new Set(questions.filter((q) => q.status === 'ANSWERED').map((q) => q.topicKey));

export const openBlocking = (questions: readonly QuestionRecord[]): QuestionRecord[] =>
  questions.filter((q) => q.status === 'OPEN' && q.blocking);
