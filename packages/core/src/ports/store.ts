import type {
  Answer,
  ApprovalKind,
  AttemptStatus,
  CheckpointValidation,
  CheckResult,
  EventEnvelope,
  JobState,
} from '@reviewloop/contracts';
import type {
  ApplyOperationRecord,
  ApprovalRecord,
  AttemptRecord,
  CheckpointRecord,
  FindingHistoryRecord,
  FindingLinkRecord,
  FindingRecord,
  ImplementationRecord,
  IterationRecord,
  JobRecord,
  OutboxRecord,
  PlanRecord,
  PromptVersionRecord,
  QuestionRecord,
  RepositoryRecord,
  ReviewRecord,
  SessionRecord,
  StoredUsage,
  ValidationRunRecord,
} from './records.js';

type Input =
  | 'iterationId'
  | 'inputTree'
  | 'inputSha256'
  | 'promptVersionId'
  | 'provider'
  | 'requestedModel'
  | 'effort'
  | 'authMode';
export type NewAttempt = Pick<
  AttemptRecord,
  'id' | 'jobId' | 'stage' | 'configHash' | 'createdAt'
> &
  Partial<Pick<AttemptRecord, Input>>;

export interface AttemptResult {
  readonly status: Exclude<AttemptStatus, 'PREPARED' | 'RUNNING'>;
  readonly servedModel?: string | null;
  readonly errorCode?: string | null;
  readonly errorDetail?: string | null;
}

export interface AttemptRepository {
  /** Creates a PREPARED attempt with the next ordinal. A job can have one active attempt. */
  insert(attempt: NewAttempt): AttemptRecord;
  get(id: string): AttemptRecord | undefined;
  /** The PREPARED or RUNNING attempt of a job. */
  active(jobId: string): AttemptRecord | undefined;
  listByJob(jobId: string): AttemptRecord[];
  /** PREPARED to RUNNING. */
  start(
    id: string,
    process: { pid: number; processStartedAt: string } | null,
    at: number,
  ): AttemptRecord;
  /** Possible in every status, because a stopped run has said something too. */
  setTranscript(id: string, sha256: string): void;
  /** PREPARED or RUNNING to a final status. */
  finish(id: string, result: AttemptResult, at: number): AttemptRecord;
}

export type NewEvent = Pick<EventEnvelope, 'jobId' | 'type' | 'attemptId' | 'payload' | 'at'>;

export interface EventRepository {
  /** Must run in the transaction that makes the change the event describes. */
  append(event: NewEvent): EventEnvelope;
  /** Events after a position, oldest first, of one job or of all. */
  listAfter(query: { seq: number; jobId?: string; limit: number }): EventEnvelope[];
  /** Position of the newest event of a job, or 0. */
  /** Of one job, or of all. */
  lastSeq(jobId?: string): number;
}

export interface IterationRepository {
  insert(record: Omit<IterationRecord, 'endTree' | 'finishedAt'>): void;
  finish(id: string, endTree: string, at: number): void;
  listByJob(jobId: string): IterationRecord[];
}

/** A frozen configuration. `json` is the exact text that `hash` covers. */
export interface JobConfigRecord {
  readonly hash: string;
  readonly profile: string;
  readonly json: string;
  readonly createdAt: number;
}

export interface JobConfigRepository {
  /** Storing the same configuration again changes nothing. */
  put(record: JobConfigRecord): void;
  /** Checks the hash, so the returned text is what the job was started with. */
  get(hash: string): JobConfigRecord | undefined;
}

export type NewJob = Pick<
  JobRecord,
  'id' | 'repositoryId' | 'configHash' | 'sourceRef' | 'baseRef' | 'limits' | 'createdAt'
> & { readonly supersedesJobId?: JobRecord['supersedesJobId'] };

/** Every job column that a patch may change. */
export const JOB_PATCH_FIELDS = [
  'state',
  'resumeState',
  'resumeAttemptId',
  'reasonCode',
  'reasonDetail',
  'retryAt',
  'sourceCommit',
  'baseCommit',
  'mergeBase',
  'branch',
  'worktreePath',
  'iteration',
  'finalReviewCount',
  'finishedAt',
] as const satisfies readonly (keyof JobRecord)[];

/** Fields left out stay as they are. Use `null` to clear one. */
export type JobPatch = Partial<Pick<JobRecord, (typeof JOB_PATCH_FIELDS)[number] | 'limits'>>;

export interface JobFilter {
  readonly states?: readonly JobState[];
  readonly repositoryId?: string;
  /** Only jobs older than this one, for paging. */
  readonly before?: string;
  readonly limit: number;
}

