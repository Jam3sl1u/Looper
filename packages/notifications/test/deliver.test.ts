import { type NotificationKind } from '@reviewloop/contracts';
import { expect, it } from 'vitest';
import { makeRequest, makeWorld } from '../../../tests/support/engine/setup.js';
import { deliverDue, desktopCommand, type Notification, runDelivery } from '../src/index.js';
import { makeConfig } from '../../../tests/support/engine/setup.js';

function setup(settings?: string) {
  const world = makeWorld();
  const store = world.open();
  const request = makeRequest(store, world, {
    rootPath: '/home/ada/"shop" $(x)',
    ...(settings !== undefined && { config: makeConfig(settings) }),
  });
  const configHash = request.config.hash;
  const jobId = world.ids.next('job');
  store.jobConfigs.put({
    hash: configHash,
    profile: 'standard',
    json: request.config.json,
    createdAt: 1,
  });
  store.jobs.insert({
    id: jobId,
    repositoryId: request.repositoryId,
    configHash,
    sourceRef: 'feature',
    baseRef: 'main',
    limits: {},
    createdAt: 1,
  });
  const shown: Notification[] = [];
  let failing = false;
  const deps = {
    store,
    clock: world.clock,
    notify: (notification: Notification) => {
      shown.push(notification);
      return failing ? Promise.reject(new Error('no desktop')) : Promise.resolve();
    },
  };
  return {
    world,
    store,
    deps,
    shown,
    fail: (value: boolean) => (failing = value),
    queue: (kind: NotificationKind, dedupeKey: string = kind) =>
      store.tx(() =>
        store.outbox.enqueue({
          id: world.ids.next('notification'),
          dedupeKey,
          jobId,
          kind,
          payload: { secret: 'src/app.ts has a bug' },
          at: world.clock.now(),
        }),
      ),
  };
}
const never = new AbortController().signal;

it('says which review needs what, and nothing about code', async () => {
  const t = setup();
  t.queue('QUESTION');
  t.queue('READY');
  await deliverDue(t.deps, never);
  await deliverDue(t.deps, never);
  expect(t.shown).toEqual([
    { title: 'ReviewLoop', text: 'The review of "shop" $(x) has a question for you.' },
    { title: 'ReviewLoop', text: 'The review of "shop" $(x) is ready.' },
  ]);
});

it('sends the same thing once', async () => {
  const t = setup();
  expect([t.queue('READY', 'a'), t.queue('READY', 'a')]).toEqual([true, false]);
  await deliverDue(t.deps, never);
  expect(t.shown).toHaveLength(1);
});

it('leaves out what the user turned off', async () => {
  const t = setup('notifications: { onCompletion: false }');
  t.queue('READY');
  t.queue('BLOCKED');
  await deliverDue(t.deps, never);
  expect(t.shown.map((n) => n.text)).toEqual([expect.stringContaining('is blocked')]);
});

it('tries five times, with growing pauses, and then gives up', async () => {
  const t = setup();
  t.fail(true);
  t.queue('READY');
  for (const wait of [0, 5000, 10_000, 20_000, 40_000]) {
    t.world.clock.advance(Math.max(0, wait - 1));
    const before = t.shown.length;
    if (wait > 0) await deliverDue(t.deps, never);
    expect(t.shown).toHaveLength(before);
    t.world.clock.advance(1);
    await deliverDue(t.deps, never);
    expect(t.shown).toHaveLength(before + 1);
  }
  t.world.clock.advance(1e9);
  await deliverDue(t.deps, never);
  expect(t.shown).toHaveLength(5);
});

it('sends again what a crash interrupted, and what is left when it is told to stop', async () => {
  const t = setup();
  t.queue('READY');
  t.store.outbox.claimDue(t.world.clock.now(), 1);
  await deliverDue(t.deps, never);
  expect(t.shown).toEqual([]);
  await runDelivery(t.deps, AbortSignal.abort());
  expect(t.shown).toHaveLength(1);
});

it('passes text as an argument, so that it can never run', () => {
  const evil = { title: '--help', text: '" & do shell script "x' };
  const [mac, macArgs] = desktopCommand('darwin', evil);
  expect(mac).toBe('/usr/bin/osascript');
  expect(macArgs.filter((arg) => arg.includes('shell'))).toEqual([evil.text]);
  expect(macArgs.slice(-2)).toEqual([evil.text, evil.title]);
  const [linux, linuxArgs] = desktopCommand('linux', evil);
  expect([linux, ...linuxArgs]).toEqual([
    'notify-send',
    '--app-name=ReviewLoop',
    '--',
    evil.title,
    evil.text,
  ]);
});
