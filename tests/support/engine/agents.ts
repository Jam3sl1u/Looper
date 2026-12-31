import type {
  AgentQuestion,
  AgentRole,
  ImplementationReport,
  RemediationPlan,
  ReportedFinding,
  ReviewResult,
} from '@reviewloop/contracts';
import { answer, type FakeCall, type FakeScript, type FakeStep } from '@reviewloop/provider-fake';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** What an agent is told about a finding. */
export interface GivenFinding {
  readonly id: string;
  readonly status: string;
  readonly severity: string;
  readonly title: string;
  readonly file: string | null;
  readonly startLine: number | null;
  readonly failedCheck: string | null;
  readonly fixAttempts: number;
  readonly disputedByPlanner: { readonly disposition: string; readonly rationale: string } | null;
  readonly history: readonly { readonly by: string; readonly to: string }[];
}

/** The content of a section of the task, or undefined. */
export function section(call: FakeCall, title: string): string | undefined {
  const { task } = call.request.prompt;
  const begin = [...task.matchAll(/^----- BEGIN UNTRUSTED (\S+): (.*) -----$/gm)].find(
    (match) => match[2] === title,
  );
  if (!begin) return undefined;
  const start = begin.index + begin[0].length + 1;
  return task.slice(start, task.indexOf(`\n----- END UNTRUSTED ${begin[1] ?? ''}`, start));
}
const given = (call: FakeCall, title: string): GivenFinding[] =>
  JSON.parse(section(call, title) ?? '[]') as GivenFinding[];
export const openFindings = (call: FakeCall): GivenFinding[] =>
  given(call, 'Open findings to assess');
export const plannedFindings = (call: FakeCall): GivenFinding[] =>
  given(call, 'Findings to decide on');
export const thePlan = (call: FakeCall): RemediationPlan =>
  JSON.parse(section(call, 'The plan') ?? 'null') as RemediationPlan;

function filesIn(dir: string, prefix = ''): string[] {
  return readdirSync(join(dir, prefix))
    .filter((name) => name !== '.git')
    .sort()
    .flatMap((name) => {
      const path = prefix === '' ? name : `${prefix}/${name}`;
      return statSync(join(dir, path)).isDirectory() ? filesIn(dir, path) : [path];
    });
}

interface Bug {
  readonly name: string;
  readonly file: string;
  readonly line: number;
  readonly severity: ReportedFinding['severity'];
}
/** A bug is a line with `BUG <name>`. Its severity can follow: `BUG leak LOW`. */
const bugsIn = (workspace: string): Bug[] =>
  filesIn(workspace).flatMap((file) =>
    readFileSync(join(workspace, file), 'utf8')
      .split('\n')
      .flatMap((text, i) => {
        const match = /BUG (\S+)(?: (CRITICAL|HIGH|MEDIUM|LOW|INFO))?/.exec(text);
        if (!match?.[1]) return [];
        const severity = (match[2] ?? 'MEDIUM') as Bug['severity'];
        return [{ name: match[1], file, line: i + 1, severity }];
      }),
  );

export const question = (change: Partial<AgentQuestion> = {}): AgentQuestion => ({
  topicKey: 'token-lifetime',
  findingId: null,
  question: 'How long may a token live?',
  context: '',
  whyItMatters: 'It decides the fix.',
  paths: [],
  choices: [
    { id: 'short', label: 'An hour', consequence: 'Safer' },
    { id: 'long', label: 'A week', consequence: 'Fewer logins' },
  ],
  recommendedChoiceId: null,
  blocking: true,
  ...change,
});

