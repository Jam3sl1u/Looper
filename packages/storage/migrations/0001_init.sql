CREATE TABLE schema_migrations (
  version INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at INTEGER NOT NULL
) STRICT;
CREATE TABLE settings (
  key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at INTEGER NOT NULL
) STRICT;
CREATE TABLE repositories (
  id TEXT PRIMARY KEY,
  root_path TEXT NOT NULL UNIQUE,
  git_common_dir TEXT NOT NULL,
  disclosure_accepted_at INTEGER,
  no_checks_accepted_at INTEGER,
  created_at INTEGER NOT NULL
) STRICT;
CREATE TABLE artifacts (
  sha256 TEXT PRIMARY KEY, kind TEXT NOT NULL, bytes INTEGER NOT NULL,
  truncated INTEGER NOT NULL, redacted INTEGER NOT NULL, created_at INTEGER NOT NULL
) STRICT;
CREATE TABLE prompt_versions (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, source TEXT NOT NULL, content_sha256 TEXT NOT NULL,
  content TEXT NOT NULL, created_at INTEGER NOT NULL, UNIQUE (name, content_sha256)
) STRICT;
CREATE TABLE job_configs (
  hash TEXT PRIMARY KEY, profile TEXT NOT NULL, config_json TEXT NOT NULL, created_at INTEGER NOT NULL
) STRICT;
CREATE TABLE jobs (
  id TEXT PRIMARY KEY,
  repository_id TEXT NOT NULL REFERENCES repositories(id),
  config_hash TEXT NOT NULL REFERENCES job_configs(hash),
  state TEXT NOT NULL CHECK (state IN (
    'QUEUED','INITIALIZING','AUTHENTICATING','PREPARING_WORKTREE','BASELINE_VALIDATION',
    'INITIAL_REVIEW','PLANNING','IMPLEMENTING','VALIDATING','FOLLOW_UP_REVIEW',
    'FINAL_VERIFICATION','READY_TO_MERGE','COMPLETED','AWAITING_HUMAN_INPUT',
    'AWAITING_APPROVAL','PAUSED','RATE_LIMITED','STALE','BLOCKED','FAILED','CANCELLED')),
  resume_state TEXT,
  resume_attempt_id TEXT REFERENCES stage_attempts(id),
  reason_code TEXT,
  reason_detail TEXT,
  retry_at INTEGER,
  source_ref TEXT NOT NULL, base_ref TEXT NOT NULL,
  source_commit TEXT, base_commit TEXT, merge_base TEXT,
  branch TEXT UNIQUE, worktree_path TEXT UNIQUE,
  iteration INTEGER NOT NULL DEFAULT 0,
  final_review_count INTEGER NOT NULL DEFAULT 0,
  limits_json TEXT NOT NULL,
  supersedes_job_id TEXT REFERENCES jobs(id),
  version INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, finished_at INTEGER,
  CHECK (state NOT IN ('AWAITING_HUMAN_INPUT','AWAITING_APPROVAL','PAUSED','RATE_LIMITED','STALE','BLOCKED')
         OR resume_state IS NOT NULL)
) STRICT;
CREATE INDEX jobs_by_state ON jobs(state, created_at);
CREATE INDEX jobs_by_repository ON jobs(repository_id, created_at);
CREATE TABLE leases (
  resource TEXT PRIMARY KEY, holder TEXT NOT NULL, job_id TEXT REFERENCES jobs(id),
  epoch INTEGER NOT NULL, expires_at INTEGER NOT NULL
) STRICT;
CREATE TABLE iterations (
  id TEXT PRIMARY KEY, job_id TEXT NOT NULL REFERENCES jobs(id), number INTEGER NOT NULL,
  start_tree TEXT NOT NULL, end_tree TEXT, started_at INTEGER NOT NULL, finished_at INTEGER,
  UNIQUE (job_id, number)
) STRICT;
CREATE TABLE stage_attempts (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES jobs(id),
  iteration_id TEXT REFERENCES iterations(id),
  stage TEXT NOT NULL, ordinal INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('PREPARED','RUNNING','SUCCEEDED','FAILED','CANCELLED','INTERRUPTED')),
  input_tree TEXT, input_sha256 TEXT REFERENCES artifacts(sha256),
  config_hash TEXT NOT NULL REFERENCES job_configs(hash),
  prompt_version_id TEXT REFERENCES prompt_versions(id),
  provider TEXT, requested_model TEXT, served_model TEXT, effort TEXT, auth_mode TEXT,
  pid INTEGER, process_started_at TEXT,
  error_code TEXT, error_detail TEXT,
  transcript_sha256 TEXT REFERENCES artifacts(sha256),
  created_at INTEGER NOT NULL, started_at INTEGER, finished_at INTEGER,
  UNIQUE (job_id, stage, ordinal)
) STRICT;
CREATE UNIQUE INDEX one_active_attempt ON stage_attempts(job_id) WHERE status IN ('PREPARED','RUNNING');
CREATE TABLE provider_sessions (
  id TEXT PRIMARY KEY, attempt_id TEXT NOT NULL REFERENCES stage_attempts(id),
  provider TEXT NOT NULL, external_id TEXT NOT NULL, created_at INTEGER NOT NULL,
  UNIQUE (provider, external_id, attempt_id)
) STRICT;
CREATE TABLE usage_records (
  id TEXT PRIMARY KEY, attempt_id TEXT NOT NULL REFERENCES stage_attempts(id),
  model TEXT NOT NULL, input_tokens INTEGER, cached_input_tokens INTEGER, output_tokens INTEGER,
  provider_cost_estimate_usd REAL, raw_json TEXT NOT NULL
) STRICT;
CREATE TABLE reviews (
  id TEXT PRIMARY KEY, attempt_id TEXT NOT NULL UNIQUE REFERENCES stage_attempts(id),
  job_id TEXT NOT NULL REFERENCES jobs(id),
  kind TEXT NOT NULL CHECK (kind IN ('INITIAL','FOLLOW_UP','FINAL')),
  tree TEXT NOT NULL, config_hash TEXT NOT NULL REFERENCES job_configs(hash),
  reported_verdict TEXT NOT NULL, effective_verdict TEXT NOT NULL,
  report_json TEXT NOT NULL, created_at INTEGER NOT NULL
) STRICT;
-- Content that passed needs no second look. Any other verdict may be repeated on the same content,
-- for example when the user or a reviewer then rejected the findings.
CREATE UNIQUE INDEX one_final_review_per_tree ON reviews(job_id, tree, config_hash)
  WHERE kind = 'FINAL' AND effective_verdict = 'READY_TO_MERGE';
