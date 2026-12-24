import { AgentRole } from '@reviewloop/contracts';
import { WorkspaceError } from '../../ports/index.js';
import { checkProvider } from '../agent-stage.js';
import { beginAttempt } from '../attempts.js';
import { commit } from '../commit.js';
import { type RunContext, type StageHandler, StageStop } from '../types.js';
import { pinsOf } from '../worktree.js';

const SUCCEEDED = { status: 'SUCCEEDED' } as const;

export const initialize: StageHandler = async (context, job) => {
  const { store, workspace, config } = context;
  const { id } = beginAttempt(context, 'INITIALIZING');
  const repository = store.repositories.get(job.repositoryId);
  if (!repository) throw new Error('the repository of the job is missing');
  // Found out now, not after the first review was paid for.
  if (!config.checks.some((c) => c.required) && repository.noChecksAcceptedAt === null) {
    throw new StageStop(
      'CHECKS_NOT_CONFIGURED',
      'no required check is configured, and reviews without checks are not accepted for this repository',
    );
  }
  const { sourceRef, baseRef } = job;
  const pins = await workspace.resolvePins({ rootPath: repository.rootPath, sourceRef, baseRef });
  commit(
    context,
    'INITIALIZING',
    {
      type: 'JOB_INITIALIZED',
      pins,
      disclosureAccepted: repository.disclosureAcceptedAt !== null,
    },
    { attempt: { id, result: SUCCEEDED } },
  );
};

const rolesOf = ({ config }: RunContext): AgentRole[] =>
  AgentRole.options.filter(
    (role) => role !== 'finalVerification' || config.agents.finalVerification.policy !== 'off',
  );

export const authenticate: StageHandler = async (context) => {
  const { id } = beginAttempt(context, 'AUTHENTICATING');
  for (const role of rolesOf(context)) await checkProvider(context, role, context.signal);
  commit(
    context,
    'AUTHENTICATING',
    { type: 'AUTH_VERIFIED' },
    { attempt: { id, result: SUCCEEDED } },
  );
};

export const prepareWorktree: StageHandler = async (context, job) => {
  const { store, workspace } = context;
  const { id } = beginAttempt(context, 'PREPARING_WORKTREE');
  const rootPath = store.repositories.get(job.repositoryId)?.rootPath;
  if (rootPath === undefined) throw new Error('the repository of the job is missing');
  const { sourceCommit } = pinsOf(job);
  const { path, branch } = await workspace.prepare({ jobId: job.id, rootPath, sourceCommit });
  const { head, headTree, tree } = await workspace.snapshot(path);
  if (head !== sourceCommit || tree !== headTree) {
    throw new WorkspaceError('AMBIGUOUS_STATE', 'the worktree is not the pinned source commit');
  }
  commit(
    context,
    'PREPARING_WORKTREE',
    { type: 'WORKTREE_READY', branch, worktreePath: path, atSource: true },
    { attempt: { id, result: SUCCEEDED } },
  );
};
