import type { Client } from '@reviewloop/api-client';
import type { JobDetails, JobSummary, Remedy } from '@reviewloop/contracts';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { UsageError } from '../args.js';
import { connect } from '../connect.js';
import type { CommandContext } from '../context.js';
import { plain, plainLines, toJson } from '../text.js';
import { follow as followJob } from './follow.js';
import { exitCodeOf, formatApproval, formatFinding, formatJob, formatQuestion } from './job.js';

const MAX_LISTED = 50;
const MINUTE = 60_000;

/** Prints a job that was changed or asked for. The exit code only says whether that worked. */
function show({ stdout }: CommandContext, job: JobDetails, json: boolean): number {
  stdout(json ? toJson(job) : formatJob(job));
  return 0;
}

/** Asks before something that cannot be undone. Without a terminal, `--yes` says it. */
async function isConfirmed(
  { ask, stderr }: CommandContext,
  text: string,
  yes: boolean,
): Promise<boolean> {
  if (yes) return true;
  stderr(`${plain(text)}\n`);
  if (!ask) {
    stderr('To do this, add --yes\n');
    return false;
  }
  if ((await ask('Type "yes" to do this: ')).trim().toLowerCase() === 'yes') return true;
  stderr('Nothing was changed.\n');
  return false;
}

export async function list(context: CommandContext, json: boolean): Promise<number> {
  const { items } = await (await connect(context)).list(MAX_LISTED);
  const line = (job: JobSummary): string =>
    [
      job.id,
      job.state.padEnd(20),
      new Date(job.createdAt).toISOString().slice(0, 16),
      job.sourceRef,
      job.repositoryPath,
    ].join('  ');
  context.stdout(json ? toJson({ items }) : items.map((job) => `${plain(line(job))}\n`).join(''));
  return 0;
}

export async function status(context: CommandContext, id: string, json: boolean): Promise<number> {
  const job = await (await connect(context)).get(id);
  show(context, job, json);
  return exitCodeOf(job);
}

/** With `--json`, one event on each line, and the job at the end. */
export async function follow(context: CommandContext, id: string, json: boolean): Promise<number> {
  return followJob(await connect(context), id, context, {
    json,
    ...(json && {
      onEvent: (event) => {
        context.stdout(toJson(event));
      },
    }),
  });
}

async function listParts<T>(
  { stdout }: CommandContext,
  items: readonly T[],
  json: boolean,
  { none, format }: { readonly none: string; readonly format: (item: T) => string[] },
): Promise<number> {
  const text = items.length === 0 ? none : items.flatMap(format).join('\n');
  stdout(json ? toJson({ items }) : `${text}\n`);
  return Promise.resolve(0);
}

export async function questions(
  context: CommandContext,
  id: string,
  json: boolean,
): Promise<number> {
  const job = await (await connect(context)).get(id);
  const open = job.questions.filter((question) => question.status === 'OPEN');
  return listParts(context, open, json, { none: 'No open questions.', format: formatQuestion });
}

export async function findings(
  context: CommandContext,
  id: string,
  json: boolean,
): Promise<number> {
  const job = await (await connect(context)).get(id);
  return listParts(context, job.findings, json, { none: 'No findings.', format: formatFinding });
}

export async function answer(
  context: CommandContext,
  id: string,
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
  const client = await connect(context);
  const reply = {
    ...(choice !== undefined && { choiceId: choice }),
    ...(text !== undefined && { text }),
  };
  return show(context, await client.answer(id, questionId, reply), json);
}

/** Allows or refuses something. The user sees exactly what, or repeats its hash. */
export async function decide(
  context: CommandContext,
  id: string,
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
  const client = await connect(context);
  const approval = (await client.get(id)).approvals.find((a) => a.id === approvalId);
  if (!approval) throw new UsageError(`${id} does not wait for ${approvalId}`);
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
  const request = { decision, subjectHash, ...(reason !== undefined && { reason }) };
  return show(context, await client.decide(id, approvalId, request), json);
}

export async function pause(context: CommandContext, id: string, json: boolean): Promise<number> {
  return show(context, await (await connect(context)).pause(id), json);
}

export async function cancel(context: CommandContext, id: string, json: boolean): Promise<number> {
  return show(context, await (await connect(context)).cancel(id), json);
}

export async function accept(context: CommandContext, id: string, json: boolean): Promise<number> {
  const job = await (await connect(context)).accept(id);
  show(context, job, json);
  return exitCodeOf(job);
}

export interface ResumeOptions {
  readonly guidance: string | undefined;
  readonly raiseLimit: number | undefined;
  readonly allowOverage: boolean;
  readonly discardPartialWork: boolean;
  readonly json: boolean;
}

