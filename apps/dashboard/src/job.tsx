import { isWorking, shortRef, titleOf } from '@reviewloop/api-client';
import type { ChangedFiles, JobAttempt, JobDetails, JobFinding } from '@reviewloop/contracts';
import type { ComponentChildren, JSX } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { ApplyForm, ApprovalForm, QuestionForm, ResumeForm } from './forms.js';
import { Lazy, Log, messageOf, useAction, words } from './parts.js';
import { client } from './session.js';
import { State } from './state.js';

interface Loaded {
  readonly job: JobDetails;
  readonly attempts: readonly JobAttempt[];
  readonly changes: ChangedFiles | null;
}

async function load(id: string): Promise<Loaded> {
  const [job, { attempts }] = await Promise.all([client.get(id), client.history(id)]);
  return { job, attempts, changes: job.resultCommit === null ? null : await client.changes(id) };
}

const Section = ({
  title,
  count,
  children,
}: {
  readonly title: string;
  readonly count: number;
  readonly children: ComponentChildren;
}): JSX.Element | null =>
  count === 0 ? null : (
    <section>
      <h2>
        {title} <span class="count">{count}</span>
      </h2>
      {children}
    </section>
  );

const Finding = ({ finding }: { readonly finding: JobFinding }): JSX.Element => {
  const { id, title, severity, status, file, line } = finding;
  return (
    <details>
      <summary>
        <span class={`severity ${severity.toLowerCase()}`}>{words(severity)}</span> {id} {title}{' '}
        <span class="note">{words(status)}</span>
      </summary>
      {file !== null && (
        <p>
          <code>{line === null ? file : `${file}:${line}`}</code>
        </p>
      )}
      <p class="text">{finding.description}</p>
      <h3>Evidence</h3>
      <p class="text">{finding.evidence}</p>
      {finding.recommendation && (
        <>
          <h3>Recommended</h3>
          <p class="text">{finding.recommendation}</p>
        </>
      )}
    </details>
  );
};

const toneOf = (line: string): string | undefined => {
  if (line.startsWith('+') && !line.startsWith('+++')) return 'added';
  if (line.startsWith('-') && !line.startsWith('---')) return 'removed';
  return /^(diff|@@)/.test(line) ? 'place' : undefined;
};
const Patch = (text: string): JSX.Element => (
  <pre class="patch" tabIndex={0}>
    {text.split('\n').map((line, index) => (
      <span key={index} class={toneOf(line)}>
        {line}
        {'\n'}
      </span>
    ))}
  </pre>
);

const Attempt = ({
  job,
  attempt,
}: {
  readonly job: string;
  readonly attempt: JobAttempt;
}): JSX.Element => {
  const { stage, status, startedAt, finishedAt, model, error, logs } = attempt;
  const seconds = finishedAt === null ? null : Math.round((finishedAt - startedAt) / 1000);
  return (
    <li>
      <time dateTime={new Date(startedAt).toISOString()}>
        {new Date(startedAt).toLocaleTimeString()}
      </time>{' '}
      <strong>{words(stage)}</strong>{' '}
      <span class="note">
        {[words(status), ...(seconds === null ? [] : [`${seconds} s`]), model]
          .filter(Boolean)
          .join(', ')}
      </span>
      {error !== null && <p class="text">{error}</p>}
      {logs.map(({ name, sha256 }) => (
        <Log key={sha256} job={job} sha256={sha256} name={name} />
      ))}
    </li>
  );
};

