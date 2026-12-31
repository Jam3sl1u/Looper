import {
  adoptCommands,
  type CommandProposal,
  freezeJobConfig,
  loadConfig,
  loadPrompts,
  REPOSITORY_FILE,
} from '@reviewloop/config';
import {
  idSchema,
  type Notice,
  type StartJobRequest,
  type StartJobResponse,
} from '@reviewloop/contracts';
import { approvalHash, type Engine } from '@reviewloop/core';
import type { IdSource, RepositoryRecord, Store } from '@reviewloop/core/ports';
import { type Git, inspectRepository, readFileAt } from '@reviewloop/git';
import { join } from 'node:path';

/** The user has to decide something first, or gave an ID that cannot be one. */
export class StartError extends Error {
  override readonly name = 'StartError';

  constructor(
    readonly code: 'NOT_ACCEPTED' | 'INVALID_JOB_ID',
    message: string,
    /** What to ask. Null if the user said no. */
    readonly notice: Notice | null = null,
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
  readonly actor: string;
}

/**
 * Checks everything that needs no provider and creates the job. Stops at the first thing that the
 * user has not decided yet.
 */
export async function startJob(
  deps: StartDeps,
  request: StartJobRequest,
): Promise<StartJobResponse> {
  const { git, store, engine, ids, configDir, now, actor } = deps;
  const supersedes = idSchema('job').optional().safeParse(request.supersedes);
  if (!supersedes.success) {
    throw new StartError('INVALID_JOB_ID', `"${request.supersedes ?? ''}" is not a job ID`);
  }
  const { repository, source, base, uncommittedFiles, secretFiles } = await inspectRepository(git, {
    path: request.repoPath,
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
  const prompts = loadPrompts({
    configDir,
    agents: resolved.config.agents,
    repositoryId: known.id,
  });

  const isAccepted = (notice: Notice): boolean => {
    if (request.accept?.includes(notice.key)) return true;
    if (request.decline?.includes(notice.key)) return false;
    throw new StartError('NOT_ACCEPTED', 'the user has to decide something first', notice);
  };
  if (known.disclosureAcceptedAt === null) {
    if (!isAccepted({ kind: 'DATA', key: 'data', repositoryPath: rootPath })) {
      throw new StartError(
        'NOT_ACCEPTED',
        'Not started, because sending code to the providers was not accepted.',
      );
    }
    store.repositories.acceptDisclosure(known.id, now());
  }
  const approved = new Set<CommandProposal>();
  for (const proposal of resolved.proposals) {
    const { name, argv, kind: purpose } = proposal;
    const subject = { argv, network: false, directory: '.' };
    const hash = approvalHash('COMMAND', subject);
    if (!store.approvals.isGrantedForRepository(known.id, 'COMMAND', hash)) {
      const notice = { key: hash, repositoryPath: rootPath, name, purpose, argv: [...argv] };
      if (!isAccepted({ kind: 'COMMAND', ...notice })) continue;
      store.tx(() => {
        const at = now();
        const { id } = store.approvals.insert({
          id: ids.next('approval'),
          jobId: null,
          repositoryId: known.id,
          kind: 'COMMAND',
          subjectHash: hash,
          subject,
          createdAt: at,
        });
        store.approvals.decide(id, { status: 'GRANTED', actor, at });
        store.audit.append({
          actor,
          action: 'APPROVAL_GRANTED',
          subject: id,
          detail: { kind: 'COMMAND', repositoryId: known.id, subject },
          at,
        });
      });
    }
    approved.add(proposal);
  }
  const effective = adoptCommands(resolved, (proposal) => approved.has(proposal));
  const { config, proposals, notices } = effective;

  if (!config.checks.some((check) => check.required) && known.noChecksAcceptedAt === null) {
    if (!isAccepted({ kind: 'NO_CHECKS', key: 'no-checks', repositoryPath: rootPath })) {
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
    config: freezeJobConfig(effective, prompts),
    ...(supersedes.data !== undefined && { supersedesJobId: supersedes.data }),
  });
  return {
    jobId: job.id,
    repositoryPath: rootPath,
    sourceRef: source.ref,
    baseRef: base.ref,
    uncommittedFiles,
    secretFiles: [...secretFiles],
    proposals: proposals.map(({ kind, name, argv }) => ({ kind, name, argv: [...argv] })),
    ignoredSettings: notices.map(({ path }) => path),
    repositoryConfigPath,
  };
}
