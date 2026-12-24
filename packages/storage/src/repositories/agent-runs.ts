import { type AgentRunRepository, SessionRecord, StoredUsage } from '@reviewloop/core/ports';
import type { Db } from '../db.js';
import { decode } from '../rows.js';

export function createAgentRunRepository(db: Db): AgentRunRepository {
  const addSession = db.prepare(
    `INSERT INTO provider_sessions (id, attempt_id, provider, external_id, created_at)
     VALUES (@id, @attemptId, @provider, @externalId, @createdAt)
     ON CONFLICT (provider, external_id, attempt_id) DO NOTHING`,
  );
  const sessions = db.prepare(
    'SELECT * FROM provider_sessions WHERE attempt_id = ? ORDER BY created_at, id',
  );
  const addUsage = db.prepare(
    `INSERT INTO usage_records (id, attempt_id, model, input_tokens, cached_input_tokens,
       output_tokens, provider_cost_estimate_usd, raw_json)
     VALUES (@id, @attemptId, @model, @inputTokens, @cachedInputTokens, @outputTokens,
       @providerCostEstimateUsd, @raw)`,
  );
  const usage = db.prepare(
    `SELECT u.* FROM usage_records u JOIN stage_attempts a ON a.id = u.attempt_id
     WHERE a.job_id = ? ORDER BY u.id`,
  );
  return {
    addSession(record) {
      addSession.run(record);
    },
    sessionsByAttempt: (id) =>
      sessions.all(id).map((row) => decode(SessionRecord, row, 'provider_sessions')),
    addUsage(record) {
      addUsage.run({ ...record, raw: JSON.stringify(record.raw) });
    },
    usageByJob: (jobId) => usage.all(jobId).map((row) => decode(StoredUsage, row, 'usage_records')),
  };
}
