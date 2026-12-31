import type { Runtime } from '@reviewloop/runtime';
import { once } from 'node:events';
import type { ServerResponse } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';

const POLL_MS = 150;
const HEARTBEAT_MS = 15_000;
const PAGE = 200;

/**
 * Sends every event after a position, and then new ones as they happen. It reads them from the
 * database, so a client that comes back misses nothing. It reads on only when the client has taken
 * what was sent, so a slow one costs no memory.
 */
export async function streamEvents(
  runtime: Pick<Runtime, 'events' | 'lastSeq'>,
  response: ServerResponse,
  from: { readonly after: number | null; readonly jobId?: string },
  signal: AbortSignal,
): Promise<void> {
  response.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  const closed = new AbortController();
  response.once('close', () => {
    closed.abort();
  });
  const ended = AbortSignal.any([signal, closed.signal]);
  const send = async (text: string): Promise<void> => {
    if (!response.write(text)) await once(response, 'drain', { signal: ended });
  };

  const newest = runtime.lastSeq();
  let seq = from.after ?? newest;
  try {
    // The headers alone would not reach the client yet.
    await send(': connected\n\n');
    if (seq > newest) {
      // The client knows another database. It has to load everything again.
      await send(`id: ${newest}\nevent: reset\ndata: {}\n\n`);
      seq = newest;
    }
    let quietSince = Date.now();
    while (!ended.aborted) {
      const { jobId } = from;
      const events = runtime.events({ seq, limit: PAGE, ...(jobId !== undefined && { jobId }) });
      for (const event of events) {
        await send(`id: ${event.seq}\ndata: ${JSON.stringify(event)}\n\n`);
        seq = event.seq;
      }
      if (events.length > 0) quietSince = Date.now();
      else if (Date.now() - quietSince > HEARTBEAT_MS) {
        await send(': still here\n\n');
        quietSince = Date.now();
      }
      if (events.length < PAGE) await sleep(POLL_MS, undefined, { signal: ended });
    }
  } catch (error) {
    if (!ended.aborted) throw error;
  } finally {
    response.end();
  }
}
