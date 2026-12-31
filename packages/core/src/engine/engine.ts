import { Answer, type ClientKind, type Id, type Remedy } from '@reviewloop/contracts';
import { applyUserDecision, DISPUTE_CHOICES, type DisputeChoice } from '../findings/index.js';
import type { MachineEvent } from '../machine/index.js';
import { type JobRecord, parseJobConfig } from '../ports/index.js';
import { allowOverage } from './approvals.js';
import { applyCommand, applyEvent } from './commit.js';
import { loadFindings, saveFindingChanges } from './findings.js';
import { isDisputeQuestion, openBlocking } from './questions.js';
import { refsMoved } from './stages/final.js';
import { STAGE_HANDLERS } from './stages/index.js';
import { createScheduler, type RunOptions } from './scheduler.js';
import { type EngineDeps, EngineError, type StageHandlers } from './types.js';

export interface NewJobRequest {
  readonly repositoryId: Id<'repository'>;
  readonly sourceRef: string;
  readonly baseRef: string;
  /** Settings and prompts, frozen by the config package. */
  readonly config: {
    readonly profile: string;
    readonly json: string;
    readonly hash: string;
    readonly prompts: readonly {
      readonly name: string;
      readonly source: string;
      readonly content: string;
      readonly sha256: string;
    }[];
  };
  /** This job is cancelled when the new one is created. */
  readonly supersedesJobId?: Id<'job'>;
}

export interface AnswerRequest {
  readonly choiceId?: string | null;
  readonly text?: string | null;
}
export interface Actor {
  readonly actor: string;
  readonly client: ClientKind;
}

export interface Engine {
  /** Creates a job. Refuses if the user has not accepted that code is sent to the providers. */
  start(request: NewJobRequest): JobRecord;
  /** Stops the work on a job. What an agent has not reported yet is lost. */
  pause(jobId: string): JobRecord;
  /**
   * Lets a paused, rate limited or blocked job go on where it stopped. A blocked one needs the
   * remedy for its reason.
   */
  resume(jobId: string, remedy?: Remedy, by?: Actor): JobRecord;
  cancel(jobId: string): JobRecord;
  /** The job goes on once every blocking question has an answer. */
  answer(questionId: string, answer: AnswerRequest, by: Actor): JobRecord;
  /** Ends a ready job. If a branch moved meanwhile, the job becomes STALE instead. */
  accept(jobId: string): Promise<JobRecord>;
  /** Works on jobs until the signal is aborted. Rejects if the engine itself fails. */
  run(signal: AbortSignal, options?: RunOptions): Promise<void>;
}