export interface JobRepository {
  /** Creates a job in state QUEUED. */
  insert(job: NewJob): JobRecord;
  get(id: string): JobRecord | undefined;
  /** Newest first. */
  list(filter: JobFilter): JobRecord[];
  /** Fails with VERSION_CONFLICT if the job changed since `expectedVersion` was read. */
  update(id: string, expectedVersion: number, patch: JobPatch, at: number): JobRecord;
}

export interface Lease {
  readonly resource: string;
  readonly holder: string;
  /** Rises on every acquisition, so work done under an older lease can be recognized. */
  readonly epoch: number;
  readonly expiresAt: number;
}

export interface LeaseRepository {
  /** Returns undefined while someone holds the resource, the caller included. */
  acquire(request: {
    resource: string;
    holder: string;
    jobId: string | null;
    now: number;
    ttlMs: number;
  }): Lease | undefined;
  /** Extends a lease that is still valid, else fails with LEASE_LOST. */
  renew(lease: Lease, now: number, ttlMs: number): Lease;
  /** Does nothing if the lease was already lost. */
  release(lease: Lease): void;
  /** Call in the transaction of every write that the lease protects. */
  assertHeld(lease: Lease, now: number): void;
  /** At startup: with the instance lock held, whoever has a lease is gone. */
  expireAll(): void;
}

export type NewNotification = Omit<OutboxRecord, 'status' | 'tries' | 'nextTryAt' | 'sentAt'> & {
  readonly at: number;
};

export interface OutboxRepository {
  /**
   * Queues a notification in the transaction of the change it is about. Returns false if one with
   * the same dedupe key exists, whatever its status.
   */
  enqueue(notification: NewNotification): boolean;
  /** Takes due notifications for delivery: they become SENDING, with one more try. */
  claimDue(now: number, limit: number): OutboxRecord[];
  markSent(id: string, at: number): void;
  /** Schedules another try, or gives up when `nextTryAt` is null. */
  markUndelivered(id: string, nextTryAt: number | null): void;
  /** At startup: notifications that were being sent during a crash are sent again. */
  requeueInterrupted(): number;
}

export interface RepositoryRepository {
  insert(record: Pick<RepositoryRecord, 'id' | 'rootPath' | 'gitCommonDir' | 'createdAt'>): void;
  get(id: string): RepositoryRecord | undefined;
  findByRoot(rootPath: string): RepositoryRecord | undefined;
  acceptDisclosure(id: string, at: number): void;
  acceptNoChecks(id: string, at: number): void;
}

export interface PromptVersionRepository {
  /** Returns the stored version if this name already has the same content. */
  put(record: PromptVersionRecord): PromptVersionRecord;
  get(id: string): PromptVersionRecord | undefined;
  find(name: string, contentSha256: string): PromptVersionRecord | undefined;
}

export type NewFindingRecord = Omit<FindingRecord, 'number' | 'attemptCount' | 'disputeCount'>;
export const FINDING_PATCH_FIELDS = [
  'status',
  'severity',
  'category',
  'blocking',
  'file',
  'symbol',
  'startLine',
  'endLine',
  'title',
  'fingerprint',
  'attemptCount',
  'disputeCount',
] as const satisfies readonly (keyof FindingRecord)[];
export type FindingRecordPatch = Partial<
  Pick<FindingRecord, (typeof FINDING_PATCH_FIELDS)[number] | 'body'>
>;

export interface FindingRepository {
  /** Gives the finding the next number of its job. */
  insert(finding: NewFindingRecord): FindingRecord;
  update(id: string, patch: FindingRecordPatch, at: number): FindingRecord;
  /** By number. */
  listByJob(jobId: string): FindingRecord[];
  addHistory(entry: FindingHistoryRecord): void;
  /** Of every finding of the job, oldest first. */
  historyByJob(jobId: string): FindingHistoryRecord[];
  /** A later link between the same two findings replaces the earlier one. */
  link(link: FindingLinkRecord): void;
  linksByJob(jobId: string): FindingLinkRecord[];
}

/** Every list is in the order in which the entries were made. */
export interface ReportRepository {
  insertReview(record: ReviewRecord): void;
  reviewsByJob(jobId: string): ReviewRecord[];
  insertPlan(record: PlanRecord): void;
  plansByJob(jobId: string): PlanRecord[];
  insertImplementation(record: ImplementationRecord): void;
  implementationsByJob(jobId: string): ImplementationRecord[];
}

export interface AgentRunRepository {
  /** Storing the same session again changes nothing. */
  addSession(record: SessionRecord): void;
  sessionsByAttempt(attemptId: string): SessionRecord[];
  addUsage(record: StoredUsage): void;
  usageByJob(jobId: string): StoredUsage[];
}

