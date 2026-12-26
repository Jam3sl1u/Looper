import { answer } from '@reviewloop/provider-fake';
import { expect } from 'vitest';
import { planOf, question } from './agents.js';
import { Crash, createCrash, type CrashPoint } from './crash.js';
import {
  CHECKS,
  createHarness,
  expectReady,
  type Harness,
  type HarnessOptions,
} from './harness.js';

const settings = `setup: [{ name: install, argv: [i] }]\n${CHECKS}\nagents: { finalVerification: { policy: always } }`;
const SCENARIOS = {
  fix: { files: { 'src/app.ts': 'BUG leak\nx' }, settings },
  question: {
    files: { 'src/app.ts': 'BUG leak\nx' },
    settings,
    agents: {
      // Asks until the answer is in the prompt, so a repeated call behaves the same.
      planning: (call) =>
        call.request.prompt.task.includes('- token-lifetime:')
          ? undefined
          : answer(
              planOf(call, () => 'NEEDS_CLARIFICATION', {
                questions: [question({ findingId: 'F1' })],
              }),
            ),
    },
  },
} satisfies Record<string, HarnessOptions>;

/** Runs to the end and answers every question on the way. */
async function finish(h: Harness): Promise<void> {
  await h.run();
  while (h.job().state === 'AWAITING_HUMAN_INPUT') {
    const open = h.storage.questions.listByJob(h.jobId).find((q) => q.status === 'OPEN');
    if (!open) throw new Error('the job waits for nothing');
    h.engine.answer(open.id, { choiceId: 'short' }, { actor: 'ada', client: 'cli' });
    await h.run();
  }
}

/** Everything that must not depend on a crash. Attempts and events may show it. */
function outcomeOf(h: Harness) {
  const { storage, jobId } = h;
  const job = h.job();
  const pick = (stage: string) =>
    storage.attempts.listByJob(jobId).filter((a) => a.stage === stage && a.status === 'SUCCEEDED')
      .length;
  return {
    state: job.state,
    iteration: job.iteration,
    finalReviews: job.finalReviewCount,
    path: h.path(),
    files: h.workspace.filesIn(job.worktreePath ?? ''),
    commits: h.workspace.checkpointsOf(job.worktreePath ?? '').length,
    checkpoints: storage.checkpoints.listByJob(jobId).map((c) => c.validation),
    findings: storage.findings
      .listByJob(jobId)
      .map((f) => [f.number, f.title, f.status, f.attemptCount]),
    history: storage.findings.historyByJob(jobId).map((x) => [x.actor, x.toStatus]),
    questions: storage.questions.listByJob(jobId).map((q) => [q.topicKey, q.status]),
    notifications: storage.outbox.claimDue(h.world.clock.now(), 99).map((n) => n.kind),
    iterations: storage.iterations.listByJob(jobId).map((i) => [i.number, i.finishedAt !== null]),
    reviews: storage.reports.reviewsByJob(jobId).map((r) => [r.kind, r.effectiveVerdict]),
    plans: storage.reports.plansByJob(jobId).length,
    reviewsDone: pick('INITIAL_REVIEW') + pick('FOLLOW_UP_REVIEW'),
    active: storage.attempts.active(jobId)?.id,
  };
}

async function measure(options: HarnessOptions) {
  const h = createHarness(options);
  const counter = createCrash();
  h.restart(counter.wrap);
  await finish(h);
  expectReady(h);
  return { points: counter.calls, expected: outcomeOf(h) };
}

async function crashAndRecover(options: HarnessOptions, point: CrashPoint) {
  const h = createHarness(options);
  h.restart(createCrash(point).wrap);
  await expect(finish(h)).rejects.toThrow(Crash);
  h.restart();
  await finish(h);
  return h;
}

/**
 * Repeats a scenario once per step, crashes there, and restarts on the same data. Each run must end
 * the same. A file per scenario and side lets them run in parallel.
 */
export async function sweep(name: keyof typeof SCENARIOS, when: CrashPoint['when']): Promise<void> {
  const options: HarnessOptions = SCENARIOS[name];
  const { points, expected } = await measure(options);
  // Guards the sweep itself: every kind of step is there.
  expect(new Set(points)).toEqual(
    new Set([
      'tx',
      'git.resolvePins',
      'git.prepare',
      'git.snapshot',
      'git.changes',
      'git.diff',
      'git.currentRefs',
      'git.checkpoint',
      'checks.run',
      'provider.checkHealth',
      'provider.run',
    ]),
  );
  const failures: string[] = [];
  for (const [i, name] of points.entries()) {
    const h = await crashAndRecover(options, { nth: i + 1, when });
    try {
      expectReady(h);
      expect(outcomeOf(h)).toEqual(expected);
    } catch (error) {
      failures.push(`${when} step ${i + 1} (${name}): ${String(error)}`);
    }
  }
  expect(failures).toEqual([]);
}
