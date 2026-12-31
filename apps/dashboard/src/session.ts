import { type Client, createClient } from '@reviewloop/api-client';

const KEY = 'csrf';
const HEADER = 'X-ReviewLoop-CSRF';

/** A client for the daemon that this page comes from. */
export const client: Client = createClient({
  client: 'dashboard',
  locate: () => ({ baseUrl: '', headers: { [HEADER]: sessionStorage.getItem(KEY) ?? '' } }),
});

/** Exchanges the code in the address, if there is one. The cookie comes with the answer. */
export async function signIn(): Promise<void> {
  const code = /^#code=(\w+)$/.exec(location.hash)?.[1];
  if (code === undefined) return;
  // It must not stay in the history of the browser.
  history.replaceState(null, '', '/');
  const response = await fetch('/api/v1/dashboard/session', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code }),
  });
  if (!response.ok) return;
  sessionStorage.setItem(KEY, ((await response.json()) as { csrf: string }).csrf);
}