export interface QuestionRepository {
  /** A job can have one open question on a topic. */
  insert(question: Omit<QuestionRecord, 'status' | 'answer'>): QuestionRecord;
  get(id: string): QuestionRecord | undefined;
  listByJob(jobId: string): QuestionRecord[];
  /** Closes an open question that a stricter one on the same topic replaces. */
  withdraw(id: string): void;
  /** Fails with VERSION_CONFLICT if the question is no longer open. */
  answer(answer: Answer): QuestionRecord;
}

export interface CheckpointRepository {
  insert(record: Omit<CheckpointRecord, 'validation'>): void;
  setValidation(id: string, validation: CheckpointValidation): void;
  listByJob(jobId: string): CheckpointRecord[];
}

export interface ValidationRepository {
  start(run: Omit<ValidationRunRecord, 'finishedAt' | 'results'>): void;
  addResult(result: CheckResult): void;
  finish(runId: string, at: number): void;
  runsByJob(jobId: string): ValidationRunRecord[];
}

export interface ApprovalRepository {
  insert(record: Omit<ApprovalRecord, 'status' | 'actor' | 'decidedAt'>): ApprovalRecord;
  get(id: string): ApprovalRecord | undefined;
  listByJob(jobId: string): ApprovalRecord[];
  /** Fails with VERSION_CONFLICT if it was already decided. */
  decide(
    id: string,
    decision: { status: 'GRANTED' | 'DENIED'; actor: string; at: number },
  ): ApprovalRecord;
  /** Whether this was allowed for the whole repository, not only for one job. */
  isGrantedForRepository(repositoryId: string, kind: ApprovalKind, subjectHash: string): boolean;
}

export interface ApplyOperationRepository {
  insert(operation: Omit<ApplyOperationRecord, 'status' | 'finishedAt'>): void;
  finish(id: string, status: 'SUCCEEDED' | 'CONFLICT' | 'FAILED', at: number): void;
  /** Those that a crash interrupted, if nothing runs. */
  listStarted(): ApplyOperationRecord[];
  listByJob(jobId: string): ApplyOperationRecord[];
}

/** One decision of the user. Kept forever. */
export interface AuditEntry {
  readonly actor: string;
  readonly action: string;
  /** ID of what it was about. */
  readonly subject: string;
  readonly detail: Readonly<Record<string, unknown>>;
  readonly at: number;
}
export interface AuditRepository {
  append(entry: AuditEntry): void;
  /** Newest first. */
  list(limit: number): AuditEntry[];
}

export interface NewArtifact {
  readonly content: string | Uint8Array;
  /** What it is, such as "diff" or "check-log". */
  readonly kind: string;
  /** The content was cut to fit a size limit. */
  readonly truncated: boolean;
  /** The content went through redaction. State this honestly: it decides what may be exported. */
  readonly redacted: boolean;
  readonly createdAt: number;
}
export interface ArtifactInfo {
  readonly sha256: string;
  readonly kind: string;
  readonly bytes: number;
  readonly truncated: boolean;
  readonly redacted: boolean;
  readonly createdAt: number;
}

export interface ArtifactStore {
  /** Stores content under its hash and returns the hash. Storing it again is harmless. */
  put(artifact: NewArtifact): string;
  /** Reads content and verifies its hash. */
  get(sha256: string): Buffer;
  info(sha256: string): ArtifactInfo | undefined;
}

/** Everything the engine persists. Synchronous, so that no other work can slip into a change. */
export interface Store {
  /**
   * Runs `fn` in one write transaction. An error rolls everything back, and nested calls become
   * savepoints. `fn` must be synchronous.
   */
  tx<T>(fn: () => T): T;
  readonly artifacts: ArtifactStore;
  readonly repositories: RepositoryRepository;
  readonly jobConfigs: JobConfigRepository;
  readonly jobs: JobRepository;
  readonly leases: LeaseRepository;
  readonly iterations: IterationRepository;
  readonly attempts: AttemptRepository;
  readonly events: EventRepository;
  readonly outbox: OutboxRepository;
  readonly promptVersions: PromptVersionRepository;
  readonly findings: FindingRepository;
  readonly reports: ReportRepository;
  readonly agentRuns: AgentRunRepository;
  readonly questions: QuestionRepository;
  readonly checkpoints: CheckpointRepository;
  readonly validations: ValidationRepository;
  readonly approvals: ApprovalRepository;
  readonly audit: AuditRepository;
  readonly applyOperations: ApplyOperationRepository;
}
