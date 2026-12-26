import {
  type JobReport,
  type Notice,
  openRuntime,
  type Runtime,
  type StartedJob,
} from '@reviewloop/runtime';
import { resolve } from 'node:path';
import type { CommandContext } from '../context.js';
import { plain, toJson } from '../text.js';
import { exitCodeOf, formatJob } from './job.js';

export interface StartOptions {
  readonly repo: string | undefined;
  readonly source: string | undefined;
  readonly base: string | undefined;
  readonly profile: string | undefined;
  readonly maxIterations: number | undefined;
  readonly supersedes: string | undefined;
  readonly acceptDataNotice: boolean;
  readonly acceptNoChecks: boolean;
  readonly json: boolean;
}

const MAX_LISTED = 5;

const NOTICES: Readonly<Record<Notice, { flag: string; text: (path: string) => string }>> = {
  DATA: {
    flag: '--accept-data-notice',
    text: (path) => `Code of ${path} will be sent to OpenAI and Anthropic.
- Their programs run here with your logins, and may read and send any file of the repository.
- The terms of your accounts with them apply. ReviewLoop is made for personal use.
- You need the right to share this code with them.
- ReviewLoop removes known kinds of secrets from its logs, but cannot find all of them.
`,
  },
  NO_CHECKS: {
    flag: '--accept-no-checks',
    text: (path) => `No required check is configured for ${path}.
Without tests or a build, nothing but the opinion of the models says that a fix works.
`,
  },
};

function describeStart(job: StartedJob): string {
  const { uncommittedFiles, secretFiles, proposals, ignoredSettings, repositoryConfigPath } = job;
  const lines = [`Job ${job.jobId}: ${job.sourceRef} against ${job.baseRef}`];
  if (uncommittedFiles > 0) {
    lines.push(`Not reviewed: ${uncommittedFiles} file(s) with changes that are not committed.`);
  }
  if (secretFiles.length > 0) {
    const more = secretFiles.length - MAX_LISTED;
    lines.push(
      `Warning: these files are in Git and may hold secrets: ${secretFiles.slice(0, MAX_LISTED).join(', ')}${more > 0 ? ` and ${more} more` : ''}`,
    );
  }
  for (const { kind, name, argv } of proposals) {
    lines.push(`Not run: the repository proposes the ${kind} "${name}": ${JSON.stringify(argv)}`);
  }
  if (proposals.length > 0) lines.push(`To run them, add them to ${repositoryConfigPath}`);
  for (const { path } of ignoredSettings) {
    lines.push(
      `Ignored: ${path} in .reviewloop.yaml, because it is less strict than your settings.`,
    );
  }
  return `${lines.map(plain).join('\n')}\n`;
}

/** Works on a job, shows its progress, and prints how it ended. */
async function follow(
  runtime: Runtime,
  jobId: string,
  { signal, stdout, stderr }: CommandContext,
  json: boolean,
): Promise<number> {
  const job: JobReport = await runtime.run(jobId, signal, ({ payload }) => {
    const { from, to } = payload;
    if (typeof to === 'string' && to !== from) stderr(`${plain(to)}\n`);
  });
  if (signal.aborted) stderr('Stopped.\n');
  stdout(json ? toJson(job) : formatJob(job));
  return exitCodeOf(job);
}

async function withRuntime(
  { env, home, providers }: CommandContext,
  use: (runtime: Runtime) => Promise<number>,
): Promise<number> {
  const runtime = openRuntime({ env, home, ...(providers && { providers }) });
  try {
    return await use(runtime);
  } finally {
    await runtime.close();
  }
}

export function start(context: CommandContext, options: StartOptions): Promise<number> {
  const { stderr, ask, cwd } = context;
  const accepted = { DATA: options.acceptDataNotice, NO_CHECKS: options.acceptNoChecks };
  return withRuntime(context, async (runtime) => {
    const job = await runtime.start({
      path: resolve(cwd, options.repo ?? '.'),
      source: options.source,
      base: options.base,
      profile: options.profile,
      maxIterations: options.maxIterations,
      supersedes: options.supersedes,
      async accept(notice, path) {
        const { flag, text } = NOTICES[notice];
        if (accepted[notice]) return true;
        stderr(`${text(plain(path))}\n`);
        if (ask) return (await ask('Type "yes" to accept: ')).trim().toLowerCase() === 'yes';
        stderr(`To accept this once for this repository, add ${flag}\n`);
        return false;
      },
    });
    stderr(describeStart(job));
    return follow(runtime, job.jobId, context, options.json);
  });
}

export function resume(
  context: CommandContext,
  { jobId, json }: { readonly jobId: string; readonly json: boolean },
): Promise<number> {
  return withRuntime(context, (runtime) => {
    runtime.resume(jobId);
    return follow(runtime, jobId, context, json);
  });
}
