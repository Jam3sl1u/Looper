import { SandboxManager } from '@anthropic-ai/sandbox-runtime';
import { randomBytes } from 'node:crypto';
import { quoteArgs } from './quote.js';
import {
  type SandboxCommand,
  SandboxError,
  type SandboxRunner,
  type SandboxStatus,
  type WrappedCommand,
} from './runner.js';

const LINUX_REMEDY =
  'Install bubblewrap, socat and ripgrep (on Ubuntu: sudo apt install bubblewrap socat ripgrep) and allow unprivileged user namespaces';

/** Taken literally, so that a path with a `*` in it is no pattern. */
const literal = (paths: readonly string[]) =>
  paths.map((path) => ({ path, literal: true as const }));

/** Runs commands in Seatbelt on macOS and bubblewrap on Linux. */
export function createSandboxRunner(): SandboxRunner {
  let ready: Promise<void> | undefined;

  function check(): SandboxStatus {
    if (!['darwin', 'linux'].includes(process.platform) || !SandboxManager.isSupportedPlatform()) {
      return {
        ok: false,
        problems: [
          { detail: `no sandbox for ${process.platform}`, remedy: 'Use macOS, Linux or WSL 2' },
        ],
      };
    }
    const remedy =
      process.platform === 'linux' ? LINUX_REMEDY : 'Make sure that /usr/bin/sandbox-exec exists';
    const { errors } = SandboxManager.checkDependencies();
    return { ok: errors.length === 0, problems: errors.map((detail) => ({ detail, remedy })) };
  }

  /** The library is one object per process: start it closed, then open it for each command. */
  function initialize(): Promise<void> {
    return SandboxManager.initialize({
      network: { allowedDomains: [], deniedDomains: [] },
      filesystem: { denyRead: [], allowRead: [], allowWrite: [], denyWrite: [] },
    });
  }

  async function wrap(command: SandboxCommand): Promise<WrappedCommand> {
    const { ok, problems } = check();
    if (!ok) throw new SandboxError(problems.map(({ detail }) => detail).join('; '));
    // The only thing that ties a connection to its command, so it must not be guessable.
    const commandId = randomBytes(16).toString('base64url');
    const release = (): void => {
      SandboxManager.unregisterCommandNetworkLists(commandId);
      SandboxManager.cleanupAfterCommand();
    };
    try {
      ready ??= initialize();
      await ready;
      SandboxManager.registerCommandNetworkLists(commandId, {
        allowedDomains: [...command.hosts],
      });
      // The library changes some variables, so set them again inside. It uses one temporary
      // directory for all commands. And it exempts local addresses from its proxy, which only
      // breaks them, because nothing can be reached without the proxy.
      const { TMPDIR } = command.env;
      const inner = ['/usr/bin/env', 'NO_PROXY=', 'no_proxy='];
      if (TMPDIR !== undefined) inner.push(`TMPDIR=${TMPDIR}`);
      const { argv } = await SandboxManager.wrapWithSandboxArgv(
        quoteArgs([...inner, ...command.argv]),
        '/bin/sh',
        {
          filesystem: {
            denyRead: literal(command.read.deny),
            allowRead: literal(command.read.allow),
            allowWrite: literal(command.write.allow),
            denyWrite: literal(command.write.deny),
          },
        },
        undefined,
        undefined,
        { commandId, commandText: 'reviewloop' },
      );
      // The library also returns this whole process's environment, which must not be used.
      return { argv, env: command.env, release };
    } catch (error) {
      release();
      throw new SandboxError(
        `the sandbox did not start: ${error instanceof Error ? error.message : 'unknown error'}`,
        { cause: error },
      );
    }
  }

  return {
    name: process.platform === 'darwin' ? 'seatbelt' : 'bubblewrap',
    check,
    wrap,
    async close() {
      if (ready === undefined) return;
      ready = undefined;
      await SandboxManager.reset();
    },
  };
}
