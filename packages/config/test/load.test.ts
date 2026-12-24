import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  canonicalJson,
  freezeJobConfig,
  listProfiles,
  loadConfig,
  loadPrompts,
  sha256,
} from '../src/index.js';
import { codeOf, customProfile, makeConfigDir, REPO_ID } from './workspace.js';

describe('precedence', () => {
  const user = 'config.yaml';
  const repo = `repos/${REPO_ID}.yaml`;
  const files = {
    'profiles/mine.yaml': customProfile(11),
    [user]: 'profile: mine\nworkflow: { maxIterations: 12 }\n',
    [repo]: 'workflow: { maxIterations: 13 }\n',
  };
  const iterations = (names: string[], flag?: number) =>
    loadConfig({
      configDir: makeConfigDir(
        Object.fromEntries(Object.entries(files).filter(([name]) => names.includes(name))),
      ),
      repositoryId: REPO_ID,
      ...(names.includes('profiles/mine.yaml') && { profile: 'mine' }),
      ...(flag !== undefined && { overrides: { workflow: { maxIterations: flag } } }),
    }).config.workflow.maxIterations;

  it('is flag, repository settings, user settings, profile, defaults', () => {
    const all = Object.keys(files);
    expect(iterations(all, 14)).toBe(14);
    expect(iterations(all)).toBe(13);
    expect(iterations(['profiles/mine.yaml', user])).toBe(12);
    expect(iterations(['profiles/mine.yaml'])).toBe(11);
    expect(iterations([])).toBe(5);
  });

  it('chooses the profile from the flag, then repository, then user settings', () => {
    const configDir = makeConfigDir({
      [user]: 'profile: quick\n',
      [repo]: 'profile: deep\n',
    });
    const profile = (input: object) => loadConfig({ configDir, ...input }).config.profile;
    expect(profile({ repositoryId: REPO_ID, profile: 'standard' })).toBe('standard');
    expect(profile({ repositoryId: REPO_ID })).toBe('deep');
    expect(profile({})).toBe('quick');
    expect(loadConfig({ configDir: makeConfigDir() }).config.profile).toBe('standard');
  });
});

describe('merging', () => {
  it('replaces lists and keeps settings that a layer does not mention', () => {
    const { config } = loadConfig({
      configDir: makeConfigDir({
        'config.yaml': 'riskPaths: [billing/**]\nworkflow: { maxIterations: 3 }\n',
      }),
    });
    expect(config.riskPaths).toEqual(['billing/**']);
    expect(config.workflow).toMatchObject({ maxIterations: 3, maxRepeatedFindingAttempts: 2 });
  });

  it('does not keep the old label when only the model changes', () => {
    const { agents } = loadConfig({
      configDir: makeConfigDir({ 'config.yaml': 'agents: { planning: { model: other-model } }\n' }),
      overrides: { agents: { implementation: { effort: 'high' } } },
    }).config;
    expect(agents.planning).toMatchObject({
      model: 'other-model',
      requestedModel: 'other-model',
      effort: 'medium',
    });
    expect(agents.implementation).toMatchObject({
      model: 'claude-sonnet-5-5',
      requestedModel: 'Claude Sonnet 5.5',
      effort: 'high',
    });
  });

  it('gives a frozen result', () => {
    const { config } = loadConfig({ configDir: makeConfigDir() });
    expect(() => {
      config.workflow.maxIterations = 99;
    }).toThrow(TypeError);
  });
});

describe('sources that may not change some settings', () => {
  it.each([
    { providers: { claude: { billingMode: 'apiKey' } } },
    { sandbox: { mode: 'enforced' } },
    { checks: [] },
    { agents: { planning: { prompt: 'x.md' } } },
    { agents: { planning: { provider: 'codex', model: 'x' } } },
    { workflow: { maxConcurrentJobs: 2 } },
    { profile: 'deep' },
  ])('refuses the flag %j', (overrides) => {
    expect(codeOf(() => loadConfig({ configDir: makeConfigDir(), overrides }))).toBe(
      'INVALID_CONFIG',
    );
  });

  it.each(['providers: { claude: { billingMode: apiKey } }', 'checks: []', 'sandbox: {}'])(
    'refuses a profile with %s',
    (extra) => {
      const configDir = makeConfigDir({ 'profiles/mine.yaml': `${customProfile(1)}${extra}\n` });
      expect(codeOf(() => loadConfig({ configDir, profile: 'mine' }))).toBe('INVALID_CONFIG');
    },
  );

  it('lets the user config choose metered billing', () => {
    const configDir = makeConfigDir({
      'config.yaml': 'providers: { claude: { billingMode: apiKey } }\n',
    });
    expect(loadConfig({ configDir }).config.providers).toEqual({
      claude: { billingMode: 'apiKey' },
      codex: { billingMode: 'subscription' },
    });
  });
});