export function createEngineWith(deps: EngineDeps, handlers: StageHandlers): Engine {
  const { store, clock, ids } = deps;
  const scheduler = createScheduler(deps, handlers);

  const find = (jobId: string): JobRecord => {
    const job = store.jobs.get(jobId);
    if (!job) throw new EngineError('NOT_FOUND', `there is no job ${jobId}`);
    return job;
  };

  function parse(json: string) {
    try {
      return parseJobConfig(json);
    } catch (error) {
      throw new EngineError('INVALID_CONFIG', 'the configuration cannot be used', { cause: error });
    }
  }

  /** A change of the user. It ends whatever the job is doing now. */
  function command(
    jobId: string,
    event: MachineEvent,
    record?: (job: JobRecord) => void,
  ): JobRecord {
    const job = store.tx(() => {
      const changed = applyCommand(deps, find(jobId), event);
      record?.(changed);
      return changed;
    });
    scheduler.stop(jobId);
    scheduler.wake();
    return job;
  }

  return {
    pause: (jobId) => command(jobId, { type: 'PAUSE_REQUESTED' }),
    cancel: (jobId) => command(jobId, { type: 'CANCEL_REQUESTED' }),
    resume(jobId, remedy, by) {
      if (find(jobId).state !== 'BLOCKED') {
        if (remedy)
          throw new EngineError('REMEDY_UNSUPPORTED', 'only a blocked job takes a remedy');
        return command(jobId, { type: 'RESUME_REQUESTED' });
      }
      if (!remedy) throw new EngineError('REMEDY_REQUIRED', 'say how the problem was solved');
      if (remedy.kind === 'CHANGE_MODEL') {
        throw new EngineError(
          'REMEDY_UNSUPPORTED',
          'a job keeps its models: change the configuration and start a new job',
        );
      }
      if (remedy.kind === 'KEEP_PARTIAL_WORK' || remedy.kind === 'DISCARD_PARTIAL_WORK') {
        throw new EngineError('REMEDY_UNSUPPORTED', `${remedy.kind} is not available yet`);
      }
      return command(jobId, { type: 'REMEDY_APPLIED', remedy }, (job) => {
        if (remedy.kind === 'ALLOW_OVERAGE') allowOverage(deps, job, by?.actor ?? 'user');
      });
    },
    answer(questionId, request, by) {
      const job = store.tx(() => {
        const now = clock.now();
        const question = store.questions.get(questionId);
        if (!question) throw new EngineError('NOT_FOUND', `there is no question ${questionId}`);
        const current = find(question.jobId);
        if (current.finishedAt !== null) {
          throw new EngineError('ILLEGAL_TRANSITION', 'the job has ended');
        }
        if (question.status !== 'OPEN') {
          throw new EngineError('ALREADY_ANSWERED', 'the question is no longer open');
        }
        const parsed = Answer.safeParse({
          id: ids.next('answer'),
          questionId: question.id,
          choiceId: request.choiceId ?? null,
          text: request.text ?? null,
          ...by,
          createdAt: now,
        });
        if (!parsed.success) {
          throw new EngineError('INVALID_ANSWER', 'the answer needs a choice or a text');
        }
        const { choiceId, text } = parsed.data;
        if (choiceId !== null && !question.question.choices.some((c) => c.id === choiceId)) {
          throw new EngineError('INVALID_ANSWER', `${choiceId} is not one of the choices`);
        }
        if (isDisputeQuestion(question)) {
          if (choiceId === null || !(choiceId in DISPUTE_CHOICES)) {
            throw new EngineError('INVALID_ANSWER', 'this question needs one of the choices');
          }
          const finding = loadFindings(deps, current.id).find(
            (f) => f.record.id === question.findingId,
          );
          if (!finding) throw new Error('the finding of the question is missing');
          const decision = applyUserDecision(finding, choiceId as DisputeChoice, text);
          saveFindingChanges(deps, current.id, decision, {});
        }
        store.questions.answer(parsed.data);
        store.events.append({
          jobId: current.id,
          type: 'QUESTION_ANSWERED',
          attemptId: null,
          payload: { questionId: question.id, ...by },
          at: now,
        });
        const open = openBlocking(store.questions.listByJob(current.id)).length;
        return current.state === 'AWAITING_HUMAN_INPUT' && open === 0
          ? applyEvent(deps, current, { type: 'QUESTIONS_ANSWERED', openBlockingQuestions: 0 })
          : current;
      });
      scheduler.wake();
      return job;
    },
    async accept(jobId) {
      const job = find(jobId);
      if (job.state !== 'READY_TO_MERGE') {
        throw new EngineError('ILLEGAL_TRANSITION', `a job in state ${job.state} is not ready`);
      }
      const moved = await refsMoved(deps, job);
      return command(jobId, { type: moved ? 'REFS_MOVED' : 'RESULT_ACCEPTED' });
    },
    start({ repositoryId, sourceRef, baseRef, config, supersedesJobId }) {
      const { config: settings, prompts } = parse(config.json);
      const job = store.tx(() => {
        const now = clock.now();
        const repository = store.repositories.get(repositoryId);
        if (!repository) throw new EngineError('NOT_FOUND', `there is no ${repositoryId}`);
        if (repository.disclosureAcceptedAt === null) {
          throw new EngineError(
            'DISCLOSURE_REQUIRED',
            'accept first that code of this repository is sent to the providers',
          );
        }
        store.jobConfigs.put({ ...config, createdAt: now });
        for (const { name, source, content, sha256 } of config.prompts) {
          store.promptVersions.put({
            id: ids.next('promptVersion'),
            name,
            source,
            content,
            contentSha256: sha256,
            createdAt: now,
          });
        }
        for (const [name, sha256] of Object.entries(prompts)) {
          if (!store.promptVersions.find(name, sha256)) {
            throw new EngineError('INVALID_CONFIG', `the text of the prompt "${name}" is missing`);
          }
        }
        if (supersedesJobId !== undefined) {
          const old = find(supersedesJobId);
          if (old.repositoryId !== repositoryId) {
            throw new EngineError('NOT_FOUND', 'the job to replace is of another repository');
          }
          applyCommand(deps, old, { type: 'CANCEL_REQUESTED' });
        }
        const created = store.jobs.insert({
          id: ids.next('job'),
          repositoryId,
          configHash: config.hash,
          sourceRef,
          baseRef,
          limits: {
            maxIterations: settings.workflow.maxIterations,
            maxRepeatedFindingAttempts: settings.workflow.maxRepeatedFindingAttempts,
            maxFinalReviews: settings.limits.maxFinalReviews,
            jobActiveTime: settings.limits.jobActiveTime,
          },
          supersedesJobId: supersedesJobId ?? null,
          createdAt: now,
        });
        store.events.append({
          jobId: created.id,
          type: 'JOB_CREATED',
          attemptId: null,
          payload: { sourceRef, baseRef, configHash: config.hash },
          at: now,
        });
        return created;
      });
      if (supersedesJobId !== undefined) scheduler.stop(supersedesJobId);
      scheduler.wake();
      return job;
    },
    run: (signal, options) => scheduler.run(signal, options),
  };
}

export const createEngine = (deps: EngineDeps): Engine => createEngineWith(deps, STAGE_HANDLERS);
