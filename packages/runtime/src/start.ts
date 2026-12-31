import {
  type CommandProposal,
  type ConfigNotice,
  freezeJobConfig,
  loadConfig,
  loadPrompts,
  REPOSITORY_FILE,
} from '@reviewloop/config';
import { type Id, idSchema } from '@reviewloop/contracts';
import type { Engine } from '@reviewloop/core';
import type { IdSource, RepositoryRecord, Store } from '@reviewloop/core/ports';
import { type Git, inspectRepository, readFileAt } from '@reviewloop/git';
import { join } from 'node:path';

/** Something the user has to agree to once for each repository. */
export type Notice = 'DATA' | 'NO_CHECKS';

export interface StartRequest {
  /** A path in the checkout. */
  readonly path: string;
  readonly source?: string | undefined;
  readonly base?: string | undefined;
  readonly profile?: string | undefined;
  readonly maxIterations?: number | undefined;
  readonly supersedes?: string | undefined;
  /** Asks the user. Called only for what the user has not agreed to before. */
  readonly accept: (notice: Notice, repositoryPath: string) => Promise<boolean>;
}

export interface StartedJob {
  readonly jobId: Id<'job'>;
  readonly repositoryPath: string;
  readonly sourceRef: string;
  readonly baseRef: string;
  /** Changed files in the checkout that are not part of the review. */
  readonly uncommittedFiles: number;
  readonly secretFiles: readonly string[];
  /** Commands that the repository proposes. They do not run. */
  readonly proposals: readonly CommandProposal[];
  readonly ignoredSettings: readonly ConfigNotice[];
  /** Where the user can put commands and settings for this repository. */
  readonly repositoryConfigPath: string;
}

export class StartError extends Error {
  override readonly name = 'StartError';

  constructor(
    readonly code: 'NOT_ACCEPTED' | 'INVALID_JOB_ID',
    message: string,
  ) {
    super(message);
  }
}

export interface StartDeps {
  readonly git: Git;
  readonly store: Store;
  readonly engine: Pick<Engine, 'start'>;
  readonly ids: IdSource;
  readonly configDir: string;
  readonly now: () => number;
}

/** Checks everything that needs no provider, asks for what the user must accept, creates the job. */
export async function startJob(deps: StartDeps, request: StartRequest): Promise<StartedJob> {
  const { git, store, engine, ids, configDir, now } = deps;
  const supersedes = idSchema('job').optional().safeParse(request.supersedes);
  if (!supersedes.success) {
    throw new StartError('INVALID_JOB_ID', `"${request.supersedes ?? ''}" is not a job ID`);
  }
  const { repository, source, base, uncommittedFiles, secretFiles } = await inspectRepository(git, {
    path: request.path,
    ...(request.source !== undefined && { source: request.source }),
    ...(request.base !== undefined && { base: request.base }),
  });
  const { rootPath } = repository;

  const known = store.tx((): RepositoryRecord => {
    const found = store.repositories.findByRoot(rootPath);
    if (found) return found;
    const id = ids.next('repository');
    store.repositories.insert({
      id,
      rootPath,
      gitCommonDir: repository.commonDir,
      createdAt: now(),
    });
    const added = store.repositories.get(id);
    if (!added) throw new Error('the repository was not stored');
    return added;
  });
  const repositoryConfigPath = join(configDir, 'repos', `${known.id}.yaml`);

  // From the base, because the branch under review must not decide how it is reviewed.
  const repositoryFile = await readFileAt(git, rootPath, base.commit, REPOSITORY_FILE);
  const resolved = loadConfig({
    configDir,
    repositoryId: known.id,
    ...(repositoryFile !== null && { repositoryFile }),
    profile: request.profile,
    ...(request.maxIterations !== undefined && {
      overrides: { workflow: { maxIterations: request.maxIterations } },
    }),
  });
  const { config, proposals, notices } = resolved;
  const prompts = loadPrompts({ configDir, agents: config.agents, repositoryId: known.id });

  if (known.disclosureAcceptedAt === null) {
    if (!(await request.accept('DATA', rootPath))) {
      throw new StartError(
        'NOT_ACCEPTED',
        'Not started, because sending code to the providers was not accepted.',
      );
    }
    store.repositories.acceptDisclosure(known.id, now());
  }
  if (!config.checks.some((check) => check.required) && known.noChecksAcceptedAt === null) {
    if (!(await request.accept('NO_CHECKS', rootPath))) {
      const proposed = proposals
        .filter(({ kind }) => kind === 'check')
        .map(
          ({ name, argv }) => `\n  proposed by the repository: ${name}: ${JSON.stringify(argv)}`,
        );
      throw new StartError(
        'NOT_ACCEPTED',
        `Not started, because no required check is configured. Add one under "checks" in ${repositoryConfigPath}${proposed.join('')}`,
      );
    }
    store.repositories.acceptNoChecks(known.id, now());
  }

  const job = engine.start({
    repositoryId: known.id,
    sourceRef: source.ref,
    baseRef: base.ref,
    config: freezeJobConfig(resolved, prompts),
    ...(supersedes.data !== undefined && { supersedesJobId: supersedes.data }),
  });
  return {
    jobId: job.id,
    repositoryPath: rootPath,
    sourceRef: source.ref,
    baseRef: base.ref,
    uncommittedFiles,
    secretFiles,
    proposals,
    ignoredSettings: notices,
    repositoryConfigPath,
  };
}
