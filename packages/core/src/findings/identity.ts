import { createHash } from 'node:crypto';
import type { Category } from '@reviewloop/contracts';

/** What two reports are compared by. */
export interface Comparable {
  readonly category: Category;
  readonly file: string | null;
  readonly symbol: string | null;
  readonly startLine: number | null;
  readonly endLine: number | null;
  readonly title: string;
  readonly evidence: string;
}

// Words that say nothing about what the problem is.
const STOP_WORDS = new Set(
  'a an and are as at be been but by can does for from has have if in into is it its may no not of on or so than that the then there this to was when which will with without'.split(
    ' ',
  ),
);

export function significantWords(text: string): Set<string> {
  const words = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  return new Set(words.filter((word) => !STOP_WORDS.has(word)));
}

const digest = (parts: readonly unknown[]): string =>
  createHash('sha256').update(JSON.stringify(parts)).digest('hex');

/**
 * Equal for reports of the same problem in the same place. Line numbers are left out, because they
 * move. `citedText` is the code the report points at, used when it names no symbol.
 */
export function fingerprint(
  finding: Pick<Comparable, 'category' | 'file' | 'symbol' | 'title'>,
  citedText: string | null,
): string {
  const place = finding.symbol ?? digest(['text', (citedText ?? '').replace(/\s+/g, '')]);
  const words = [...significantWords(finding.title)].sort();
  return digest([finding.category, finding.file, place, words]);
}

/** One failure of one check. */
export const checkFingerprint = (checkName: string, failureSignature: string): string =>
  digest(['check', checkName, failureSignature]);

function overlap(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  const shared = [...a].filter((word) => b.has(word)).length;
  const total = a.size + b.size - shared;
  return total === 0 ? 0 : shared / total;
}

const linesOverlap = (a: Comparable, b: Comparable): boolean =>
  a.startLine !== null &&
  b.startLine !== null &&
  a.startLine <= (b.endLine ?? b.startLine) &&
  b.startLine <= (a.endLine ?? a.startLine);

/** From 0 to 1. Both locations must refer to the same version of the files. */
export function similarity(a: Comparable, b: Comparable): number {
  const sameFile = a.file !== null && a.file === b.file;
  const sameSymbol = a.symbol !== null && a.symbol === b.symbol;
  const score =
    (sameFile ? 0.35 : 0) +
    (sameSymbol || (sameFile && linesOverlap(a, b)) ? 0.25 : 0) +
    (a.category === b.category ? 0.15 : 0) +
    0.25 *
      overlap(
        significantWords(`${a.title} ${a.evidence}`),
        significantWords(`${b.title} ${b.evidence}`),
      );
  // Whole steps, so that a threshold such as 0.6 is not missed by a rounding error.
  return Math.round(score * 1e6) / 1e6;
}
