import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { onTestFinished } from 'vitest';

/** What the server does with one request for the model. */
export type Step =
  | { readonly tool: string; readonly input: unknown }
  | { readonly text: string }
  | { readonly status: number; readonly body: unknown }
  | 'hang';

export interface MockServer {
  readonly url: string;
  /** The requests for the model, as JSON. */
  readonly requests: Record<string, unknown>[];
  readonly headers: NodeJS.Dict<string | string[]>[];
}

type Send = (type: string, data: Readonly<Record<string, unknown>>) => void;

/** Answers every model request with the next step. The last one repeats. */
async function start(options: {
  readonly path: string;
  readonly steps: readonly Step[];
  readonly isModelRequest: (body: Record<string, unknown>) => boolean;
  readonly answer: (
    step: Exclude<Step, 'hang' | { status: number }>,
    send: Send,
    body: Record<string, unknown>,
  ) => void;
}): Promise<MockServer> {
  const requests: MockServer['requests'] = [];
  const headers: MockServer['headers'] = [];
  const stream = (response: ServerResponse): Send => {
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    return (type, data) => {
      response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    };
  };
  const server = createServer((request, response) => {
    const parts: Buffer[] = [];
    request.on('data', (part: Buffer) => parts.push(part));
    request.on('end', () => {
      const path = new URL(request.url ?? '/', 'http://localhost').pathname;
      if (request.headers.upgrade !== undefined) {
        response.writeHead(426).end(); // Codex then uses ordinary requests.
        return;
      }
      if (request.method !== 'POST' || path !== options.path) {
        response.writeHead(404, { 'content-type': 'application/json' }).end('{}');
        return;
      }
      const body = JSON.parse(Buffer.concat(parts).toString()) as Record<string, unknown>;
      let step: Step | undefined = { text: 'ok' };
      if (options.isModelRequest(body)) {
        step = options.steps[Math.min(requests.length, options.steps.length - 1)];
        requests.push(body);
        headers.push(request.headers);
      }
      if (step === undefined || step === 'hang') {
        response.writeHead(200, { 'content-type': 'text/event-stream' }).flushHeaders();
      } else if ('status' in step) {
        response.writeHead(step.status, { 'content-type': 'application/json' });
        response.end(JSON.stringify(step.body));
      } else {
        options.answer(step, stream(response), body);
        response.end();
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  onTestFinished(() => {
    server.closeAllConnections();
    server.close();
  });
  const { port } = server.address() as AddressInfo;
  return { url: `http://localhost:${String(port)}`, requests, headers };
}

/** Speaks as much of OpenAI's Responses API as Codex needs. */
export const startOpenAi = (steps: readonly Step[]): Promise<MockServer> =>
  start({
    path: '/v1/responses',
    steps,
    isModelRequest: () => true,
    answer(step, send, body) {
      send('response.created', { response: { id: 'r' } });
      let item: unknown;
      if ('tool' in step) {
        // Codex offers its shell as a function, or as a script that calls it.
        const tools = body['tools'] as { name?: string; type: string }[];
        const script = tools.find(({ type, name }) => type === 'custom' && name === 'exec');
        item = script
          ? {
              type: 'custom_tool_call',
              call_id: 'c',
              name: 'exec',
              input: `text(await tools.${step.tool}(${JSON.stringify(step.input)}))`,
            }
          : {
              type: 'function_call',
              call_id: 'c',
              name: step.tool,
              arguments: JSON.stringify(step.input),
            };
      } else {
        const content = [{ type: 'output_text', text: step.text }];
        item = { type: 'message', role: 'assistant', id: 'm', content };
      }
      send('response.output_item.done', { item });
      const usage = {
        input_tokens: 10,
        input_tokens_details: { cached_tokens: 1 },
        output_tokens: 5,
        output_tokens_details: { reasoning_tokens: 0 },
        total_tokens: 15,
      };
      send('response.completed', { response: { id: 'r', usage } });
    },
  });

/** Speaks as much of Anthropic's Messages API as Claude Code needs. */
export const startAnthropic = (steps: readonly Step[]): Promise<MockServer> =>
  start({
    path: '/v1/messages',
    steps,
    // Claude Code also asks small models, for example for a title. Those get no tools.
    isModelRequest: ({ tools }) => Array.isArray(tools) && tools.length > 0,
    answer(step, send, body) {
      const usage = { input_tokens: 10, output_tokens: 1 };
      const message = {
        id: `msg_${String(Math.random()).slice(2)}`,
        type: 'message',
        role: 'assistant',
        model: body['model'],
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage,
      };
      send('message_start', { message });
      const [block, delta, reason] =
        'tool' in step
          ? [
              { type: 'tool_use', id: `toolu_${message.id}`, name: step.tool, input: {} },
              { type: 'input_json_delta', partial_json: JSON.stringify(step.input) },
              'tool_use',
            ]
          : [{ type: 'text', text: '' }, { type: 'text_delta', text: step.text }, 'end_turn'];
      send('content_block_start', { index: 0, content_block: block });
      send('content_block_delta', { index: 0, delta });
      send('content_block_stop', { index: 0 });
      send('message_delta', {
        delta: { stop_reason: reason, stop_sequence: null },
        usage: { output_tokens: 5 },
      });
      send('message_stop', {});
    },
  });