/** Finds every bug and assesses every open finding by looking at the files, as a good reviewer. */
export function reviewOf(call: FakeCall, change: Partial<ReviewResult> = {}): ReviewResult {
  const { prompt, workspace } = call.request;
  const bugs = bugsIn(workspace);
  const open = openFindings(call);
  const known = new Set(open.map((f) => f.title));
  const previousFindings = open.map((f) => {
    const there = bugs.some((b) => b.name === f.title);
    return {
      findingId: f.id,
      assessment: there ? ('STILL_PRESENT' as const) : ('FIXED' as const),
      evidence: there ? `${f.title} is still in the file` : `${f.title} is gone`,
    };
  });
  const closed = new Set(given(call, 'Closed findings').map((f) => f.title));
  const findings = bugs
    .filter((b) => !known.has(b.name) && !closed.has(b.name))
    .map((b, i): ReportedFinding => ({
      reporterId: `R${i + 1}`,
      existingFindingId: null,
      severity: b.severity,
      category: 'CORRECTNESS',
      file: b.file,
      symbol: b.name,
      startLine: b.line,
      endLine: b.line,
      title: b.name,
      description: `There is a bug called ${b.name}.`,
      evidence: `line ${b.line} says so`,
      recommendation: '',
      blocking: b.severity !== 'LOW' && b.severity !== 'INFO',
      confidence: null,
    }));
  const isBad =
    findings.some((f) => f.blocking) ||
    previousFindings.some((p) => p.assessment === 'STILL_PRESENT') ||
    given(call, 'Open findings from failed checks').length > 0;
  const fact = (name: string) => new RegExp(`^${name}: (\\S+)$`, 'm').exec(prompt.task)?.[1] ?? '';
  return {
    schemaVersion: '1.0',
    verdict: isBad ? 'CHANGES_REQUIRED' : 'READY_TO_MERGE',
    reviewedCommit: fact('Commit'),
    reviewedContentHash: fact('Content hash'),
    summary: '',
    findings,
    previousFindings,
    questions: [],
    ...change,
  };
}

type Decision = RemediationPlan['dispositions'][number]['disposition'];
/** Agrees with every finding, except where `decide` says otherwise. */
export function planOf(
  call: FakeCall,
  decide: (finding: GivenFinding) => Decision = () => 'VALID',
  change: Partial<RemediationPlan> = {},
): RemediationPlan {
  const findings = plannedFindings(call);
  return {
    schemaVersion: '1.0',
    dispositions: findings.map((f) => ({
      findingId: f.id,
      disposition: decide(f),
      rationale: `because of ${f.title}`,
      duplicateOf: null,
    })),
    targets: findings
      .filter((f) => decide(f) === 'VALID')
      .map((f, order) => ({
        findingIds: [f.id],
        rootCause: f.title,
        changes: [{ path: f.file ?? 'src/app.ts', intent: 'fix' }],
        order,
        constraints: [],
        regressionRisk: '',
        tests: [],
        acceptance: ['the bug is gone'],
      })),
    questions: [],
    ...change,
  };
}

export function reportOf(
  call: FakeCall,
  change: Partial<ImplementationReport> = {},
): ImplementationReport {
  const targets = thePlan(call).targets;
  return {
    schemaVersion: '1.0',
    outcome: 'DONE',
    addressed: targets.flatMap((t) =>
      t.findingIds.map((findingId) => ({ findingId, summary: 'fixed' })),
    ),
    changedFiles: [...new Set(targets.flatMap((t) => t.changes.map((c) => c.path)))],
    testsAdded: [],
    deviations: [],
    remaining: [],
    questions: [],
    ...change,
  };
}

/** Replaces text in a file of the worktree. */
export function replaceIn(
  workspace: string,
  file: string,
  pattern: RegExp | string,
  by: string,
): void {
  const path = join(workspace, file);
  if (!existsSync(path)) return;
  writeFileSync(path, readFileSync(path, 'utf8').replaceAll(pattern, by));
}

/** Fixes what the plan names: bugs in its files, and the cause of failing checks. */
export function fixAsPlanned(call: FakeCall): void {
  for (const target of thePlan(call).targets) {
    for (const { path } of target.changes) {
      replaceIn(
        call.request.workspace,
        path,
        new RegExp(`BUG ${target.rootCause}\\b.*`, 'g'),
        'ok',
      );
      if (target.rootCause.includes('"')) replaceIn(call.request.workspace, path, 'BREAK', 'ok');
    }
  }
}

const DEFAULTS: Readonly<Record<AgentRole, (call: FakeCall) => FakeStep>> = {
  initialReview: (call) => answer(reviewOf(call)),
  followUp: (call) => answer(reviewOf(call)),
  finalVerification: (call) => answer(reviewOf(call)),
  planning: (call) => answer(planOf(call)),
  implementation: (call) => ({
    ...answer(reportOf(call)),
    edit: () => {
      fixAsPlanned(call);
    },
  }),
};
/** Special behavior of some roles. `undefined` means: as usual. */
export type Behavior = Partial<
  Record<AgentRole, (call: FakeCall) => FakeStep | undefined | Promise<FakeStep | undefined>>
>;

/** Good agents that work with the files and with what the prompt tells them, and nothing else. */
export const goodAgents =
  (behavior: Behavior = {}): FakeScript =>
  async (call) =>
    (await behavior[call.request.role]?.(call)) ?? DEFAULTS[call.request.role](call);
