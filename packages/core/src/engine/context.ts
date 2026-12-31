import { type AgentRole, Remedy } from '@reviewloop/contracts';
import type { TrackedFinding } from '../findings/index.js';
import type {
  JobRecord,
  QuestionRecord,
  Snapshot,
  UntrustedSection,
  ValidationRunRecord,
} from '../ports/index.js';
import type { EngineDeps, RunContext } from './types.js';
import { pinsOf, worktreeOf } from './worktree.js';

const MAX_LOG_CHARS = 20_000;
const MAX_CONVENTIONS_CHARS = 20_000;
const CONVENTIONS = ['AGENTS.md', 'CLAUDE.md', 'CONTRIBUTING.md'];

const TASKS: Readonly<Record<AgentRole, string>> = {
  initialReview: 'Review the branch in this directory.',
  planning: 'Decide on the findings below and plan the fixes.',
  implementation: 'Carry out the plan below in this directory.',
  followUp: 'Review the branch in this directory again.',
  finalVerification: 'Verify the branch in this directory independently.',
};

const json = (value: unknown): string => JSON.stringify(value, null, 1);
const answered = (questions: readonly QuestionRecord[]) =>
  questions.flatMap((q) => (q.answer === null ? [] : [{ ...q, answer: q.answer }]));

function guidanceOf(store: EngineDeps['store'], jobId: string): string[] {
  return store.events
    .listAfter({ seq: 0, jobId, limit: 100_000 })
    .filter((event) => event.type === 'REMEDY_APPLIED')
    .flatMap((event) => {
      const facts = event.payload['facts'] as { remedy?: unknown } | undefined;
      const remedy = Remedy.safeParse(facts?.remedy);
      return remedy.success && remedy.data.kind === 'RETRY' && remedy.data.guidance !== undefined
        ? [remedy.data.guidance]
        : [];
    });
}

/**
 * What the engine and the user say. Text that an agent wrote is only referred to: a question by its
 * topic, a choice by its position.
 */
export function trustedContext(
  { store }: Pick<EngineDeps, 'store'>,
  job: JobRecord,
  role: AgentRole,
  snapshot: Snapshot,
): string {
  const { mergeBase, baseCommit } = pinsOf(job);
  const decisions = answered(store.questions.listByJob(job.id)).map(
    ({ topicKey, question, answer }) => {
      const option = question.choices.findIndex((c) => c.id === answer.choiceId) + 1;
      return [
        `- ${topicKey}:`,
        ...(option > 0 ? [`option ${option} of the question below.`] : []),
        ...(answer.text === null ? [] : [answer.text]),
      ].join(' ');
    },
  );
  const guidance = guidanceOf(store, job.id).map((text) => `- ${text}`);
  return [
    TASKS[role],
    '',
    `Commit: ${snapshot.head}`,
    `Content hash: ${snapshot.tree}`,
    `Merge base: ${mergeBase}`,
    `Base commit: ${baseCommit}`,
    ...(decisions.length > 0 ? ['', 'Decisions of the user:', ...decisions] : []),
    ...(guidance.length > 0 ? ['', 'Guidance of the user:', ...guidance] : []),
  ].join('\n');
}

export function answersSection(questions: readonly QuestionRecord[]): UntrustedSection[] {
  const given = answered(questions);
  if (given.length === 0) return [];
  return [
    {
      title: 'Questions that the user answered',
      content: json(
        given.map(({ topicKey, question }) => ({
          topic: topicKey,
          question: question.question,
          context: question.context,
          options: question.choices.map((c, i) => `${i + 1}: ${c.label}. ${c.consequence}`),
        })),
      ),
    },
  ];
}

/**
 * How the project wants its code, in its own words. Read from the base, so that the branch under
 * review cannot change what it is judged by.
 */
export async function conventionsSections(
  { workspace }: Pick<RunContext, 'workspace'>,
  job: JobRecord,
): Promise<UntrustedSection[]> {
  const files = await workspace.readFiles(worktreeOf(job), pinsOf(job).baseCommit, CONVENTIONS);
  return CONVENTIONS.flatMap((name) => {
    const text = files.get(name)?.trim() ?? '';
    if (text === '') return [];
    const isCut = text.length > MAX_CONVENTIONS_CHARS;
    const content = isCut ? `${text.slice(0, MAX_CONVENTIONS_CHARS)}\n[cut]` : text;
    return [{ title: `Conventions of the project: ${name}`, content }];
  });
}

export async function diffSection(
  { workspace }: Pick<RunContext, 'workspace'>,
  job: JobRecord,
  title: string,
  from: string,
  to: string,
): Promise<UntrustedSection> {
  return { title, content: await workspace.diff(worktreeOf(job), from, to) };
}

/** Findings as agents see them, with the steps that led to their status. */
export function findingsSection(
  { store }: Pick<EngineDeps, 'store'>,
  job: JobRecord,
  title: string,
  findings: readonly TrackedFinding[],
): UntrustedSection[] {
  if (findings.length === 0) return [];
  const history = Map.groupBy(store.findings.historyByJob(job.id), (entry) => entry.findingId);
  return [
    {
      title,
      content: json(
        findings.map(({ ref, record, dispute }) => ({
          id: ref,
          status: record.status,
          severity: record.severity,
          category: record.category,
          blocking: record.blocking,
          file: record.file,
          symbol: record.symbol,
          startLine: record.startLine,
          endLine: record.endLine,
          title: record.title,
          description: record.body.description,
          evidence: record.body.evidence,
          recommendation: record.body.recommendation,
          failedCheck: record.body.checkName,
          fixAttempts: record.attemptCount,
          disputedByPlanner: dispute,
          history: (history.get(record.id) ?? []).map((h) => ({
            by: h.actor,
            to: h.toStatus,
            disposition: h.disposition,
            rationale: h.rationale,
            evidence: h.evidence,
          })),
        })),
      ),
    },
  ];
}

/** Outcomes of the checks, and the end of the output of those that failed. */
export function checksSection(
  { store }: Pick<EngineDeps, 'store'>,
  run: ValidationRunRecord | undefined,
): UntrustedSection[] {
  if (!run || run.results.length === 0) return [];
  return [
    {
      title: 'Results of the checks',
      content: json(
        run.results.map((r) => ({
          check: r.checkName,
          command: r.argv,
          required: r.required,
          outcome: r.outcome,
          exitCode: r.exitCode,
          failedBeforeTheChange: r.preExisting,
        })),
      ),
    },
    ...run.results.flatMap((r) =>
      r.outcome === 'PASSED' || r.logSha256 === null
        ? []
        : [
            {
              title: `End of the output of the check ${r.checkName}`,
              content: store.artifacts.get(r.logSha256).toString('utf8').slice(-MAX_LOG_CHARS),
            },
          ],
    ),
  ];
}

export const reportSection = (title: string, report: unknown): UntrustedSection => ({
  title,
  content: json(report),
});
