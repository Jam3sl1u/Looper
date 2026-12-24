import type { AgentEvent, AgentRole, Stage, UsageRecord } from '@reviewloop/contracts';
import type { z } from 'zod';
import { healthProblem } from '../billing.js';
import {
  type AgentRunRequest,
  type AttemptRecord,
  type ProviderAdapter,
  ProviderError,
  type Snapshot,
  type UntrustedSection,
} from '../ports/index.js';
import { overageAllowed } from './approvals.js';
import { beginAttempt } from './attempts.js';
import { inRun } from './commit.js';
import { TimeoutError, withTimeout } from './timeout.js';
import { type RunContext, StageStop, Superseded } from './types.js';

export const MAX_REPAIRS = 2;
const MAX_ERRORS = 30;
export const MAX_TRANSCRIPT_CHARS = 1_000_000;

export interface AgentTask<T, R> {
  readonly stage: Stage;
  readonly role: AgentRole;
  readonly worktree: string;
  /** The content the agent is given. */
  readonly before: Snapshot;
  readonly access: AgentRunRequest['access'];
  readonly timeoutMs: number;
  /** Facts from the engine and the user. */
  readonly context: string;
  readonly untrusted: readonly UntrustedSection[];
  readonly schema: z.ZodType<T>;
  readonly jsonSchema: Readonly<Record<string, unknown>>;
  /** Checks the report for contradictions. Problems go back to the agent. */
  readonly check: (
    report: T,
  ) => Promise<{ readonly value: R } | { readonly problems: readonly string[] }>;
}

export interface AgentOutcome<T, R> {
  readonly attemptId: AttemptRecord['id'];
  readonly report: T;
  readonly value: R;
  readonly servedModel: string | null;
}

/** Fails unless the provider can run this role as configured. Makes no model call. */
export async function checkProvider(
  { config, providers, clock }: RunContext,
  role: AgentRole,
  signal: AbortSignal,
): Promise<ProviderAdapter> {
  const { provider, model, effort } = config.agents[role];
  const adapter = providers[provider];
  const billingMode = config.providers[provider]?.billingMode;
  if (!adapter || !billingMode) {
    throw new StageStop('CAPABILITY_MISSING', `the provider ${provider} is not available`);
  }
  const health = await withTimeout(
    clock,
    config.timeouts.healthProbe,
    signal,
    `the health check of ${provider}`,
    (limited) => adapter.checkHealth(limited),
  );
  const problem = healthProblem(health, { billingMode, model, effort });
  if (problem) throw new StageStop(problem.reason, problem.detail);
  return adapter;
}

const describe = (error: z.ZodError): string[] =>
  error.issues.map((issue) => `${issue.path.join('.') || 'report'}: ${issue.message}`);

/** Reads what the provider reports, and notices at once what must not go on. */
class RunMonitor {
  sessionId: string | null = null;
  servedModel: string | null = null;
  readonly usage: UsageRecord[] = [];
  readonly sessions = new Set<string>();
  violation: ProviderError | null = null;
  readonly #said: string[] = [];
  #length = 0;
  #cut = false;
  readonly #abort = new AbortController();

  constructor(
    private readonly model: string,
    private readonly allowPaidOverage: boolean,
  ) {}

  get signal(): AbortSignal {
    return this.#abort.signal;
  }

  readonly sink = (event: AgentEvent): void => {
    if (event.kind === 'session') {
      this.sessionId = event.sessionId;
      this.sessions.add(event.sessionId);
    } else if (event.kind === 'message') this.#note(event.text);
    else if (event.kind === 'tool') this.#note(`[${event.name}] ${event.summary}`);
    else if (event.kind === 'warning') this.#note(`[warning] ${event.message}`);
    else if (event.kind === 'usage') this.usage.push(event.usage);
    else if (event.kind === 'servedModel') {
      this.servedModel = event.model;
      if (event.model !== this.model) {
        this.#stop('MODEL_SUBSTITUTED', `${event.model} answered instead of ${this.model}`);
      }
    } else if (event.usingPaidOverage && !this.allowPaidOverage) {
      this.#stop('PAID_OVERAGE_DETECTED', 'the provider started to charge beyond the plan');
    }
  };

  /** What the agent said and did. Null if that is nothing. */
  transcript(): { readonly text: string; readonly truncated: boolean } | null {
    return this.#said.length === 0 ? null : { text: this.#said.join('\n\n'), truncated: this.#cut };
  }

  #note(text: string): void {
    const room = MAX_TRANSCRIPT_CHARS - this.#length;
    if (text.length > room) this.#cut = true;
    if (room <= 0) return;
    this.#said.push(text.slice(0, room));
    this.#length += text.length;
  }

  #stop(kind: ProviderError['kind'], message: string): void {
    this.violation ??= new ProviderError(kind, message);
    this.#abort.abort();
  }
}

const rejection = (problems: readonly string[]): string =>
  [
    'Your last answer was rejected. Correct these problems and answer again, completely:',
    ...problems.map((problem) => `- ${problem}`),
  ].join('\n');

/**
 * Runs one agent: checks the provider, runs it, validates the report, asks for corrections and
 * verifies that the rules were kept. The caller commits the result with the returned attempt.
 */
