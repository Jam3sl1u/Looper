import { ApiFailure, createJobs, newsOf, titleOf } from '@reviewloop/api-client';
import type { JobSummary } from '@reviewloop/contracts';
import type { JSX } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { JobPage } from './job.js';
import { client } from './session.js';
import { SetupPage } from './setup.js';
import { needsUser, State } from './state.js';

type Connection = 'connecting' | 'live' | 'lost' | 'signed out';

/** `#/jobs/<id>` or `#/setup`, so that the browser can go back. */
function useRoute(): string {
  const [route, setRoute] = useState(location.hash);
  useEffect(() => {
    const change = (): void => {
      setRoute(location.hash);
    };
    addEventListener('hashchange', change);
    return () => {
      removeEventListener('hashchange', change);
    };
  }, []);
  return route;
}

/** All jobs, live. The last ones stay while the connection is lost. */
function useJobs() {
  const [jobs, setJobs] = useState<readonly JobSummary[]>([]);
  const [connection, setConnection] = useState<Connection>('connecting');
  const [news, setNews] = useState('');
  useEffect(() => {
    const ended = new AbortController();
    const live = createJobs(
      client,
      (job, before) => {
        const all = live.all();
        if (all === null) return;
        setJobs(all);
        setConnection('live');
        const text = job ? newsOf(before, job) : null;
        if (text !== null) setNews(text);
      },
      (error) => {
        const isSignedOut = error instanceof ApiFailure && error.status === 401;
        setConnection(isSignedOut ? 'signed out' : 'lost');
        if (isSignedOut) ended.abort();
      },
    );
    void live.run(ended.signal);
    return () => {
      ended.abort();
    };
  }, []);
  return { jobs, connection, news };
}

function JobList({ jobs, open }: { readonly jobs: readonly JobSummary[]; readonly open?: string }) {
  if (jobs.length === 0) {
    return (
      <p class="hint">
        No reviews yet. Start one with <code>reviewloop start</code>.
      </p>
    );
  }
  return (
    <ul class="jobs">
      {jobs.map((job) => (
        <li key={job.id}>
          <a href={`#/jobs/${job.id}`} aria-current={job.id === open ? 'page' : undefined}>
            <span class="title">{titleOf(job)}</span>
            <State job={job} />
          </a>
        </li>
      ))}
    </ul>
  );
}

const SignedOut = (): JSX.Element => (
  <main class="alone">
    <h1>ReviewLoop</h1>
    <p>This page is not signed in, or its address was used before.</p>
    <p>
      Run <code>reviewloop dashboard</code> to open it again.
    </p>
  </main>
);

export function App(): JSX.Element {
  const route = useRoute();
  const { jobs, connection, news } = useJobs();
  const main = useRef<HTMLElement>(null);
  const isFirst = useRef(true);
  const id = /^#\/jobs\/(\w+)$/.exec(route)?.[1];
  const waiting = jobs.filter(needsUser).length;

  useEffect(() => {
    document.title = waiting > 0 ? `(${waiting}) ReviewLoop` : 'ReviewLoop';
  }, [waiting]);
  useEffect(() => {
    // So that a keyboard or a screen reader goes on in what was opened.
    if (!isFirst.current) main.current?.focus();
    isFirst.current = false;
  }, [route]);

  if (connection === 'signed out') return <SignedOut />;
  return (
    <>
      <p class="connection" role="status" hidden={connection === 'live'}>
        {connection === 'lost' &&
          'ReviewLoop does not answer. Trying again. If it was started again, run `reviewloop dashboard`.'}
        {connection === 'connecting' && 'Connecting…'}
      </p>
      <p class="unseen" role="status">
        {news}
      </p>
      <div class="columns">
        <nav aria-label="Reviews">
          <h2>Reviews</h2>
          {connection !== 'connecting' && (
            <JobList jobs={jobs} {...(id !== undefined && { open: id })} />
          )}
          <a class="setup" href="#/setup" aria-current={route === '#/setup' ? 'page' : undefined}>
            Check the setup
          </a>
        </nav>
        <main ref={main} tabIndex={-1}>
          {route === '#/setup' && <SetupPage />}
          {id !== undefined && (
            <JobPage key={id} id={id} seq={jobs.find((job) => job.id === id)?.lastSeq ?? 0} />
          )}
          {id === undefined && route !== '#/setup' && <h1 class="hint">Choose a review</h1>}
        </main>
      </div>
    </>
  );
}
