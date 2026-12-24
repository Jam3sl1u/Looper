import { freezeJobConfig, type FrozenJobConfig, loadConfig, loadPrompts } from '@reviewloop/config';
import type { NewJobRequest } from '@reviewloop/core';
import { openStorage, type Storage } from '@reviewloop/storage';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { onTestFinished } from 'vitest';
import { ManualClock } from '../clock.js';
import { SequentialIds } from '../ids.js';
import { makeTmpDir } from '../tmp-dir.js';

export interface World {
  readonly dataDir: string;
  readonly clock: ManualClock;
  readonly ids: SequentialIds;
  /** Opens the database again, as a restarted engine does. */
  open(): Storage;
}

export function makeWorld(): World {
  const dataDir = makeTmpDir();
  const clock = new ManualClock();
  return {
    dataDir,
    clock,
    ids: new SequentialIds(),
    open() {
      const storage = openStorage({ dataDir: join(dataDir, 'data'), now: clock.now });
      onTestFinished(() => {
        storage.close();
      });
      return storage;
    },
  };
}

const configs = new Map<string, FrozenJobConfig>();

/** The real configuration and the real prompts, with the user's settings on top. */
export function makeConfig(settings = 'checks: [{ name: test, argv: [test] }]'): FrozenJobConfig {
  const known = configs.get(settings);
  if (known) return known;
  const configDir = makeTmpDir();
  mkdirSync(configDir, { recursive: true });
  writeFileSync(join(configDir, 'config.yaml'), `version: 1\n${settings}\n`);
  const resolved = loadConfig({ configDir });
  const prompts = loadPrompts({ configDir, agents: resolved.config.agents });
  const config = freezeJobConfig(resolved, prompts);
  configs.set(settings, config);
  return config;
}

/** A repository whose user accepted the data notice, and what it takes to start a job on it. */
export function makeRequest(
  storage: Storage,
  { ids }: World,
  {
    rootPath = '/repo',
    config = makeConfig(),
  }: { rootPath?: string; config?: FrozenJobConfig } = {},
): NewJobRequest {
  const id = ids.next('repository');
  storage.repositories.insert({ id, rootPath, gitCommonDir: `${rootPath}/.git`, createdAt: 1 });
  storage.repositories.acceptDisclosure(id, 1);
  return { repositoryId: id, sourceRef: 'feature', baseRef: 'main', config };
}
