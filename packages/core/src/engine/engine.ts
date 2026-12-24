import type { Id } from '@reviewloop/contracts';
import { type JobRecord, parseJobConfig } from '../ports/index.js';
import { applyCommand } from './commit.js';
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

export interface Engine {
  /** Creates a job. Refuses if the user has not accepted that code is sent to the providers. */
  start(request: NewJobRequest): JobRecord;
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

  return {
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
