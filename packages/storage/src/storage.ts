import { join } from 'node:path';
import type { Store } from '@reviewloop/core/ports';
import { createArtifactStore } from './artifacts.js';
import { enforceForeignKeys, openDatabase, runTx } from './db.js';
import { ensurePrivateDir } from './files.js';
import { migrate } from './migrate.js';
import { createAttemptRepository } from './repositories/attempts.js';
import { createEventRepository } from './repositories/events.js';
import { createIterationRepository } from './repositories/iterations.js';
import { createJobConfigRepository } from './repositories/job-configs.js';
import { createJobRepository } from './repositories/jobs.js';
import { createLeaseRepository } from './repositories/leases.js';
import { createOutboxRepository } from './repositories/outbox.js';
import { createRepositoryRepository } from './repositories/repositories.js';
import { createAgentRunRepository } from './repositories/agent-runs.js';
import { createApprovalRepository } from './repositories/approvals.js';
import { createApplyOperationRepository } from './repositories/apply-operations.js';
import { createAuditRepository } from './repositories/audit.js';
import { createCheckpointRepository } from './repositories/checkpoints.js';
import { createFindingRepository } from './repositories/findings.js';
import { createPromptVersionRepository } from './repositories/prompt-versions.js';
import { createQuestionRepository } from './repositories/questions.js';
import { createReportRepository } from './repositories/reports.js';
import { createValidationRepository } from './repositories/validations.js';

export interface StorageOptions {
  /** ReviewLoop's own data directory. Its mode is set to 0700. */
  readonly dataDir: string;
  readonly now: () => number;
}

export interface Storage extends Store {
  close(): void;
}

export function openStorage({ dataDir, now }: StorageOptions): Storage {
  ensurePrivateDir(dataDir);
  const db = openDatabase(join(dataDir, 'reviewloop.db'));
  try {
    migrate(db, { backupDir: join(dataDir, 'backups'), now });
    enforceForeignKeys(db);
    return {
      tx: (fn) => runTx(db, fn),
      artifacts: createArtifactStore(db, join(dataDir, 'artifacts')),
      repositories: createRepositoryRepository(db),
      jobConfigs: createJobConfigRepository(db),
      jobs: createJobRepository(db),
      leases: createLeaseRepository(db),
      iterations: createIterationRepository(db),
      attempts: createAttemptRepository(db),
      events: createEventRepository(db),
      outbox: createOutboxRepository(db),
      agentRuns: createAgentRunRepository(db),
      approvals: createApprovalRepository(db),
      audit: createAuditRepository(db),
      applyOperations: createApplyOperationRepository(db),
      checkpoints: createCheckpointRepository(db),
      findings: createFindingRepository(db),
      promptVersions: createPromptVersionRepository(db),
      questions: createQuestionRepository(db),
      reports: createReportRepository(db),
      validations: createValidationRepository(db),
      close: () => {
        db.close();
      },
    };
  } catch (error) {
    db.close();
    throw error;
  }
}
