import { z } from 'zod';
import { Category, Severity, Verdict } from './enums.js';
import { AgentQuestion } from './questions.js';
import { SchemaVersion } from './version.js';

export const ReportedFinding = z.strictObject({
  /** The reviewer's own label. Kept as a note; the engine assigns the real ID. */
  reporterId: z.string().max(40),
  existingFindingId: z.string().nullable(),
  severity: Severity,
  category: Category,
  file: z.string().nullable(),
  symbol: z.string().nullable(),
  startLine: z.int().positive().nullable(),
  endLine: z.int().positive().nullable(),
  title: z.string().min(1).max(200),
  description: z.string().min(1).max(4000),
  evidence: z.string().min(1).max(4000),
  recommendation: z.string().max(4000),
  blocking: z.boolean(),
  /** Advisory only. No decision may use it. */
  confidence: z.number().min(0).max(1).nullable(),
});
export type ReportedFinding = z.infer<typeof ReportedFinding>;

export const PreviousFindingAssessment = z.strictObject({
  findingId: z.string(),
  assessment: z.enum([
    'FIXED',
    'STILL_PRESENT',
    'DISPUTE_ACCEPTED',
    'DISPUTE_REJECTED',
    'NOT_ASSESSED',
  ]),
  evidence: z.string().max(4000),
});
export type PreviousFindingAssessment = z.infer<typeof PreviousFindingAssessment>;

export const ReviewResult = z.strictObject({
  schemaVersion: SchemaVersion,
  verdict: Verdict,
  reviewedCommit: z.string(),
  reviewedContentHash: z.string(),
  summary: z.string().max(4000),
  findings: z.array(ReportedFinding).max(100),
  previousFindings: z.array(PreviousFindingAssessment),
  questions: z.array(AgentQuestion).max(10),
});
export type ReviewResult = z.infer<typeof ReviewResult>;
