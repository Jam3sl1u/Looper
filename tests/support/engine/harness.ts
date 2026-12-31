import { createPromptRenderer } from '@reviewloop/config';
import type { AgentRole, JobState } from '@reviewloop/contracts';
import { createEngine, type Engine, type EngineDeps, type JobRecord } from '@reviewloop/core';
import { createFakeProvider, type FakeProvider } from '@reviewloop/provider-fake';
import type { Storage } from '@reviewloop/storage';
import { createRedactor } from '@reviewloop/security';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { expect } from 'vitest';
import { type Behavior, goodAgents } from './agents.js';
import { type CheckBehavior, createFakeChecks } from './fake-checks.js';
import { FakeWorkspace } from './fake-workspace.js';
import { makeConfig, makeRequest, makeWorld, type World } from './setup.js';

export interface HarnessOptions {
  /** Files of the base branch. By default `src/app.ts` with the text "base". */
  readonly base?: Readonly<Record<string, string>>;
  /** Files of the source branch. */
  readonly files?: Readonly<Record<string, string>>;
  readonly agents?: Behavior;
  readonly checks?: CheckBehavior;
  /** Lines for `config.yaml`. By default one required check and no independent final review. */
  readonly settings?: string;
  readonly capabilities?: { readonly resume: boolean };
}

export const CHECKS = 'checks: [{ name: test, argv: [test] }]';
export const NO_FINAL = 'agents: { finalVerification: { policy: off } }';
const never = new AbortController().signal;

export interface Harness {
  readonly world: World;
  readonly workspace: FakeWorkspace;
  readonly provider: FakeProvider;
  readonly checks: ReturnType<typeof createFakeChecks>;
  readonly storage: Storage;
  readonly engine: Engine;
  readonly jobId: JobRecord['id'];
  /** Starts another engine on the same data, as after the end of the process. */
  restart(change?: (deps: EngineDeps) => EngineDeps): void;
  /** Works until the job waits or has ended, and returns it. */
  run(): Promise<JobRecord>;
  job(): JobRecord;
  /** Roles in the order in which agents were called. */
  roles(): AgentRole[];
  /** Transitions of the job, as in the design. */
  path(): string[];
  findings(): [string, string][];
}

export function createHarness({
  base = { 'src/app.ts': 'base' },
  files = { 'src/app.ts': 'ok' },
  agents,
  checks: behaviorOfChecks,
  settings = `${CHECKS}\n${NO_FINAL}`,
  capabilities,
}: HarnessOptions = {}): Harness {
  const world = makeWorld();
  const workspace = new FakeWorkspace(join(world.dataDir, 'worktrees'));
  workspace.commitRef('main', base);
  workspace.commitRef('feature', files, 'main');
  const provider = createFakeProvider({
    script: goodAgents(agents),
    ...(capabilities && { capabilities }),
  });
  const checks = createFakeChecks(behaviorOfChecks);
  let codes = 0;
  let engines = 0;

  const open = (change: (deps: EngineDeps) => EngineDeps = (deps) => deps) => {
    const storage = world.open();
    const engine = createEngine(
      change({
        store: storage,
        workspace,
        checks: checks.runner,
        providers: { codex: provider, claude: provider },
        prompts: createPromptRenderer({ token: () => `code${++codes}` }),
        redactor: createRedactor({ TEST_SECRET: 'hunter2hunter2' }),
        clock: world.clock,
        ids: world.ids,
        engineId: `engine-${++engines}`,
        maxConcurrentJobs: 1,
      }),
    );
    return { storage, engine };
  };
  let current = open();
  const { id: jobId } = current.engine.start(
    makeRequest(current.storage, world, { config: makeConfig(settings) }),
  );

  const harness: Harness = {
    world,
    workspace,
    provider,
    checks,
    jobId,
    get storage() {
      return current.storage;
    },
    get engine() {
      return current.engine;
    },
    restart(change) {
      // Leases of the old engine run out.
      world.clock.advance(61_000);
      current = open(change);
    },
    async run() {
      let running = true;
      const retries = () =>
        current.storage.events
          .listAfter({ seq: 0, jobId, limit: 1000 })
          .filter((event) => event.type === 'RETRY_SCHEDULED');
      let seen = retries().length;
      // Nobody waits for the next try of a test.
      const hurry = async (): Promise<void> => {
        while (running) {
          await delay(2);
          const next = retries()[seen];
          if (!next) continue;
          seen += 1;
          await world.clock.pass(Number(next.payload['delayMs']));
        }
      };
      const hurrying = hurry();
      try {
        await current.engine.run(never, { untilIdle: true });
      } finally {
        running = false;
        await hurrying;
      }
      return harness.job();
    },
    job() {
      const job = current.storage.jobs.get(jobId);
      if (!job) throw new Error('the job is gone');
      return job;
    },
    roles: () => provider.calls.map((call) => call.role),
    path: () =>
      current.storage.events
        .listAfter({ seq: 0, jobId, limit: 1000 })
        .flatMap(({ payload }) =>
          typeof payload['transition'] === 'string' ? [payload['transition']] : [],
        ),
    findings: () =>
      current.storage.findings.listByJob(jobId).map((f) => [f.title, f.status] as [string, string]),
  };
  return harness;
}

/** Everything that must hold when a job is called ready. */
export function expectReady(harness: Harness): void {
  const job = harness.job();
  expect(job).toMatchObject({ state: 'READY_TO_MERGE', reasonCode: null });
  const tree = harness.storage.events
    .listAfter({ seq: 0, jobId: job.id, limit: 1000 })
    .findLast((e) => e.type === 'GATE_EVALUATED')?.payload['tree'];
  const reviews = harness.storage.reports.reviewsByJob(job.id);
  expect(reviews.at(-1)).toMatchObject({ tree, effectiveVerdict: 'READY_TO_MERGE' });
  const runs = harness.storage.validations.runsByJob(job.id).filter((r) => r.kind !== 'SETUP');
  expect(runs.at(-1)?.tree).toBe(tree);
  expect(harness.storage.attempts.active(job.id)).toBeUndefined();
  const readyStates: JobState[] = ['READY_TO_MERGE'];
  expect(harness.storage.jobs.list({ states: readyStates, limit: 9 })).toHaveLength(1);
}
