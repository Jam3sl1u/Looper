import { type JobReport, REMEDIES, type Remedy, type Runtime } from '@reviewloop/runtime';
import { UsageError } from '../args.js';
import type { CommandContext } from '../context.js';
import { plain, toJson } from '../text.js';
import { withRuntime } from '../with-runtime.js';
import { exitCodeOf, formatApproval, formatJob, formatQuestion } from './job.js';
import { follow } from './start.js';

const MAX_LISTED = 50;
const MINUTE = 60_000;

/** Prints a job that was changed or asked for. The exit code only says whether that worked. */
function show({ stdout }: CommandContext, job: JobReport, json: boolean): number {
  stdout(json ? toJson(job) : formatJob(job));
  return 0;
}

export function list(context: CommandContext, json: boolean): Promise<number> {
  return withRuntime(context, (runtime) => {
    const jobs = runtime.list(MAX_LISTED);
    const line = (job: JobReport): string =>
      [
        job.id,
        job.state.padEnd(20),
        new Date(job.createdAt).toISOString().slice(0, 16),
        job.sourceRef,
        job.repositoryPath,
      ].join('  ');
    context.stdout(
      json ? toJson({ items: jobs }) : jobs.map((job) => `${plain(line(job))}\n`).join(''),
    );
    return Promise.resolve(0);
  });
}

export function status(context: CommandContext, jobId: string, json: boolean): Promise<number> {
  return withRuntime(context, (runtime) => {
    const job = runtime.report(jobId);
    show(context, job, json);
    return Promise.resolve(exitCodeOf(job));
  });
}

export function questions(context: CommandContext, jobId: string, json: boolean): Promise<number> {
  return withRuntime(context, (runtime) => {
    const { questions: open } = runtime.report(jobId);
    context.stdout(
      json
        ? toJson({ items: open })
        : `${open.length === 0 ? 'No open questions.' : open.flatMap(formatQuestion).join('\n')}\n`,
    );
    return Promise.resolve(0);
  });
}

export function answer(
  context: CommandContext,
  jobId: string,
  questionId: string,
  options: {
    readonly choice: string | undefined;
    readonly text: string | undefined;
    readonly json: boolean;
  },
): Promise<number> {
  const { choice, text, json } = options;
  if (choice === undefined && text === undefined) {
    throw new UsageError('answer needs --choice or --answer.');
  }
  return withRuntime(context, (runtime) => {
    const question = runtime.report(jobId).questions.find(({ id }) => id === questionId);
    if (!question) throw new UsageError(`${jobId} has no open question ${questionId}`);
    const reply = { choiceId: choice ?? null, text: text ?? null };
    return Promise.resolve(show(context, runtime.answer(questionId, reply), json));
  });
}

/** Allows or refuses something. The user sees exactly what, or repeats its hash. */
export function decide(
  context: CommandContext,
  jobId: string,
  approvalId: string,
  options: {
    readonly decision: 'GRANT' | 'DENY';
    readonly subject: string | undefined;
    readonly reason: string | undefined;
    readonly json: boolean;
  },
): Promise<number> {
  const { decision, subject, reason, json } = options;
  const { ask, stderr } = context;
  return withRuntime(context, async (runtime) => {
    const approval = runtime.report(jobId).approvals.find(({ id }) => id === approvalId);
    if (!approval) throw new UsageError(`${jobId} does not wait for ${approvalId}`);
    let subjectHash = subject;
    if (decision === 'DENY') subjectHash ??= approval.subjectHash;
    if (subjectHash === undefined) {
      stderr(`${formatApproval(approval).join('\n')}\n\n`);
      if (!ask) {
        stderr(`To allow exactly this, add --subject ${approval.subjectHash}\n`);
        return 4;
      }
      if ((await ask('Type "yes" to allow it: ')).trim().toLowerCase() !== 'yes') {
        stderr('Nothing was decided.\n');
        return 4;
      }
      subjectHash = approval.subjectHash;
    }
    const request = { decision, subjectHash, reason: reason ?? null };
    return show(context, runtime.decide(approvalId, request), json);
  });
}

export const cancel = (context: CommandContext, jobId: string, json: boolean): Promise<number> =>
  withRuntime(context, (runtime) => Promise.resolve(show(context, runtime.cancel(jobId), json)));

export const accept = (context: CommandContext, jobId: string, json: boolean): Promise<number> =>
  withRuntime(context, async (runtime) => {
    const job = await runtime.accept(jobId);
    show(context, job, json);
    return exitCodeOf(job);
  });

export interface ResumeOptions {
  readonly guidance: string | undefined;
  readonly raiseLimit: number | undefined;
  readonly allowOverage: boolean;
  readonly discardPartialWork: boolean;
  readonly json: boolean;
}

function remedyFrom(runtime: Runtime, jobId: string, options: ResumeOptions): Remedy | undefined {
  const { guidance, raiseLimit, allowOverage, discardPartialWork } = options;
  const remedies: Remedy[] = [];
  if (guidance !== undefined) remedies.push({ kind: 'RETRY', guidance });
  if (allowOverage) remedies.push({ kind: 'ALLOW_OVERAGE' });
  if (discardPartialWork) remedies.push({ kind: 'DISCARD_PARTIAL_WORK' });
  if (raiseLimit !== undefined) {
    const { reasonCode } = runtime.report(jobId);
    const rule = reasonCode === null ? undefined : REMEDIES[reasonCode];
    if (!rule || !('raise' in rule)) throw new UsageError('The job was not stopped by a limit.');
    const value = rule.raise === 'jobActiveTime' ? raiseLimit * MINUTE : raiseLimit;
    remedies.push({ kind: 'RAISE_LIMIT', limit: rule.raise, value });
  }
  if (remedies.length > 1) throw new UsageError('resume takes only one way to go on.');
  return remedies[0];
}

export function resume(
  context: CommandContext,
  jobId: string,
  options: ResumeOptions,
): Promise<number> {
  return withRuntime(context, (runtime) => {
    runtime.resume(jobId, remedyFrom(runtime, jobId, options));
    return follow(runtime, jobId, context, options.json);
  });
}
