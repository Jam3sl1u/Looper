import type { Doctor } from '@reviewloop/api-client';
import type { JSX } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { messageOf } from './parts.js';
import { client } from './session.js';

/** What `reviewloop doctor` says. */
export function SetupPage(): JSX.Element {
  const [report, setReport] = useState<Doctor | string | null>(null);
  useEffect(() => {
    client.doctor().then(setReport, (error: unknown) => {
      setReport(messageOf(error));
    });
  }, []);
  return (
    <>
      <h1>Setup</h1>
      {report === null && <p role="status">Checking the programs and logins…</p>}
      {typeof report === 'string' && <p role="alert">{report}</p>}
      {report !== null && typeof report === 'object' && (
        <ul class="rows">
          {report.items.map(({ name, status, message, remedy }) => (
            <li key={name}>
              <strong>{name}</strong>{' '}
              <span class={`state ${{ ok: 'good', warning: 'waiting', failed: 'bad' }[status]}`}>
                {status}
              </span>
              <p>{message}</p>
              {remedy !== null && <p>{remedy}</p>}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
