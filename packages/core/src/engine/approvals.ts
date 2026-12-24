import type { ApprovalKind } from '@reviewloop/contracts';
import { createHash } from 'node:crypto';
import type { ApprovalRecord, JobRecord } from '../ports/index.js';
import type { EngineDeps } from './types.js';

const hashOf = (kind: ApprovalKind, subject: ApprovalRecord['subject']): string =>
  createHash('sha256')
    .update(JSON.stringify([kind, subject]))
    .digest('hex');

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
): boolean => granted(deps, job, kind).some((a) => a.subjectHash === hashOf(kind, subject));

/** Asks the user to allow something, unless that is already asked. Call inside a transaction. */
export function requestApproval(
  deps: Pick<EngineDeps, 'store' | 'clock' | 'ids'>,
  job: JobRecord,
  kind: ApprovalKind,
  subject: ApprovalRecord['subject'],
): string {
  const subjectHash = hashOf(kind, subject);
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