function Buttons({ job }: { readonly job: JobDetails }): JSX.Element {
  const { act, problem } = useAction();
  const button = (text: string, work: () => Promise<unknown>, question?: string): JSX.Element => (
    <button
      class="plain"
      onClick={() => {
        if (question === undefined || confirm(question)) void act(work);
      }}
    >
      {text}
    </button>
  );
  const { id, state } = job;
  return (
    <>
      <p class="buttons">
        {isWorking(state) && button('Pause', () => client.pause(id))}
        {['PAUSED', 'RATE_LIMITED'].includes(state) && button('Continue', () => client.resume(id))}
        {state === 'READY_TO_MERGE' && button('Close without applying', () => client.accept(id))}
        {job.finishedAt === null &&
          button(
            'Cancel',
            () => client.cancel(id),
            'Cancel this review? It cannot be continued. What was changed stays on its own branch.',
          )}
        {job.finishedAt !== null &&
          button(
            'Remove files and branch',
            () => client.discard(id, { branch: 'delete', confirm: true }),
            `Remove ${job.worktreePath ?? 'the files'} and the branch ${job.branch ?? '-'}?`,
          )}
      </p>
      {problem}
    </>
  );
}

/** One job. `seq` grows when something happened to it. */
export function JobPage({ id, seq }: { readonly id: string; readonly seq: number }): JSX.Element {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    let isCurrent = true;
    load(id).then(
      (next) => {
        if (!isCurrent) return;
        setLoaded(next);
        setProblem(null);
      },
      (error: unknown) => {
        if (isCurrent) setProblem(messageOf(error));
      },
    );
    return () => {
      isCurrent = false;
    };
  }, [id, seq]);

  if (!loaded)
    return problem === null ? <p role="status">Loading…</p> : <p role="alert">{problem}</p>;
  const { job, attempts, changes } = loaded;
  const files = changes?.items ?? [];
  return (
    <>
      <h1>{titleOf(job)}</h1>
      <p>
        <State job={job} /> <span class="note">against {shortRef(job.baseRef)}</span>
      </p>
      {problem !== null && <p role="alert">{problem}</p>}
      {job.reasonDetail !== null && <p class="text reason">{job.reasonDetail}</p>}
      <Buttons job={job} />
      {job.questions
        .filter(({ status }) => status === 'OPEN')
        .map((question) => (
          <QuestionForm key={question.id} job={id} question={question} />
        ))}
      {job.approvals.map((approval) => (
        <ApprovalForm key={approval.id} job={id} approval={approval} />
      ))}
      {job.state === 'BLOCKED' && <ResumeForm job={job} />}
      {job.state === 'READY_TO_MERGE' &&
        (job.resultCommit === null ? <p>Nothing had to be changed.</p> : <ApplyForm job={job} />)}
      <Section title="Findings" count={job.findings.length}>
        {job.findings.map((finding) => (
          <Finding key={finding.id} finding={finding} />
        ))}
      </Section>
      <Section title="Checks" count={job.checks.length}>
        <ul class="rows">
          {job.checks.map(({ name, outcome, required, preExisting, logSha256 }) => (
            <li key={name}>
              <strong>{name}</strong>{' '}
              <span class={`state ${outcome === 'PASSED' ? 'good' : 'bad'}`}>{words(outcome)}</span>{' '}
              <span class="note">
                {[!required && 'optional', preExisting && 'failed before the review too']
                  .filter(Boolean)
                  .join(', ')}
              </span>
              {logSha256 !== null && (
                <Log key={logSha256} job={id} sha256={logSha256} name="Output" />
              )}
            </li>
          ))}
        </ul>
      </Section>
      <Section title="Changed files" count={files.length}>
        <ul class="rows">
          {files.map(({ path, kind, lines }) => (
            <li key={path}>
              <code>{path}</code>{' '}
              <span class="note">{lines === null ? kind : `${kind}, ${lines} line(s)`}</span>
            </li>
          ))}
        </ul>
        <Lazy
          key={changes?.to}
          summary="Show the changes"
          load={async () => new TextDecoder().decode(await client.patch(id))}
          render={Patch}
        />
      </Section>
      <Section title="History" count={attempts.length}>
        <ol class="rows">
          {attempts.toReversed().map((attempt) => (
            <Attempt key={attempt.id} job={id} attempt={attempt} />
          ))}
        </ol>
      </Section>
    </>
  );
}
