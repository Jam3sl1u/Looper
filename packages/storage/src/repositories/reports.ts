import {
  ImplementationRecord,
  PlanRecord,
  type ReportRepository,
  ReviewRecord,
} from '@reviewloop/core/ports';
import type { Db } from '../db.js';
import { decode } from '../rows.js';

export function createReportRepository(db: Db): ReportRepository {
  const insertReview = db.prepare(
    `INSERT INTO reviews (id, attempt_id, job_id, kind, tree, config_hash, reported_verdict,
       effective_verdict, report_json, created_at)
     VALUES (@id, @attemptId, @jobId, @kind, @tree, @configHash, @reportedVerdict,
       @effectiveVerdict, @report, @createdAt)`,
  );
  const insertPlan = db.prepare(
    `INSERT INTO remediation_plans (id, attempt_id, iteration_id, plan_json, created_at)
     VALUES (@id, @attemptId, @iterationId, @plan, @createdAt)`,
  );
  const insertImplementation = db.prepare(
    `INSERT INTO implementation_reports (id, attempt_id, plan_id, report_json, actual_paths_json,
       created_at)
     VALUES (@id, @attemptId, @planId, @report, @actualPaths, @createdAt)`,
  );
  const reviews = db.prepare('SELECT * FROM reviews WHERE job_id = ? ORDER BY created_at, id');
  const ofJob = (table: string) =>
    db.prepare(
      `SELECT t.* FROM ${table} t JOIN stage_attempts a ON a.id = t.attempt_id
       WHERE a.job_id = ? ORDER BY t.created_at, t.id`,
    );
  const plans = ofJob('remediation_plans');
  const implementations = ofJob('implementation_reports');

  return {
    insertReview(record) {
      insertReview.run({ ...record, report: JSON.stringify(record.report) });
    },
    reviewsByJob: (jobId) => reviews.all(jobId).map((row) => decode(ReviewRecord, row, 'reviews')),
    insertPlan(record) {
      insertPlan.run({ ...record, plan: JSON.stringify(record.plan) });
    },
    plansByJob: (jobId) =>
      plans.all(jobId).map((row) => decode(PlanRecord, row, 'remediation_plans')),
    insertImplementation(record) {
      insertImplementation.run({
        ...record,
        report: JSON.stringify(record.report),
        actualPaths: JSON.stringify(record.actualPaths),
      });
    },
    implementationsByJob: (jobId) =>
      implementations
        .all(jobId)
        .map((row) => decode(ImplementationRecord, row, 'implementation_reports')),
  };
}
