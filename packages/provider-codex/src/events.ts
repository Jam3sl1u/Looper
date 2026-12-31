import type { ThreadEvent, ThreadItem } from '@openai/codex-sdk';
import type { AgentEvent } from '@reviewloop/contracts';

const MAX_SUMMARY = 300;
const shorten = (text: string): string =>
  text.length > MAX_SUMMARY ? `${text.slice(0, MAX_SUMMARY)}…` : text;

function fromItem(item: ThreadItem): AgentEvent | undefined {
  switch (item.type) {
    case 'agent_message':
      return { kind: 'message', text: item.text };
    case 'command_execution':
      return { kind: 'tool', name: 'command', summary: shorten(item.command) };
    case 'file_change':
      return {
        kind: 'tool',
        name: 'edit',
        summary: shorten(item.changes.map((change) => change.path).join(', ')),
      };
    case 'mcp_tool_call':
      return { kind: 'tool', name: 'mcp', summary: `${item.server}.${item.tool}` };
    case 'tool_call':
      return { kind: 'tool', name: item.tool, summary: '' };
    case 'web_search':
      return { kind: 'tool', name: 'web search', summary: shorten(item.query) };
    case 'error':
      return { kind: 'warning', message: shorten(item.message) };
    case 'reasoning':
    case 'todo_list':
    case 'hook_prompt':
    case 'function_call_output':
    case 'collab_tool_call':
    case 'sub_agent_activity':
    default: // A newer kind.
      return undefined;
  }
}

/** Follows the events of one run. */
export class CodexRunReader {
  /** The last message, which is the answer. */
  answer: string | null = null;
  completed = false;
  failure: string | null = null;
  /** Codex also uses `error` events for things it recovers from, such as a lost connection. */
  lastError: string | null = null;

  constructor(private readonly model: string) {}

  read(event: ThreadEvent): AgentEvent | undefined {
    switch (event.type) {
      case 'thread.started':
        return { kind: 'session', sessionId: event.thread_id };
      case 'item.completed':
        if (event.item.type === 'agent_message') this.answer = event.item.text;
        return fromItem(event.item);
      case 'turn.completed': {
        this.completed = true;
        const { input_tokens, cached_input_tokens, output_tokens } = event.usage;
        return {
          kind: 'usage',
          usage: {
            // The one that was asked for. Codex does not say which one answered.
            model: this.model,
            inputTokens: input_tokens,
            cachedInputTokens: cached_input_tokens,
            outputTokens: output_tokens,
            providerCostEstimateUsd: null,
            raw: { ...event.usage },
          },
        };
      }
      case 'turn.failed':
        this.failure = event.error.message;
        return undefined;
      case 'error':
        this.lastError = event.message;
        return { kind: 'warning', message: shorten(event.message) };
      case 'turn.started':
      case 'item.started':
      case 'item.updated':
      default: // A newer kind.
        return undefined;
    }
  }
}