describe('profiles', () => {
  it('lists built-in and custom ones', () => {
    const configDir = makeConfigDir({ 'profiles/mine.yaml': customProfile(1) });
    expect(listProfiles({ configDir }).map((p) => `${p.origin} ${p.name}`)).toEqual([
      'built-in deep',
      'built-in quick',
      'built-in standard',
      'custom mine',
    ]);
  });

  it('must exist, have a safe name, and not replace a built-in', () => {
    const configDir = makeConfigDir({ 'profiles/quick.yaml': customProfile(1) });
    const load = (profile: string) => codeOf(() => loadConfig({ configDir, profile }));
    expect(load('missing')).toBe('PROFILE_NOT_FOUND');
    expect(load('quick')).toBe('PROFILE_SHADOWED');
    for (const name of ['../config', 'a/b', '', 'Standard', '.', 'a\0']) {
      expect(load(name), name).toBe('INVALID_NAME');
    }
  });
});

describe('files', () => {
  it('rejects a repository ID that is not one', () => {
    expect(
      codeOf(() => loadConfig({ configDir: makeConfigDir(), repositoryId: '../config' })),
    ).toBe('INVALID_NAME');
  });

  it('rejects a directory in place of a file', () => {
    const configDir = makeConfigDir();
    mkdirSync(join(configDir, 'config.yaml'));
    expect(codeOf(() => loadConfig({ configDir }))).toBe('FILE_UNREADABLE');
  });

  it('rejects a large file before parsing it', () => {
    const configDir = makeConfigDir();
    writeFileSync(join(configDir, 'config.yaml'), '#'.repeat(70_000));
    expect(codeOf(() => loadConfig({ configDir }))).toBe('FILE_TOO_LARGE');
  });

  it.skipIf(process.getuid?.() === 0)('reports a file it may not read', () => {
    const configDir = makeConfigDir({ 'config.yaml': '' });
    chmodSync(join(configDir, 'config.yaml'), 0);
    expect(codeOf(() => loadConfig({ configDir }))).toBe('FILE_UNREADABLE');
  });

  it('rejects settings that contradict each other', () => {
    for (const text of [
      'checks: [{ name: a, argv: [x] }, { name: a, argv: [y] }]\n',
      'findings: { sameThreshold: 0.5 }\n',
    ]) {
      const configDir = makeConfigDir({ 'config.yaml': text });
      expect(codeOf(() => loadConfig({ configDir }))).toBe('INVALID_CONFIG');
    }
  });
});

describe('freezeJobConfig', () => {
  const freeze = (text = '', prompts: Record<string, string> = {}) => {
    const configDir = makeConfigDir({ 'config.yaml': text });
    mkdirSync(join(configDir, 'prompts'));
    for (const [name, content] of Object.entries(prompts)) {
      writeFileSync(join(configDir, 'prompts', name), content);
    }
    const resolved = loadConfig({ configDir });
    return {
      ...resolved,
      ...freezeJobConfig(resolved, loadPrompts({ configDir, agents: resolved.config.agents })),
    };
  };
  const hash = (text: string) => freeze(text).hash;

  it('ignores key order and how a value was written', () => {
    const a = hash('limits: { maxChangedFiles: 9, jobActiveTime: 2h }\nriskPaths: [a, b]\n');
    expect(hash('riskPaths: [a, b]\nlimits: { jobActiveTime: 120m, maxChangedFiles: 9 }\n')).toBe(
      a,
    );
    expect(hash('riskPaths: [b, a]\nlimits: { jobActiveTime: 2h, maxChangedFiles: 9 }\n')).not.toBe(
      a,
    );
  });

  it('covers the stored text', () => {
    const frozen = freeze();
    expect(sha256(frozen.json)).toBe(frozen.hash);
    expect(JSON.parse(frozen.json)).toMatchObject({ config: frozen.config });
  });

  it('changes with any prompt', () => {
    const files = Object.values(freeze().config.agents).map((a) => basename(a.prompt));
    expect(files).toHaveLength(5);
    const hashes = files.map((name) => freeze('', { [name]: 'mine' }).hash);
    expect(new Set([hash(''), ...hashes]).size).toBe(6);
  });

  it('sorts nested keys', () => {
    expect(canonicalJson({ b: [{ d: 1, c: null }], a: 'x' })).toBe(
      '{"a":"x","b":[{"c":null,"d":1}]}',
    );
  });
});
