import { createRedactor, createSandboxRunner, type Environment } from '@reviewloop/security';
import { type DoctorReport, runDoctor } from './doctor.js';
import { createProviders } from './providers.js';

export {
  openRuntime,
  type Runtime,
  RuntimeError,
  type RuntimeErrorCode,
  type RuntimeOptions,
} from './compose.js';
export * from './doctor.js';
export * from './providers.js';
export type { JobReport } from './report.js';
export { type Notice, type StartedJob, StartError, type StartRequest } from './start.js';
export { ConfigError } from '@reviewloop/config';
export { EngineError, REMEDIES } from '@reviewloop/core';
export type { Remedy } from '@reviewloop/contracts';
export { WorkspaceError } from '@reviewloop/core/ports';

/** `runDoctor` for this machine. */
export async function diagnose(options: {
  readonly env: Environment;
  readonly home: string;
  readonly signal: AbortSignal;
}): Promise<DoctorReport> {
  const { env, home, signal } = options;
  const redactor = createRedactor(env);
  const sandbox = createSandboxRunner();
  try {
    return await runDoctor(
      {
        platform: process.platform,
        nodeVersion: process.versions.node,
        home,
        env,
        providers: createProviders({ env, sandbox, redactor, now: Date.now }),
        sandbox,
        redact: redactor.redact,
      },
      signal,
    );
  } finally {
    await sandbox.close();
  }
}
