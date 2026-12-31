import { type JobReport, type Notice, type Runtime, type StartedJob } from '@reviewloop/runtime';
import { resolve } from 'node:path';
import type { CommandContext } from '../context.js';
import { plain, toJson } from '../text.js';
import { withRuntime } from '../with-runtime.js';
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
  /** Hashes of proposed commands. */
  readonly acceptCommands: readonly string[];
  readonly json: boolean;
}

const MAX_LISTED = 5;

interface NoticeText {
  readonly text: string;
  readonly flag: string;
  readonly question: string;
}

/** What the user has to know before they agree, and how to agree without a terminal. */
function noticeText(notice: Notice, path: string): NoticeText {
  if (notice.kind === 'DATA') {
    return {
      flag: '--accept-data-notice',
      question: 'Type "yes" to accept: ',
      text: `Code of ${path} will be sent to OpenAI and Anthropic.
- Their programs run here with your logins, and may read and send any file of the repository.
- The terms of your accounts with them apply. ReviewLoop is made for personal use.
- You need the right to share this code with them.
- ReviewLoop removes known kinds of secrets from its logs, but cannot find all of them.
`,
    };
  }
  if (notice.kind === 'NO_CHECKS') {
    return {
      flag: '--accept-no-checks',
      question: 'Type "yes" to accept: ',
      text: `No required check is configured for ${path}.
Without tests or a build, nothing but the opinion of the models says that a fix works.
`,
    };
  }
  return {
    flag: `--accept-command ${notice.hash}`,
    question: 'Type "yes" to run it in every review of this repository: ',
    text: `The repository proposes the ${notice.purpose} "${plain(notice.name)}":
  ${plain(JSON.stringify(notice.argv))}
It would run in the sandbox, without network.
`,
  };
}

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
export async function follow(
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

export function start(context: CommandContext, options: StartOptions): Promise<number> {
  const { stderr, ask, cwd } = context;
  const isAccepted = (notice: Notice): boolean => {
    if (notice.kind === 'COMMAND') return options.acceptCommands.includes(notice.hash);
    return notice.kind === 'DATA' ? options.acceptDataNotice : options.acceptNoChecks;
  };
  return withRuntime(context, async (runtime) => {
    const job = await runtime.start({
      path: resolve(cwd, options.repo ?? '.'),
      source: options.source,
      base: options.base,
      profile: options.profile,
      maxIterations: options.maxIterations,
      supersedes: options.supersedes,
      async accept(notice, path) {
        if (isAccepted(notice)) return true;
        const { flag, text, question } = noticeText(notice, plain(path));
        stderr(`${text}\n`);
        if (ask) return (await ask(question)).trim().toLowerCase() === 'yes';
        stderr(`To accept this once for this repository, add ${flag}\n`);
        return false;
      },
    });
    stderr(describeStart(job));
    return follow(runtime, job.jobId, context, options.json);
  });
}
