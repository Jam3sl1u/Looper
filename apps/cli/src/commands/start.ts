import { ApiFailure, type Client } from '@reviewloop/api-client';
import { Notice, type StartJobRequest, type StartJobResponse } from '@reviewloop/contracts';
import { resolve } from 'node:path';
import type { CommandContext } from '../context.js';
import { connect } from '../connect.js';
import { plain, toJson } from '../text.js';
import { follow } from './follow.js';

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
  /** Does not wait for the result. */
  readonly detach: boolean;
  readonly json: boolean;
}

const MAX_LISTED = 5;

interface NoticeText {
  readonly text: string;
  readonly flag: string;
  readonly question: string;
}

/** What the user has to know before they agree, and how to agree without a terminal. */
function noticeText(notice: Notice): NoticeText {
  const path = plain(notice.repositoryPath);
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
    flag: `--accept-command ${notice.key}`,
    question: 'Type "yes" to run it in every review of this repository: ',
    text: `The repository proposes the ${notice.purpose} "${plain(notice.name)}":
  ${plain(JSON.stringify(notice.argv))}
It would run in the sandbox, without network.
`,
  };
}

function describeStart(job: StartJobResponse): string {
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
  for (const path of ignoredSettings) {
    lines.push(
      `Ignored: ${path} in .reviewloop.yaml, because it is less strict than your settings.`,
    );
  }
  return `${lines.map(plain).join('\n')}\n`;
}

/** Starts the job, and asks for each thing that the user has not decided for this repository. */
async function request(
  client: Client,
  first: StartJobRequest,
  { ask, stderr }: CommandContext,
): Promise<StartJobResponse> {
  const accept = [...(first.accept ?? [])];
  const decline: string[] = [];
  for (;;) {
    try {
      return await client.start({ ...first, accept, decline });
    } catch (error) {
      const notice =
        error instanceof ApiFailure && error.code === 'NOT_ACCEPTED'
          ? Notice.safeParse(error.details['notice']).data
          : undefined;
      if (!notice) throw error;
      const { flag, text, question } = noticeText(notice);
      stderr(`${text}\n`);
      if (ask && (await ask(question)).trim().toLowerCase() === 'yes') accept.push(notice.key);
      else {
        if (!ask) stderr(`To accept this once for this repository, add ${flag}\n`);
        decline.push(notice.key);
      }
    }
  }
}

export async function start(context: CommandContext, options: StartOptions): Promise<number> {
  const { source, base, profile, maxIterations, supersedes } = options;
  const client = await connect(context);
  const job = await request(
    client,
    {
      repoPath: resolve(context.cwd, options.repo ?? '.'),
      ...(source !== undefined && { source }),
      ...(base !== undefined && { base }),
      ...(profile !== undefined && { profile }),
      ...(maxIterations !== undefined && { maxIterations }),
      ...(supersedes !== undefined && { supersedes }),
      accept: [
        ...(options.acceptDataNotice ? ['data'] : []),
        ...(options.acceptNoChecks ? ['no-checks'] : []),
        ...options.acceptCommands,
      ],
    },
    context,
  );
  context.stderr(describeStart(job));
  if (!options.detach) return follow(client, job.jobId, context, { json: options.json });
  context.stdout(options.json ? toJson({ jobId: job.jobId }) : `${job.jobId}\n`);
  return 0;
}
