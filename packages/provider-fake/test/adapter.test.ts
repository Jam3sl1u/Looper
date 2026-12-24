import type { AgentEvent } from '@reviewloop/contracts';
import { type AgentRunRequest, ProviderError } from '@reviewloop/core/ports';
import { describe, expect, it } from 'vitest';
import { answer, createFakeProvider, failure, type FakeStep, playInOrder } from '../src/index.js';

const request = (change: Partial<AgentRunRequest> = {}): AgentRunRequest => ({
  attemptId: 'att',
  role: 'planning',
  model: 'm',
  effort: 'medium',
  access: 'read-only',
  workspace: '/w',
  prompt: { system: 's', task: 't' },
  outputSchema: {},
  billingMode: 'subscription',
  allowPaidOverage: false,
  onSpawn: () => undefined,
  ...change,
});
const run = (step: FakeStep, signal = new AbortController().signal, events: AgentEvent[] = []) =>
  createFakeProvider({ script: () => step }).run(request(), (e) => events.push(e), signal);
const kindOf = (promise: Promise<unknown>) =>
  promise.then(
    () => 'no error',
    (error: unknown) => (error instanceof ProviderError ? error.kind : 'other error'),
  );

describe('fake provider', () => {
  it('returns whatever the script says, valid or not', async () => {
    expect(await run(answer('{ not json'))).toEqual({ output: '{ not json' });
  });

  it('announces the run before the script acts, then edits, then answers', async () => {
    const log: string[] = [];
    const provider = createFakeProvider({
      script: () => ({
        events: [{ kind: 'session', sessionId: 's1' }],
        edit: (workspace) => void log.push(`edit ${workspace}`),
        ...answer(1),
      }),
    });
    await provider.run(
      request({ onSpawn: (process) => void log.push(`spawn ${process?.pid ?? 'none'}`) }),
      (event) => void log.push(event.kind),
      new AbortController().signal,
    );
    expect(log).toEqual(['spawn none', 'session', 'edit /w']);
  });

  it('fails with the scripted error', async () => {
    const error = await run(failure('RATE_LIMITED', { resetsAt: 5 })).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProviderError);
    expect(error).toMatchObject({ kind: 'RATE_LIMITED', resetsAt: 5 });
  });

  it.each<[string, FakeStep]>([
    ['a hang', { answer: 'hang' }],
    ['a delay', { delayMs: 60_000, ...answer(1) }],
  ])('ends %s on abort', async (_, step) => {
    const controller = new AbortController();
    const running = kindOf(run(step, controller.signal));
    setTimeout(() => {
      controller.abort();
    }, 5);
    expect(await running).toBe('CANCELLED');
  });

  it('does nothing when it is already aborted', async () => {
    let edited = false;
    const step = { edit: () => void (edited = true), ...answer(1) };
    expect(await kindOf(run(step, AbortSignal.abort()))).toBe('CANCELLED');
    expect(edited).toBe(false);
  });

  it('answers after a delay', async () => {
    expect(await run({ delayMs: 1, ...answer(1) })).toEqual({ output: 1 });
  });

  it('plays the steps of each role in order and counts calls', async () => {
    const provider = createFakeProvider({
      script: playInOrder({ planning: [answer(1), ({ nth }) => answer(nth)] }),
    });
    const play = (role: AgentRunRequest['role']) =>
      provider.run(request({ role }), () => undefined, new AbortController().signal);
    expect(await play('planning')).toEqual({ output: 1 });
    expect(await play('planning')).toEqual({ output: 2 });
    await expect(play('planning')).rejects.toThrow('no step 3 for planning');
    await expect(play('followUp')).rejects.toThrow('no step 1 for followUp');
    expect(provider.calls).toHaveLength(4);
  });

  it('is healthy by default and never claims to be a real provider', async () => {
    const { signal } = new AbortController();
    const provider = createFakeProvider({ script: () => answer(1) });
    expect(await provider.checkHealth('subscription', signal)).toMatchObject({
      provider: 'fake',
      login: 'LOGGED_IN',
    });
    const broken = createFakeProvider({
      script: () => answer(1),
      health: () => ({ login: 'LOGGED_OUT' }),
    });
    expect((await broken.checkHealth('subscription', signal)).login).toBe('LOGGED_OUT');
  });
});