export async function runAgent<T, R>(
  context: RunContext,
  task: AgentTask<T, R>,
): Promise<AgentOutcome<T, R>> {
  const { store, workspace, clock, ids, config, prompts, signal, jobId, promptHashes } = context;
  const { stage, role, worktree, before } = task;
  const agent = config.agents[role];
  const job = store.jobs.get(jobId);
  const text = (name: AgentRole | 'constraints') => {
    const version = store.promptVersions.find(name, promptHashes[name]);
    if (!version) throw new Error(`the text of the prompt "${name}" is missing`);
    return version;
  };
  const version = text(role);
  if (!job?.sourceCommit || !job.baseCommit || !job.mergeBase) throw new Error('no pinned commits');
  const prompt = prompts.render({
    role,
    prompt: version.content,
    constraints: text('constraints').content,
    variables: {
      iteration: job.iteration,
      maxIterations: job.limits['maxIterations'] ?? config.workflow.maxIterations,
      sourceCommit: job.sourceCommit,
      baseCommit: job.baseCommit,
      mergeBase: job.mergeBase,
      minimumSeverity: config.workflow.minimumActionableSeverity,
    },
    context: task.context,
    untrusted: task.untrusted,
  });
  const inputSha256 = store.artifacts.put({
    content: `${prompt.system}\n\n${prompt.task}`,
    kind: 'prompt',
    truncated: false,
    redacted: false,
    createdAt: clock.now(),
  });
  const attempt = beginAttempt(context, stage, {
    inputTree: before.tree,
    inputSha256,
    promptVersionId: version.id,
    provider: context.providers[agent.provider]?.id ?? null,
    requestedModel: agent.model,
    effort: agent.effort,
    authMode: config.providers[agent.provider]?.billingMode ?? null,
  });

  const allowPaidOverage = overageAllowed(context, job);
  const monitor = new RunMonitor(agent.model, allowPaidOverage);
  /** Whatever the outcome: a run that failed or was stopped has still used something. */
  const recordUse = (): void => {
    const transcript = monitor.transcript();
    const transcriptSha256 =
      transcript &&
      store.artifacts.put({
        content: context.redactor.redact(transcript.text),
        kind: 'transcript',
        truncated: transcript.truncated,
        redacted: true,
        createdAt: clock.now(),
      });
    store.tx(() => {
      if (transcriptSha256) store.attempts.setTranscript(attempt.id, transcriptSha256);
      for (const externalId of monitor.sessions) {
        store.agentRuns.addSession({
          id: ids.next('session'),
          attemptId: attempt.id,
          provider: adapterId,
          externalId,
          createdAt: clock.now(),
        });
      }
      for (const usage of monitor.usage) {
        store.agentRuns.addUsage({ ...usage, id: ids.next('usage'), attemptId: attempt.id });
      }
    });
  };
  const adapter = await checkProvider(context, role, signal);
  const adapterId = adapter.id;

  const request: AgentRunRequest = {
    attemptId: attempt.id,
    role,
    model: agent.model,
    effort: agent.effort,
    access: task.access,
    workspace: worktree,
    prompt,
    outputSchema: task.jsonSchema,
    billingMode: config.providers[agent.provider]?.billingMode ?? 'subscription',
    allowPaidOverage,
    onSpawn: (process) => {
      // A repair starts another process for the same attempt.
      inRun(context, { stage, attemptId: attempt.id }, () => {
        if (store.attempts.get(attempt.id)?.status !== 'PREPARED') return;
        store.attempts.start(
          attempt.id,
          process && { pid: process.pid, processStartedAt: process.startedAt },
          clock.now(),
        );
      });
    },
  };

  const validate = async (output: unknown) => {
    const parsed = task.schema.safeParse(output);
    if (!parsed.success) return { problems: describe(parsed.error) };
    const checked = await task.check(parsed.data);
    return 'problems' in checked ? checked : { report: parsed.data, value: checked.value };
  };

  const converse = async (limited: AbortSignal) => {
    let next = request;
    for (let repairs = 0; ; repairs += 1) {
      const { output } = await adapter.run(next, monitor.sink, limited);
      if (monitor.violation) throw monitor.violation;
      const result = await validate(output);
      if ('report' in result) return result;
      const problems = result.problems.slice(0, MAX_ERRORS);
      if (repairs === MAX_REPAIRS) {
        throw new ProviderError(
          'INVALID_AGENT_OUTPUT',
          `the report was still invalid after ${MAX_REPAIRS} corrections: ${problems.join('; ')}`,
        );
      }
      next =
        adapter.capabilities().resume && monitor.sessionId !== null
          ? { ...request, repair: { sessionId: monitor.sessionId, errors: problems } }
          : {
              ...request,
              prompt: { ...prompt, task: `${prompt.task}\n\n${rejection(problems)}` },
            };
    }
  };

  let result: Awaited<ReturnType<typeof converse>>;
  try {
    result = await withTimeout(clock, task.timeoutMs, signal, `the ${role} agent`, (limited) =>
      converse(AbortSignal.any([limited, monitor.signal])),
    );
  } catch (error) {
    if (signal.aborted) throw new Superseded('the run was stopped', { cause: error });
    if (monitor.violation) throw monitor.violation;
    if (error instanceof TimeoutError) throw new ProviderError('TIMEOUT', error.message);
    throw error;
  } finally {
    recordUse();
  }

  const after = await workspace.snapshot(worktree);
  if (after.head !== before.head) {
    throw new StageStop('POLICY_VIOLATION', 'the agent changed the Git history');
  }
  if (task.access === 'read-only' && after.tree !== before.tree) {
    throw new StageStop('POLICY_VIOLATION', 'the agent changed files in a read-only stage');
  }
  return { attemptId: attempt.id, ...result, servedModel: monitor.servedModel };
}
