import { describe, expect, it } from 'vitest';
import { ConfigError } from '../src/error.js';
import { parseFile } from '../src/parse.js';
import { UserFile } from '../src/schema.js';

const parse = (text: string) => parseFile(UserFile, text, 'config.yaml');

function failure(text: string): ConfigError {
  try {
    parse(text);
  } catch (error) {
    if (error instanceof ConfigError) return error;
    throw error;
  }
  throw new Error('expected a ConfigError');
}

describe('YAML', () => {
  it.each([
    ['a duplicate key', 'version: 1\nprofile: a\nprofile: b\n', 'INVALID_YAML'],
    ['an alias', 'version: 1\nriskPaths: &x [a]\ntestGlobs: *x\n', 'INVALID_YAML'],
    ['two documents', 'version: 1\n---\nversion: 1\n', 'INVALID_YAML'],
    ['a custom tag', 'version: !run 1\n', 'INVALID_YAML'],
    ['broken syntax', 'version: [1\n', 'INVALID_YAML'],
    ['a large file', `version: 1\n#${'x'.repeat(65 * 1024)}`, 'FILE_TOO_LARGE'],
    ['an empty file', '', 'INVALID_CONFIG'],
    ['a list', '- 1\n', 'INVALID_CONFIG'],
    ['an empty section', 'version: 1\nworkflow:\n', 'INVALID_CONFIG'],
    ['a __proto__ key', 'version: 1\n__proto__: { profile: x }\n', 'INVALID_CONFIG'],
  ])('rejects %s', (_name, text, code) => {
    expect(failure(text).code).toBe(code);
  });
});

describe('issues', () => {
  it('give the file, line and path of every problem', () => {
    const { issues } = failure(
      'version: 1\nworkflow:\n  maxIterations: 0\n  maxItertions: 3\nlimits:\n  jobActiveTime: 4\n',
    );
    expect(issues.map(({ source, line, path }) => [source, line, path])).toEqual([
      ['config.yaml', 3, 'workflow.maxIterations'],
      ['config.yaml', 4, 'workflow.maxItertions'],
      ['config.yaml', 6, 'limits.jobActiveTime'],
    ]);
  });

  it('never repeat a configured value', () => {
    const secret = 'sk-ant-secret-value';
    for (const text of [
      `version: ${secret}\n`,
      `version: 1\nprofile: "${secret} "\n`,
      `version: 1\nproviders: { claude: { billingMode: ${secret} } }\n`,
      `version: 1\nproviders: { claude: { apiKey: ${secret} } }\n`,
      `version: 1\nchecks: [{ name: a, argv: [b], env: ["KEY=${secret}"] }]\n`,
      `version: 1\nprofile: "${secret}\n`,
      `version: 1\nprofile: *${secret}\n`,
      secret,
    ]) {
      const error = failure(text);
      expect(error.message + JSON.stringify(error.issues), text).not.toContain(secret);
    }
  });

  it('escape control characters in an unknown key', () => {
    expect(failure('version: 1\n"\\e[31mred": 1\n').message).not.toContain('\u001b');
  });
});

describe('settings', () => {
  it('converts durations and severities', () => {
    expect(
      parse(
        'version: 1\ntimeouts: { healthProbe: 20s, check: 15m }\nlimits: { jobActiveTime: 4h }\nworkflow: { minimumActionableSeverity: low }\n',
      ),
    ).toMatchObject({
      timeouts: { healthProbe: 20_000, check: 900_000 },
      limits: { jobActiveTime: 14_400_000 },
      workflow: { minimumActionableSeverity: 'LOW' },
    });
  });

  it.each(['15', '0m', '-5m', '1.5h', '5d', '15 m', '999999h'])('rejects duration %j', (value) => {
    expect(failure(`version: 1\ntimeouts: { check: "${value}" }\n`).code).toBe('INVALID_CONFIG');
  });

  it('adds nothing that the file does not say', () => {
    expect(parse('version: 1\nworkflow: {}\n')).toEqual({ version: 1, workflow: {} });
  });

  it('shows the shell in a shell command, and requires a check by default', () => {
    expect(
      parse(
        'version: 1\nchecks:\n  - { name: a, argv: [pnpm, test] }\n  - { name: b, shell: true, command: "x | y", required: false }\n',
      ).checks,
    ).toMatchObject([
      { argv: ['pnpm', 'test'], shell: false, network: false, env: [], required: true },
      { argv: ['/bin/sh', '-c', 'x | y'], shell: true, required: false },
    ]);
  });

  it('takes hosts instead of a yes for the network', () => {
    const hosts = ['localhost', '*.example.com', 'npm.example.com:8443'];
    const text = `version: 1\nchecks: [{ name: a, argv: [b], network: ${JSON.stringify(hosts)} }]\n`;
    expect(parse(text).checks?.[0]?.network).toEqual(hosts);
  });

  it.each([
    ['no command', '{ name: a }'],
    ['a string as argv', '{ name: a, argv: "pnpm test" }'],
    ['a command without shell', '{ name: a, command: "pnpm test" }'],
    ['both forms', '{ name: a, argv: [b], shell: true, command: c }'],
    ['an empty program', '{ name: a, argv: [""] }'],
    ['an option-like name', '{ name: "--a", argv: [b] }'],
    ['no host in its list', '{ name: a, argv: [b], network: [] }'],
    ['an address as a host', '{ name: a, argv: [b], network: ["https://example.com/x"] }'],
    ['every host', '{ name: a, argv: [b], network: ["*"] }'],
    ['a whole top-level domain', '{ name: a, argv: [b], network: ["*.com"] }'],
  ])('rejects a check with %s', (_name, check) => {
    expect(failure(`version: 1\nchecks: [${check}]\n`).code).toBe('INVALID_CONFIG');
  });

  it.each([
    'git: { autoPush: true }',
    'git: { autoMerge: true }',
    'git: { autoApply: true }',
    'git: { useWorktrees: false }',
    'git: { checkpointCommits: false }',
    'sandbox: { mode: disabled }',
    'agents: { planning: { model: "--dangerous" } }',
    'agents: { planning: { provider: codex } }',
    'agents: { planning: { prompt: ../../secret } }',
    'agents: { planning: { prompt: /etc/passwd } }',
    'agents: { planning: { policy: always } }',
  ])('rejects %s', (text) => {
    expect(failure(`version: 1\n${text}\n`).code).toBe('INVALID_CONFIG');
  });
});
