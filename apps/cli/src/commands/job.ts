import { type JobReport, REMEDIES } from '@reviewloop/runtime';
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

/** How to go on after a block, from the reason for it. */
function remediesOf({ id, reasonCode }: JobReport): string[] {
  const resume = `reviewloop jobs resume ${id}`;
  const rule = reasonCode === null ? undefined : REMEDIES[reasonCode];
  if (!rule) return [];
  if ('raise' in rule) {
    const unit = rule.raise === 'jobActiveTime' ? 'minutes' : 'number';
    return [`Allow more: ${resume} --raise-limit <${unit}>`];
  }
  return rule.kinds.flatMap((kind) => {
    if (kind === 'ALLOW_OVERAGE') return [`Pay beyond your plan: ${resume} --allow-overage`];
    if (kind === 'DISCARD_PARTIAL_WORK') {
      return [`Give up what is in the worktree, a copy is kept: ${resume} --discard-partial-work`];
    }
    if (kind !== 'RETRY') return [];
    return [
      rule.needsGuidance
        ? `Try again with advice for the model: ${resume} --guidance <text>`
        : `Solve the problem, then try again: ${resume}`,
    ];
  });
}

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
  const goOn = `Then continue: reviewloop jobs resume ${id}`;
  if (state === 'AWAITING_HUMAN_INPUT') {
    return [`reviewloop jobs answer ${id} <question> --choice <id> --answer <text>`, goOn];
  }
  if (state === 'AWAITING_APPROVAL') {
    return job.approvals.flatMap(({ id: approval, kind }) => [
      `Allow it: reviewloop jobs approve ${id} ${approval}${kind === 'WAIVER' ? ' --reason <text>' : ''}`,
      `Or refuse: reviewloop jobs deny ${id} ${approval}`,
      goOn,
    ]);
  }
  if (state === 'RATE_LIMITED') {
    const when = retryAt === null ? 'later' : `after ${new Date(retryAt).toISOString()}`;
    return [`Continue ${when}: reviewloop jobs resume ${id}`];
  }
  if (state === 'BLOCKED') return [...remediesOf(job), again];
  if (['STALE', 'FAILED', 'CANCELLED'].includes(state)) return [again];
  return state === 'COMPLETED' ? [] : [`Continue with: reviewloop jobs resume ${id}`];
}

const APPROVALS: Readonly<Record<JobReport['approvals'][number]['kind'], string>> = {
  COMMAND: 'To run a new command',
  SCOPE: 'To change more files than planned',
  WAIVER: 'To accept that a required check fails',
  NETWORK: 'To let a command use the network',
  WEAKER_SANDBOX: 'To run with a weaker sandbox',
  PAID_OVERAGE: 'To pay beyond the plan',
};

type Question = JobReport['questions'][number];
export function formatQuestion({ id, recommendedChoiceId, ...q }: Question): string[] {
  const lines = [`  ${id}  ${q.question}`, `    ${q.whyItMatters}`];
  if (q.context !== '') lines.push(`    ${q.context}`);
  if (q.paths.length > 0) lines.push(`    About: ${q.paths.join(', ')}`);
  for (const { id: choice, label, consequence } of q.choices) {
    const hint = choice === recommendedChoiceId ? ' (recommended)' : '';
    lines.push(`    - ${choice}: ${label}${hint}. ${consequence}`);
  }
  return lines.map(indented);
}

type Approval = JobReport['approvals'][number];
export const formatApproval = ({ id, kind, subject }: Approval): string[] =>
  [
    `  ${id}  ${APPROVALS[kind]}`,
    ...Object.entries(subject).map(
      ([name, value]) =>
        `    ${name}: ${typeof value === 'string' ? value : JSON.stringify(value)}`,
    ),
  ].map(indented);

/** Indentation is ours, the rest may come from anyone. */
const indented = (line: string): string => (/^ */.exec(line)?.[0] ?? '') + plain(line).trim();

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
  lines.push(...job.questions.flatMap(formatQuestion));
  if (job.approvals.length > 0) lines.push('', 'Needs your approval');
  lines.push(...job.approvals.flatMap(formatApproval));
  const steps = nextSteps(job);
  if (steps.length > 0) lines.push('', 'Next', ...steps.map((step) => `  ${step}`));
  return `${lines.map(indented).join('\n')}\n`;
}
