import type { JobApproval, JobDetails, JobFinding, JobQuestion } from '@reviewloop/contracts';
import { plain } from '../text.js';

/** Codes: section 16 of the technical design. */
export function exitCodeOf({ state }: Pick<JobDetails, 'state'>): number {
  if (state === 'READY_TO_MERGE' || state === 'COMPLETED') return 0;
  if (state === 'STALE') return 5;
  // Everything else waits for the user, also a job that was stopped in the middle.
  return state === 'FAILED' || state === 'CANCELLED' ? 6 : 4;
}

const MINUTE = 60_000;

/** For a shell. */
const quote = (text: string): string =>
  /^[\w@%+=:,./-]+$/.test(text) ? text : `'${text.replaceAll("'", `'\\''`)}'`;

/** How to go on after a block, from the reason for it. */
function remediesOf({ id, remedies }: JobDetails): string[] {
  const resume = `reviewloop jobs resume ${id}`;
  return remedies.map(({ kind, needsGuidance, limit }) => {
    if (limit) {
      const isTime = limit.name === 'jobActiveTime';
      const now = isTime ? `${limit.value / MINUTE} minutes` : limit.value;
      return `Allow more than ${now}: ${resume} --raise-limit <${isTime ? 'minutes' : 'number'}>`;
    }
    if (kind === 'ALLOW_OVERAGE') return `Pay beyond your plan: ${resume} --allow-overage`;
    if (kind === 'DISCARD_PARTIAL_WORK') {
      return `Give up what is in the worktree, a copy is kept: ${resume} --discard-partial-work`;
    }
    return needsGuidance
      ? `Try again with advice for the model: ${resume} --guidance <text>`
      : `Solve the problem, then try again: ${resume}`;
  });
}

function nextSteps(job: JobDetails): string[] {
  const { id, state, sourceRef, repositoryPath, retryAt } = job;
  const again = `Start again with: reviewloop start --repo ${quote(repositoryPath)} --source ${quote(sourceRef)} --supersedes ${id}`;
  if (state === 'READY_TO_MERGE') {
    return job.resultCommit !== null
      ? [
          `See what was changed: reviewloop jobs diff ${id}`,
          `Take it into your branch: reviewloop jobs apply ${id}`,
          `Or leave it: reviewloop jobs accept ${id}`,
        ]
      : ['Nothing had to be changed.', `Close it: reviewloop jobs accept ${id}`];
  }
  if (state === 'AWAITING_HUMAN_INPUT') {
    return [`reviewloop jobs answer ${id} <question> --choice <id> --answer <text>`];
  }
  if (state === 'AWAITING_APPROVAL') {
    return job.approvals.flatMap(({ id: approval, kind }) => [
      `Allow it: reviewloop jobs approve ${id} ${approval}${kind === 'WAIVER' ? ' --reason <text>' : ''}`,
      `Or refuse: reviewloop jobs deny ${id} ${approval}`,
    ]);
  }
  if (state === 'RATE_LIMITED') {
    return retryAt === null
      ? [`Try again later: reviewloop jobs resume ${id}`]
      : [
          `It goes on by itself after ${new Date(retryAt).toISOString()}`,
          `Or try now: reviewloop jobs resume ${id}`,
        ];
  }
  if (state === 'BLOCKED') return [...remediesOf(job), again];
  if (['STALE', 'FAILED', 'CANCELLED'].includes(state)) return [again];
  if (state === 'COMPLETED') return [];
  return state === 'PAUSED'
    ? [`Continue with: reviewloop jobs resume ${id}`]
    : [`Watch it: reviewloop jobs follow ${id}`, `Stop it: reviewloop jobs pause ${id}`];
}

const APPROVALS: Readonly<Record<JobApproval['kind'], string>> = {
  COMMAND: 'To run a new command',
  SCOPE: 'To change more files than planned',
  WAIVER: 'To accept that a required check fails',
  NETWORK: 'To let a command use the network',
  WEAKER_SANDBOX: 'To run with a weaker sandbox',
  PAID_OVERAGE: 'To pay beyond the plan',
};

export function formatQuestion({ id, recommendedChoiceId, ...q }: JobQuestion): string[] {
  const lines = [`  ${id}  ${q.question}`, `    ${q.whyItMatters}`];
  if (q.context !== '') lines.push(`    ${q.context}`);
  if (q.paths.length > 0) lines.push(`    About: ${q.paths.join(', ')}`);
  for (const { id: choice, label, consequence } of q.choices) {
    const hint = choice === recommendedChoiceId ? ' (recommended)' : '';
    lines.push(`    - ${choice}: ${label}${hint}. ${consequence}`);
  }
  return lines.map(indented);
}

export const formatApproval = ({ id, kind, subject }: JobApproval): string[] =>
  [
    `  ${id}  ${APPROVALS[kind]}`,
    ...Object.entries(subject).map(
      ([name, value]) =>
        `    ${name}: ${typeof value === 'string' ? value : JSON.stringify(value)}`,
    ),
  ].map(indented);

const placeOf = ({ file, line }: JobFinding): string =>
  file === null ? '' : `  ${file}${line === null ? '' : `:${line}`}`;
export const formatFinding = (finding: JobFinding): string[] =>
  [
    `${finding.id}  ${finding.status}  ${finding.severity}  ${finding.title}${placeOf(finding)}`,
    ...finding.description.split('\n').map((line) => `  ${line}`),
    `  Evidence: ${finding.evidence}`,
    `  Recommended: ${finding.recommendation}`,
    '',
  ].map(indented);

/** Indentation is ours, the rest may come from anyone. */
const indented = (line: string): string => (/^ */.exec(line)?.[0] ?? '') + plain(line).trim();

export function formatJob(job: JobDetails): string {
  const lines = [
    `Job ${job.id}: ${job.state}${job.reasonCode === null ? '' : ` (${job.reasonCode})`}`,
    ...(job.reasonDetail === null ? [] : [`  ${job.reasonDetail}`]),
    `  ${job.sourceRef} against ${job.baseRef}, ${job.iteration} of at most ${job.maxIterations} rounds of fixes`,
    ...(job.branch === null ? [] : [`  Result: branch ${job.branch}`]),
    ...(job.worktreePath === null ? [] : [`  Files: ${job.worktreePath}`]),
  ];
  if (job.findings.length > 0) lines.push('', 'Findings');
  for (const finding of job.findings) {
    const { id, status, severity, title } = finding;
    lines.push(`  ${id}  ${status}  ${severity}  ${title}${placeOf(finding)}`);
  }
  if (job.checks.length > 0) lines.push('', 'Checks');
  for (const { name, required, outcome, preExisting, comparison } of job.checks) {
    const notes = [
      ...(required ? [] : ['optional']),
      ...(preExisting ? ['failed before the review too'] : []),
      ...(preExisting && comparison === 'coarse'
        ? ['comparison: coarse, its output names no tests, so look at it yourself']
        : []),
    ];
    lines.push(`  ${name}: ${outcome}${notes.length > 0 ? ` (${notes.join('; ')})` : ''}`);
  }
  const open = job.questions.filter(({ status }) => status === 'OPEN');
  if (open.length > 0) lines.push('', 'Questions');
  lines.push(...open.flatMap(formatQuestion));
  if (job.approvals.length > 0) lines.push('', 'Needs your approval');
  lines.push(...job.approvals.flatMap(formatApproval));
  const steps = nextSteps(job);
  if (steps.length > 0) lines.push('', 'Next', ...steps.map((step) => `  ${step}`));
  return `${lines.map(indented).join('\n')}\n`;
}