CREATE TABLE findings (
  id TEXT PRIMARY KEY, job_id TEXT NOT NULL REFERENCES jobs(id), number INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN (
    'OPEN','VALIDATED','IN_PROGRESS','RESOLVED','VERIFIED','REJECTED','DEFERRED','REOPENED','NEEDS_INPUT')),
  severity TEXT NOT NULL CHECK (severity IN ('CRITICAL','HIGH','MEDIUM','LOW','INFO')),
  category TEXT NOT NULL, blocking INTEGER NOT NULL,
  file TEXT, symbol TEXT, start_line INTEGER, end_line INTEGER,
  title TEXT NOT NULL, body_json TEXT NOT NULL, fingerprint TEXT NOT NULL,
  attempt_count INTEGER NOT NULL DEFAULT 0, dispute_count INTEGER NOT NULL DEFAULT 0,
  first_review_id TEXT REFERENCES reviews(id),
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  UNIQUE (job_id, number)
) STRICT;
CREATE INDEX findings_by_fingerprint ON findings(job_id, fingerprint);
CREATE TABLE finding_history (
  id TEXT PRIMARY KEY, finding_id TEXT NOT NULL REFERENCES findings(id),
  attempt_id TEXT REFERENCES stage_attempts(id), actor TEXT NOT NULL,
  from_status TEXT, to_status TEXT NOT NULL, disposition TEXT, rationale TEXT,
  evidence_json TEXT, checkpoint_id TEXT REFERENCES checkpoints(id), created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX finding_history_by_finding ON finding_history(finding_id, created_at);
CREATE TABLE finding_links (
  finding_id TEXT NOT NULL REFERENCES findings(id), other_id TEXT NOT NULL REFERENCES findings(id),
  relation TEXT NOT NULL CHECK (relation IN ('POSSIBLE_DUPLICATE','DUPLICATE')), score REAL,
  PRIMARY KEY (finding_id, other_id), CHECK (finding_id <> other_id)
) STRICT;
CREATE TABLE remediation_plans (
  id TEXT PRIMARY KEY, attempt_id TEXT NOT NULL UNIQUE REFERENCES stage_attempts(id),
  iteration_id TEXT NOT NULL REFERENCES iterations(id), plan_json TEXT NOT NULL, created_at INTEGER NOT NULL
) STRICT;
CREATE TABLE implementation_reports (
  id TEXT PRIMARY KEY, attempt_id TEXT NOT NULL UNIQUE REFERENCES stage_attempts(id),
  plan_id TEXT NOT NULL REFERENCES remediation_plans(id),
  report_json TEXT NOT NULL, actual_paths_json TEXT NOT NULL, created_at INTEGER NOT NULL
) STRICT;
CREATE TABLE checkpoints (
  id TEXT PRIMARY KEY, job_id TEXT NOT NULL REFERENCES jobs(id),
  attempt_id TEXT NOT NULL UNIQUE REFERENCES stage_attempts(id),
  commit_sha TEXT NOT NULL, parent_sha TEXT NOT NULL, tree TEXT NOT NULL,
  validation TEXT NOT NULL DEFAULT 'PENDING' CHECK (validation IN ('PENDING','PASSED','FAILED')),
  created_at INTEGER NOT NULL, UNIQUE (job_id, commit_sha)
) STRICT;
CREATE INDEX checkpoints_by_tree ON checkpoints(job_id, tree);
CREATE TABLE validation_runs (
  id TEXT PRIMARY KEY, attempt_id TEXT NOT NULL REFERENCES stage_attempts(id),
  kind TEXT NOT NULL CHECK (kind IN ('SETUP','BASELINE','ITERATION')),
  tree TEXT NOT NULL, config_hash TEXT NOT NULL REFERENCES job_configs(hash), sandbox TEXT NOT NULL,
  started_at INTEGER NOT NULL, finished_at INTEGER
) STRICT;
CREATE TABLE check_results (
  id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES validation_runs(id),
  check_name TEXT NOT NULL, required INTEGER NOT NULL, argv_json TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('PASSED','FAILED','TIMED_OUT','ERROR','SKIPPED')),
  exit_code INTEGER, duration_ms INTEGER NOT NULL, failure_signature TEXT,
  pre_existing INTEGER NOT NULL DEFAULT 0, mutated_files INTEGER NOT NULL DEFAULT 0,
  log_sha256 TEXT REFERENCES artifacts(sha256), UNIQUE (run_id, check_name)
) STRICT;
CREATE TABLE waivers (
  id TEXT PRIMARY KEY, job_id TEXT NOT NULL REFERENCES jobs(id), check_name TEXT NOT NULL,
  failure_signature TEXT NOT NULL, reason TEXT NOT NULL, actor TEXT NOT NULL, created_at INTEGER NOT NULL,
  UNIQUE (job_id, check_name, failure_signature)
) STRICT;
CREATE TABLE questions (
  id TEXT PRIMARY KEY, job_id TEXT NOT NULL REFERENCES jobs(id),
  attempt_id TEXT REFERENCES stage_attempts(id), finding_id TEXT REFERENCES findings(id),
  topic_key TEXT NOT NULL, blocking INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('OPEN','ANSWERED','WITHDRAWN')),
  question_json TEXT NOT NULL, created_at INTEGER NOT NULL
) STRICT;
CREATE UNIQUE INDEX one_open_question_per_topic ON questions(job_id, topic_key) WHERE status = 'OPEN';
CREATE TABLE answers (
  id TEXT PRIMARY KEY, question_id TEXT NOT NULL UNIQUE REFERENCES questions(id),
  choice_id TEXT, text TEXT, actor TEXT NOT NULL, client TEXT NOT NULL, created_at INTEGER NOT NULL,
  CHECK (choice_id IS NOT NULL OR text IS NOT NULL)
) STRICT;
CREATE TABLE approvals (
  id TEXT PRIMARY KEY, job_id TEXT REFERENCES jobs(id), repository_id TEXT NOT NULL REFERENCES repositories(id),
  kind TEXT NOT NULL CHECK (kind IN ('COMMAND','SCOPE','WAIVER','NETWORK','WEAKER_SANDBOX','PAID_OVERAGE')),
  subject_hash TEXT NOT NULL, subject_json TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('PENDING','GRANTED','DENIED','REVOKED')),
  actor TEXT, created_at INTEGER NOT NULL, decided_at INTEGER
) STRICT;
CREATE INDEX approvals_lookup ON approvals(repository_id, kind, subject_hash, status);
CREATE TABLE apply_operations (
  id TEXT PRIMARY KEY, job_id TEXT NOT NULL REFERENCES jobs(id), mode TEXT NOT NULL,
  target_ref TEXT NOT NULL, expected_before TEXT NOT NULL, expected_after TEXT,
  status TEXT NOT NULL CHECK (status IN ('STARTED','SUCCEEDED','CONFLICT','FAILED')),
  created_at INTEGER NOT NULL, finished_at INTEGER
) STRICT;
CREATE TABLE events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, job_id TEXT NOT NULL REFERENCES jobs(id),
  job_seq INTEGER NOT NULL, type TEXT NOT NULL, schema_version TEXT NOT NULL,
  attempt_id TEXT REFERENCES stage_attempts(id), payload_json TEXT NOT NULL, created_at INTEGER NOT NULL,
  UNIQUE (job_id, job_seq)
) STRICT;
CREATE TABLE outbox (
  id TEXT PRIMARY KEY, dedupe_key TEXT NOT NULL UNIQUE, job_id TEXT NOT NULL REFERENCES jobs(id),
  kind TEXT NOT NULL, payload_json TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('PENDING','SENDING','SENT','FAILED')),
  tries INTEGER NOT NULL DEFAULT 0, next_try_at INTEGER NOT NULL, sent_at INTEGER
) STRICT;
CREATE INDEX outbox_due ON outbox(status, next_try_at);
CREATE TABLE idempotency_keys (
  key TEXT PRIMARY KEY, request_hash TEXT NOT NULL, response_json TEXT, status_code INTEGER, expires_at INTEGER NOT NULL
) STRICT;
CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT, actor TEXT NOT NULL, action TEXT NOT NULL,
  subject TEXT NOT NULL, detail_json TEXT NOT NULL, created_at INTEGER NOT NULL
) STRICT;
