import type { CheckResult, ValidationRunKind } from '@reviewloop/contracts';
import { applyChecks } from '../../findings/index.js';
import type { CheckCommand, JobRecord, ValidationRunRecord } from '../../ports/index.js';
import { type CheckSummary, isPreExisting, newFailures, signatureOf } from '../../rules/index.js';
import { beginAttempt } from '../attempts.js';
import { commit, stopEvent } from '../commit.js';
import { loadFindings, saveFindingChanges } from '../findings.js';
import { type RunContext, type StageHandler } from '../types.js';
import { cleanWorktree, lastCheckpoint, saveAndDiscard, worktreeOf } from '../worktree.js';

type Command = Omit<CheckCommand, 'timeoutMs'> & {
  readonly timeout: number | null;
  readonly required: boolean;
};
type Run = Omit<ValidationRunRecord, 'finishedAt'>;

/** The latest complete run of the checks on some content. */
export const latestRun = (
  { store }: Pick<RunContext, 'store'>,
  job: JobRecord,
  tree: string,
): ValidationRunRecord | undefined =>
  store.validations
    .runsByJob(job.id)
    .findLast((r) => r.kind !== 'SETUP' && r.finishedAt !== null && r.tree === tree);

export const baselineOf = (
  { store }: Pick<RunContext, 'store'>,
  job: JobRecord,
): readonly CheckSummary[] =>
  store.validations
    .runsByJob(job.id)
    .findLast((r) => r.kind === 'BASELINE' && r.finishedAt !== null)?.results ?? [];

/** Runs commands one after another on the recorded content, and undoes what they change in it. */
async function runCommands(
  context: RunContext,
  job: JobRecord,
  attemptId: Run['attemptId'],
  kind: ValidationRunKind,
  commands: readonly Command[],
  baseline: readonly CheckSummary[],
): Promise<Run> {
  const { checks, store, clock, ids, workspace, config, signal } = context;
  const path = worktreeOf(job);
  const { tree } = await workspace.snapshot(path);
  const runId = ids.next('validationRun');
  const startedAt = clock.now();
  const results: CheckResult[] = [];
  for (const { timeout, required, ...command } of commands) {
    const base = {
      id: ids.next('checkResult'),
      runId,
      checkName: command.name,
      required,
      argv: [...command.argv],
    };
    if (kind === 'SETUP' && results.some((r) => r.outcome !== 'PASSED')) {
      results.push({
        ...base,
        outcome: 'SKIPPED',
        exitCode: null,
        durationMs: 0,
        failureSignature: null,
        preExisting: false,
        mutatedFiles: false,
        logSha256: null,
      });
      continue;
    }
    const timeoutMs = timeout ?? (kind === 'SETUP' ? config.timeouts.setup : config.timeouts.check);
    const { log, ...output } = await checks.run(
      { kind, workspace: path, command: { ...command, timeoutMs } },
      signal,
    );
    const mutatedFiles = (await workspace.snapshot(path)).tree !== tree;
    if (mutatedFiles)
      await saveAndDiscard(context, job, `the command "${command.name}" changed files`);
    const result = {
      ...base,
      ...output,
      mutatedFiles,
      logSha256:
        log === null
          ? null
          : store.artifacts.put({ ...log, kind: 'check-log', createdAt: clock.now() }),
    };
    results.push({
      ...result,
      // Stored even when the runner could not name it, so that a waiver can refer to it.
      failureSignature: result.outcome === 'PASSED' ? null : signatureOf(result),
      preExisting: isPreExisting(result, baseline),
    });
  }
  return {
    id: runId,
    attemptId,
    kind,
    tree,
    configHash: job.configHash,
    sandbox: checks.sandbox,
    startedAt,
    results,
  };
}

function saveRun({ store, clock }: RunContext, { results, ...run }: Run): void {
  store.validations.start(run);
  for (const result of results) store.validations.addResult(result);
  store.validations.finish(run.id, clock.now());
}

/** A check that could not run says nothing about the code. */
const unusable = (results: readonly CheckResult[]): CheckResult[] =>
  results.filter((r) => r.required && (r.outcome === 'ERROR' || r.outcome === 'SKIPPED'));
const namesOf = (results: readonly CheckResult[]): string =>
  results.map((r) => `"${r.checkName}" (${r.outcome})`).join(', ');

export const baseline: StageHandler = async (context, job) => {
  const { config } = context;
  await cleanWorktree(context, job);
  const { id } = beginAttempt(context, 'BASELINE_VALIDATION');
  const setup = await runCommands(
    context,
    job,
    id,
    'SETUP',
    config.setup.map((command) => ({ ...command, required: true })),
    [],
  );
  const failed = setup.results.filter((r) => r.outcome !== 'PASSED');
  if (failed.length > 0) {
    commit(
      context,
      'BASELINE_VALIDATION',
      stopEvent('SETUP_FAILED', `setup did not succeed: ${namesOf(failed)}`),
      {
        attempt: { id, result: { status: 'FAILED', errorCode: 'SETUP_FAILED' } },
        write: () => {
          saveRun(context, setup);
        },
      },
    );
    return;
  }
  const run = await runCommands(context, job, id, 'BASELINE', config.checks, []);
  finishChecks(context, id, [setup, run], () => undefined, {
    stage: 'BASELINE_VALIDATION',
    event: { type: 'BASELINE_RECORDED', missingRequiredChecks: 0 },
  });
};

export const validate: StageHandler = async (context, job) => {
  const { store, config } = context;
  const { tree } = await cleanWorktree(context, job);
  const { id } = beginAttempt(context, 'VALIDATING', { inputTree: tree });
  const before = baselineOf(context, job);
  const run = await runCommands(context, job, id, 'ITERATION', config.checks, before);
  const findings = loadFindings(context, job.id);
  const checkpoint = lastCheckpoint(context, job);
  const passed = run.results.every((r) => !r.required || r.outcome === 'PASSED');
  finishChecks(
    context,
    id,
    [run],
    () => {
      saveFindingChanges(context, job.id, applyChecks(newFailures(run.results, before), findings), {
        attemptId: id,
      });
      if (checkpoint?.tree === tree && checkpoint.validation === 'PENDING') {
        store.checkpoints.setValidation(checkpoint.id, passed ? 'PASSED' : 'FAILED');
      }
    },
    { stage: 'VALIDATING', event: { type: 'CHECKS_RECORDED', missingRequiredChecks: 0 } },
  );
};

/** Stores the runs. Goes on only if every required check gave an answer. */
function finishChecks(
  context: RunContext,
  attemptId: Run['attemptId'],
  runs: readonly Run[],
  write: () => void,
  next: {
    readonly stage: 'BASELINE_VALIDATION' | 'VALIDATING';
    readonly event: Parameters<typeof commit>[2];
  },
): void {
  const missing = runs.flatMap((run) => unusable(run.results));
  const save = (): void => {
    for (const run of runs) saveRun(context, run);
  };
  if (missing.length > 0) {
    commit(
      context,
      next.stage,
      stopEvent('CHECK_INFRASTRUCTURE', `could not run: ${namesOf(missing)}`),
      {
        attempt: { id: attemptId, result: { status: 'FAILED', errorCode: 'CHECK_INFRASTRUCTURE' } },
        write: save,
      },
    );
    return;
  }
  commit(context, next.stage, next.event, {
    attempt: { id: attemptId, result: { status: 'SUCCEEDED' } },
    write: () => {
      save();
      write();
    },
  });
}
