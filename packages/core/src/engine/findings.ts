import type { FindingChanges, TrackedFinding } from '../findings/index.js';
import { track } from '../findings/index.js';
import type { FindingHistoryRecord, JobRecord, MapPlace } from '../ports/index.js';
import type { EngineDeps } from './types.js';

type Deps = Pick<EngineDeps, 'store' | 'clock' | 'ids'>;

export function loadFindings(
  { store }: Pick<Deps, 'store'>,
  jobId: JobRecord['id'],
): TrackedFinding[] {
  const history = Map.groupBy(store.findings.historyByJob(jobId), (entry) => entry.findingId);
  return store.findings
    .listByJob(jobId)
    .map((finding) => track(finding, history.get(finding.id) ?? []));
}

/** Writes what a report changed. Call inside the transaction that stores the report. */
export function saveFindingChanges(
  { store, clock, ids }: Deps,
  jobId: JobRecord['id'],
  { created, changes, duplicates }: FindingChanges,
  source: Partial<Pick<FindingHistoryRecord, 'attemptId' | 'checkpointId'>> & {
    readonly reviewId?: `rev_${string}`;
  },
): void {
  const now = clock.now();
  const addHistory = (
    entry: Omit<FindingHistoryRecord, 'id' | 'attemptId' | 'checkpointId' | 'createdAt'>,
  ): void => {
    store.findings.addHistory({
      id: ids.next('findingHistory'),
      attemptId: source.attemptId ?? null,
      checkpointId: source.checkpointId ?? null,
      createdAt: now,
      ...entry,
    });
  };
  for (const { actor, possibleDuplicates, ...finding } of created) {
    const { id } = store.findings.insert({
      ...finding,
      id: ids.next('finding'),
      jobId,
      firstReviewId: source.reviewId ?? null,
      createdAt: now,
      updatedAt: now,
    });
    addHistory({
      findingId: id,
      actor,
      fromStatus: null,
      toStatus: finding.status,
      disposition: null,
      rationale: null,
      evidence: finding.body.evidence,
    });
    for (const { id: otherId, score } of possibleDuplicates) {
      store.findings.link({
        findingId: id,
        otherId: otherId as typeof id,
        relation: 'POSSIBLE_DUPLICATE',
        score,
      });
    }
  }
  for (const { id, from, to, patch, actor, disposition, rationale, evidence } of changes) {
    store.findings.update(id, { ...patch, status: to }, now);
    addHistory({
      findingId: id,
      actor,
      fromStatus: from,
      toStatus: to,
      disposition,
      rationale,
      evidence,
    });
  }
  for (const { id, of } of duplicates) {
    store.findings.link({
      findingId: id as `fnd_${string}`,
      otherId: of as `fnd_${string}`,
      relation: 'DUPLICATE',
      score: null,
    });
  }
}

/**
 * Keeps every recorded place pointing into the content of the last review, also for findings that
 * the review did not report again.
 */
export function relocate(
  { store, clock }: Deps,
  before: readonly TrackedFinding[],
  { changes }: FindingChanges,
  mapPlace: MapPlace,
): void {
  const reported = new Set(changes.filter((c) => c.patch.file !== undefined).map((c) => c.id));
  for (const { record } of before) {
    if (record.file === null || record.startLine === null || reported.has(record.id)) continue;
    const place = mapPlace({ ...record, file: record.file });
    if (place?.startLine === record.startLine && place.endLine === record.endLine) continue;
    store.findings.update(
      record.id,
      { startLine: place?.startLine ?? null, endLine: place?.endLine ?? null },
      clock.now(),
    );
  }
}
