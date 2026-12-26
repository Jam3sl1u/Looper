import type { JobReport } from '@reviewloop/runtime';
import { plain } from '../text.js';

/** Codes: section 16 of the technical design. */
export function exitCodeOf({ state }: Pick<JobReport, 'state'>): number {
  if (state === 'READY_TO_MERGE' || state === 'COMPLETED') return 0;
  if (state === 'STALE') return 5;
  // Everything else waits for the user, also a job that was stopped in the middle.
  return state === 'FAILED' || state === 'CANCELLED' ? 6 : 4;
}

/** For a shell. */
const quote = (text: string): string =>
  /^[\w@%+=:,./-]+$/.test(text) ? text : `'${text.replaceAll("'", `'\\''`)}'`;

function nextSteps(job: JobReport): string[] {
  const { id, state, branch, sourceRef, repositoryPath, retryAt } = job;
  const git = `git -C ${quote(repositoryPath)}`;
  const again = `Start again with: reviewloop start --repo ${quote(repositoryPath)} --source ${quote(sourceRef)} --supersedes ${id}`;
  if (state === 'READY_TO_MERGE') {
    return branch !== null && job.iteration > 0
      ? [
          `See what was changed: ${git} diff ${quote(sourceRef)} ${quote(branch)}`,
          `Take it, with your branch checked out: ${git} merge ${quote(branch)}`,
          'ReviewLoop merges and pushes nothing by itself.',
        ]
      : ['Nothing had to be changed.'];
  }
  if (state === 'AWAITING_HUMAN_INPUT' || state === 'AWAITING_APPROVAL') {
    return [
      'This version cannot take answers and approvals yet. The job is kept.',
      `Or settle it in the code or the configuration. ${again}`,
    ];
  }
  if (state === 'RATE_LIMITED') {
    const when = retryAt === null ? 'later' : `after ${new Date(retryAt).toISOString()}`;
    return [`Continue ${when}: reviewloop resume ${id}`];
  }
  if (['BLOCKED', 'STALE', 'FAILED', 'CANCELLED'].includes(state)) return [again];
  return state === 'COMPLETED' ? [] : [`Continue with: reviewloop resume ${id}`];
}

const APPROVALS: Readonly<Record<JobReport['approvals'][number]['kind'], string>> = {
  COMMAND: 'To run a new command',
  SCOPE: 'To change more files than planned',
  WAIVER: 'To accept that a required check fails',
  NETWORK: 'To let a command use the network',
  WEAKER_SANDBOX: 'To run with a weaker sandbox',
  PAID_OVERAGE: 'To pay beyond the plan',
};

export function formatJob(job: JobReport): string {
  const lines = [
    `Job ${job.id}: ${job.state}${job.reasonCode === null ? '' : ` (${job.reasonCode})`}`,
    ...(job.reasonDetail === null ? [] : [`  ${job.reasonDetail}`]),
    `  ${job.sourceRef} against ${job.baseRef}, ${job.iteration} of at most ${job.maxIterations} rounds of fixes`,
    ...(job.branch === null ? [] : [`  Result: branch ${job.branch}`]),
    ...(job.worktreePath === null ? [] : [`  Files: ${job.worktreePath}`]),
  ];
  if (job.findings.length > 0) lines.push('', 'Findings');
  for (const { id, status, severity, title, file, line } of job.findings) {
    const place = file === null ? '' : `  ${file}${line === null ? '' : `:${line}`}`;
    lines.push(`  ${id}  ${status}  ${severity}  ${title}${place}`);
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
  if (job.questions.length > 0) lines.push('', 'Questions');
  for (const { question, whyItMatters, choices } of job.questions) {
    lines.push(`  ${question}`, `    ${whyItMatters}`);
    for (const { label, consequence } of choices) lines.push(`    - ${label}: ${consequence}`);
  }
  if (job.approvals.length > 0) lines.push('', 'Needs your approval');
  for (const { kind } of job.approvals) lines.push(`  ${APPROVALS[kind]}`);
  const steps = nextSteps(job);
  if (steps.length > 0) lines.push('', 'Next', ...steps.map((step) => `  ${step}`));
  // Indentation is ours, the rest may come from anyone.
  return `${lines.map((line) => (/^ */.exec(line)?.[0] ?? '') + plain(line).trim()).join('\n')}\n`;
}
