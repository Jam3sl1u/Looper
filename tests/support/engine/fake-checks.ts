import {
  type CheckOutput,
  type CheckRunner,
  type CheckRunRequest,
  SandboxUnavailableError,
} from '@reviewloop/core/ports';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export type CheckBehavior = (
  request: CheckRunRequest,
) => Partial<CheckOutput> | 'no sandbox' | undefined;

/**
 * By default a command succeeds, and a check fails while `src/app.ts` contains BREAK. What follows
 * it on the line is the signature of the failure.
 */
export function createFakeChecks(behave: CheckBehavior = () => undefined) {
  const calls: CheckRunRequest[] = [];
  const runner: CheckRunner = {
    sandbox: 'fake',
    async run(request, signal) {
      calls.push(request);
      await Promise.resolve();
      signal.throwIfAborted();
      const special = behave(request);
      if (special === 'no sandbox') throw new SandboxUnavailableError('there is no sandbox');
      const text = readFileSync(join(request.workspace, 'src/app.ts'), 'utf8');
      const broken = request.kind === 'SETUP' ? null : /BREAK ?(\S*)/.exec(text);
      return {
        outcome: broken ? 'FAILED' : 'PASSED',
        exitCode: broken ? 1 : 0,
        durationMs: 5,
        failureSignature: broken ? `broken-${broken[1] ?? ''}` : null,
        log: {
          content: broken ? 'it is broken' : 'all good',
          truncated: false,
          redacted: false,
        },
        ...special,
      };
    },
  };
  return { runner, calls };
}

/** For a check that formats files although it should only look at them. */
export function touch({ workspace }: CheckRunRequest): void {
  writeFileSync(join(workspace, 'src/app.ts'), 'formatted');
}