async function remedyFrom(
  client: Client,
  id: string,
  options: ResumeOptions,
): Promise<Remedy | undefined> {
  const { guidance, raiseLimit, allowOverage, discardPartialWork } = options;
  const remedies: Remedy[] = [];
  if (guidance !== undefined) remedies.push({ kind: 'RETRY', guidance });
  if (allowOverage) remedies.push({ kind: 'ALLOW_OVERAGE' });
  if (discardPartialWork) remedies.push({ kind: 'DISCARD_PARTIAL_WORK' });
  if (raiseLimit !== undefined) {
    const limit = (await client.get(id)).remedies.find((r) => r.limit)?.limit;
    if (!limit) throw new UsageError('The job was not stopped by a limit.');
    const value = limit.name === 'jobActiveTime' ? raiseLimit * MINUTE : raiseLimit;
    remedies.push({ kind: 'RAISE_LIMIT', limit: limit.name, value });
  }
  if (remedies.length > 1) throw new UsageError('resume takes only one way to go on.');
  return remedies[0];
}

export async function resume(
  context: CommandContext,
  id: string,
  options: ResumeOptions,
): Promise<number> {
  const client = await connect(context);
  const remedy = await remedyFrom(client, id, options);
  await client.resume(id, remedy ? { remedy } : {});
  return followJob(client, id, context, { json: options.json });
}

export async function diff(
  context: CommandContext,
  id: string,
  iteration: number | undefined,
): Promise<number> {
  const patch = await (await connect(context)).patch(id, iteration);
  context.stdout(plainLines(new TextDecoder().decode(patch)));
  return 0;
}

const isReviewed = ({ state }: JobDetails): boolean =>
  state === 'READY_TO_MERGE' || state === 'COMPLETED';

/** Writes the exact bytes, for `git apply`. */
export async function patch(
  context: CommandContext,
  id: string,
  output: string | undefined,
): Promise<number> {
  if (output === undefined) throw new UsageError('patch needs --output <file>.');
  const client = await connect(context);
  const content = await client.patch(id);
  try {
    writeFileSync(resolve(context.cwd, output), content, { flag: 'wx' });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    throw new UsageError(`${output} exists already.`);
  }
  if (!isReviewed(await client.get(id))) {
    context.stderr('Warning: the review has not ended well. This is not a verified result.\n');
  }
  return 0;
}

export async function apply(
  context: CommandContext,
  id: string,
  options: {
    readonly to: string | undefined;
    readonly cherryPick: boolean;
    readonly yes: boolean;
    readonly json: boolean;
  },
): Promise<number> {
  const client = await connect(context);
  const job = await client.get(id);
  const wanted = options.to ?? job.sourceRef;
  const targetRef = wanted.startsWith('refs/') ? wanted : `refs/heads/${wanted}`;
  const what = options.cherryPick
    ? `Adds the fixes to ${targetRef} as one commit. This combination was not reviewed.`
    : `Moves ${targetRef} to the reviewed result.`;
  const text = `${what} Repository: ${job.repositoryPath}. Nothing is pushed.`;
  if (!(await isConfirmed(context, text, options.yes))) return 4;
  const mode = options.cherryPick ? 'cherry-pick' : 'fast-forward';
  const { commit } = await client.apply(id, { mode, targetRef, confirm: true });
  context.stdout(
    options.json ? toJson({ targetRef, commit }) : `${plain(targetRef)} is now at ${commit}\n`,
  );
  return 0;
}

export async function discard(
  context: CommandContext,
  id: string,
  options: { readonly yes: boolean; readonly json: boolean },
): Promise<number> {
  const client = await connect(context);
  const { branch, worktreePath } = await client.get(id);
  const text = `Removes the files in ${worktreePath ?? '-'} and the branch ${branch ?? '-'}.`;
  if (!(await isConfirmed(context, text, options.yes))) return 4;
  return show(context, await client.discard(id, { branch: 'delete', confirm: true }), options.json);
}

const DAY = 24 * 60 * MINUTE;

/** Removes what old reviews left. A branch stays if its commits are nowhere else. */
export async function cleanup(context: CommandContext, days: number): Promise<number> {
  const client = await connect(context);
  let code = 0;
  let removed = 0;
  let cursor: string | undefined;
  do {
    const page = await client.list(200, cursor);
    for (const { id, finishedAt } of page.items) {
      if (finishedAt === null || finishedAt > Date.now() - days * DAY) continue;
      if ((await client.get(id)).worktreePath === null) continue;
      try {
        await client.discard(id, { branch: 'keep unless merged', confirm: true });
        removed += 1;
      } catch (error) {
        context.stderr(`${id}: ${plain(error instanceof Error ? error.message : 'failed')}\n`);
        code = 5;
      }
    }
    cursor = page.nextCursor ?? undefined;
  } while (cursor !== undefined);
  context.stdout(`Removed the files of ${removed} review(s).\n`);
  return code;
}
