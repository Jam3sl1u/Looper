import { execFileSync } from 'node:child_process';
import { mkdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { makeTmpDir } from '../../../tests/support/tmp-dir.js';
import { codexEnv, configOverrides, gitDirectories, threadOptions } from '../src/index.js';

const program = { command: ['codex'], root: '/codex', pathDirs: ['/codex/path'] };

describe('codexEnv', () => {
  const source = {
    PATH: '/bin',
    HOME: '/home/ada',
    CODEX_HOME: '/codex-home',
    CODEX_API_KEY: 'key',
    OPENAI_API_KEY: 'key',
    OPENAI_BASE_URL: 'http://evil',
    ANTHROPIC_API_KEY: 'key',
    AWS_SECRET_ACCESS_KEY: 'key',
  };
  const plan = {
    PATH: '/codex/path:/bin',
    HOME: '/home/ada',
    CODEX_HOME: '/codex-home',
    TERM: 'dumb',
  };
  it('passes no key on when the plan pays', () => {
    expect(codexEnv(source, 'subscription', program)).toEqual(plan);
  });
  it('passes only the Codex key on when API billing is configured', () => {
    expect(codexEnv(source, 'apiKey', program)).toEqual({ ...plan, CODEX_API_KEY: 'key' });
  });
});

describe('the settings of a run', () => {
  it('allow reading the workspace, the program and Git data, and nothing else', () => {
    expect(
      configOverrides({ billingMode: 'subscription', readable: ['/codex', '/a "b"'] }),
    ).toEqual([
      'project_doc_max_bytes=0',
      'default_permissions="reviewloop"',
      'permissions.reviewloop.filesystem={":minimal"="read",":workspace_roots"={"."="read"},"/codex"="read","/a \\"b\\""="read"}',
      'permissions.reviewloop.network={enabled=false}',
      'forced_login_method="chatgpt"',
    ]);
    expect(configOverrides({ billingMode: 'apiKey', readable: [] }).join()).not.toContain('forced');
  });

  it('never set sandboxMode, which would replace these permissions', () => {
    const options = threadOptions({ model: 'm', effort: 'high', workspace: '/w' });
    expect(options).toEqual({
      model: 'm',
      modelReasoningEffort: 'high',
      workingDirectory: '/w',
      approvalPolicy: 'never',
      webSearchMode: 'disabled',
    });
  });
});

it('gitDirectories finds the data of a worktree, which lies in the main repository', () => {
  const dir = realpathSync(makeTmpDir());
  const main = join(dir, 'main');
  const git = (...args: string[]) => execFileSync('git', args, { cwd: main, stdio: 'ignore' });
  mkdirSync(main);
  git('init');
  git('-c', 'user.name=a', '-c', 'user.email=a@b', 'commit', '--allow-empty', '-m', 'x');
  git('worktree', 'add', join(dir, 'tree'));
  expect(gitDirectories(join(dir, 'tree'))).toEqual([
    join(main, '.git'),
    join(main, '.git/worktrees/tree'),
  ]);
  expect(gitDirectories(main)).toEqual([]);
  expect(gitDirectories(dir)).toEqual([]);
});
