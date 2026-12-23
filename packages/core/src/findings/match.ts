import type { FindingRecord } from '../ports/index.js';
import { type Comparable, similarity } from './identity.js';

export interface ReportedCandidate extends Comparable {
  /** An existing finding that the reviewer named, already resolved to its ID. */
  readonly existingId: string | null;
  readonly fingerprint: string;
}

export interface Place {
  readonly file: string;
  readonly startLine: number | null;
  readonly endLine: number | null;
}
/** Follows a recorded place to the current version. Null when it no longer exists. */
export type MapPlace = (place: Place) => Place | null;

export interface Match {
  /** The existing finding this report is about, or null for a new one. */
  readonly existingId: string | null;
  /** Findings that might be the same. Kept apart, so that no problem is hidden. */
  readonly possibleDuplicates: readonly { readonly id: string; readonly score: number }[];
}

/**
 * Decides which existing finding each report is about, in the order of ADR 0010. One to one: when
 * two reports fit the same finding, the second becomes a new finding with a link.
 */
export function matchFindings(
  reported: readonly ReportedCandidate[],
  existing: readonly FindingRecord[],
  options: {
    readonly sameThreshold: number;
    readonly possibleDuplicateThreshold: number;
    readonly mapPlace: MapPlace;
  },
): Match[] {
  const current = existing.map((finding) => {
    const place =
      finding.file === null ? null : options.mapPlace({ ...finding, file: finding.file });
    return {
      id: finding.id,
      fingerprint: finding.fingerprint,
      comparable: {
        ...finding,
        ...(place ?? { startLine: null, endLine: null }),
        evidence: finding.body.evidence,
      } satisfies Comparable,
    };
  });
  const score = (r: ReportedCandidate, e: (typeof current)[number]): number =>
    r.fingerprint === e.fingerprint ? 1 : similarity(r, e.comparable);

  const matched = new Map<ReportedCandidate, string>();
  const taken = new Set<string>();
  const claim = (r: ReportedCandidate, id: string | undefined): void => {
    if (id === undefined || matched.has(r) || taken.has(id)) return;
    matched.set(r, id);
    taken.add(id);
  };

  for (const r of reported) claim(r, current.find((e) => e.id === r.existingId)?.id);
  for (const r of reported) {
    claim(r, current.find((e) => e.fingerprint === r.fingerprint && !taken.has(e.id))?.id);
  }
  reported
    .flatMap((r) => current.map((e) => ({ r, id: e.id, score: score(r, e) })))
    .filter((pair) => pair.score >= options.sameThreshold)
    .sort((a, b) => b.score - a.score)
    .forEach(({ r, id }) => {
      claim(r, id);
    });

  return reported.map((r) => {
    const existingId = matched.get(r) ?? null;
    return {
      existingId,
      possibleDuplicates:
        existingId !== null
          ? []
          : current
              .map((e) => ({ id: e.id, score: score(r, e) }))
              .filter((link) => link.score >= options.possibleDuplicateThreshold)
              .sort((a, b) => b.score - a.score),
    };
  });
}
