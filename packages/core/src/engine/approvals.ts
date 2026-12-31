import type { ApprovalKind } from '@reviewloop/contracts';
import { createHash } from 'node:crypto';
import type { ApprovalRecord, JobRecord } from '../ports/index.js';
import type { EngineDeps } from './types.js';

/** Identifies exactly what the user is asked to allow. */
export const approvalHash = (kind: ApprovalKind, subject: ApprovalRecord['subject']): string =>
  createHash('sha256')
    .update(JSON.stringify([kind, subject]))
    .digest('hex');

/** Whether the user refused this commit because of the files it changes. */
export const isRefused = (
  deps: Pick<EngineDeps, 'store'>,
  job: JobRecord,
  commit: string,
): boolean =>
  withStatus(deps, job, 'SCOPE', 'DENIED').some(({ subject }) => subject['commit'] === commit);

const withStatus = (
  { store }: Pick<EngineDeps, 'store'>,
  job: JobRecord,
  kind: ApprovalKind,
  status: ApprovalRecord['status'],
): ApprovalRecord[] =>
  store.approvals.listByJob(job.id).filter((a) => a.kind === kind && a.status === status);

export const granted = (
  deps: Pick<EngineDeps, 'store'>,
  job: JobRecord,
  kind: ApprovalKind,
): ApprovalRecord[] => withStatus(deps, job, kind, 'GRANTED');

/** Whether the user allowed exactly this. */
export const isGranted = (
  deps: Pick<EngineDeps, 'store'>,
  job: JobRecord,
  kind: ApprovalKind,
  subject: ApprovalRecord['subject'],
): boolean => granted(deps, job, kind).some((a) => a.subjectHash === approvalHash(kind, subject));

/** Allows charges beyond the plan, for this one job. */
const OVERAGE = { scope: 'job' };

export const overageAllowed = (deps: Pick<EngineDeps, 'store'>, job: JobRecord): boolean =>
  isGranted(deps, job, 'PAID_OVERAGE', OVERAGE);

/** Records the user's own decision. Call inside a transaction. */
export function allowOverage(
  deps: Pick<EngineDeps, 'store' | 'clock' | 'ids'>,
  job: JobRecord,
  actor: string,
): void {
  if (overageAllowed(deps, job)) return;
  deps.store.approvals.decide(requestApproval(deps, job, 'PAID_OVERAGE', OVERAGE), {
    status: 'GRANTED',
    actor,
    at: deps.clock.now(),
  });
}

/** Asks the user to allow something, unless that is already asked. Call inside a transaction. */
export function requestApproval(
  deps: Pick<EngineDeps, 'store' | 'clock' | 'ids'>,
  job: JobRecord,
  kind: ApprovalKind,
  subject: ApprovalRecord['subject'],
): string {
  const subjectHash = approvalHash(kind, subject);
  const pending = withStatus(deps, job, kind, 'PENDING').find((a) => a.subjectHash === subjectHash);
  if (pending) return pending.id;
  return deps.store.approvals.insert({
    id: deps.ids.next('approval'),
    jobId: job.id,
    repositoryId: job.repositoryId,
    kind,
    subjectHash,
    subject,
    createdAt: deps.clock.now(),
  }).id;
}
