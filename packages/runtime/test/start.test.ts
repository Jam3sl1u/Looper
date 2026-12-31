import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { makeTmpDir } from '../../../tests/support/tmp-dir.js';
import { makeTmpRepo } from '../../../tests/support/tmp-repo.js';
import type { Notice, StartJobRequest } from '@reviewloop/contracts';
import { openRuntime, StartError } from '../src/index.js';

const CHECK = 'checks: [{ name: test, argv: [test] }]\n';

function setup(config = CHECK, files: { base?: string; feature?: string } = {}) {
  const repo = makeTmpRepo();
  repo.commit('base', { a: '1', ...(files.base && { '.reviewloop.yaml': files.base }) });
  repo.git('switch', '--quiet', '--create', 'feature');
  repo.commit('feature', { a: '2', ...(files.feature && { '.reviewloop.yaml': files.feature }) });
  const home = makeTmpDir();
  const configDir = join(home, '.config/reviewloop');
  const configure = (name: string, text: string): void => {
    mkdirSync(dirname(join(configDir, name)), { recursive: true });
    writeFileSync(join(configDir, name), `version: 1\n${text}`);
  };
  configure('config.yaml', config);
  const open = () => {
    const runtime = openRuntime({
      env: { PATH: process.env['PATH'], HOME: home, REVIEWLOOP_NO_PROVIDERS: '1' },
      home,
      providers: {},
    });
    onTestFinished(() => runtime.close().catch(() => undefined));
    return runtime;
  };
  const runtime = open();
  const asked: Notice['kind'][] = [];
  /** Decides whatever is asked, as a client does. */
  const start = async (
    change: Partial<StartJobRequest> = {},
    decide: (notice: Notice) => boolean = () => true,
  ) => {
    const accept: string[] = [];
    const decline: string[] = [];
    for (;;) {
      try {
        return await runtime.start({ repoPath: repo.path, accept, decline, ...change });
      } catch (error) {
        const notice = error instanceof StartError ? error.notice : null;
        if (!notice) throw error;
        asked.push(notice.kind);
        (decide(notice) ? accept : decline).push(notice.key);
      }
    }
  };
  return { repo, home, configure, runtime, open, start, asked };
}

describe('a job starts', () => {
  it('after the data notice, which is shown once for each repository', async () => {
    const { runtime, start, asked, repo } = setup();
    const refused = start({}, () => false);
    await expect(refused).rejects.toThrow('was not accepted');
    const job = await start();
    await start({ repoPath: repo.path });
    expect(asked).toEqual(['DATA', 'DATA']);
    expect(runtime.details(job.jobId)).toMatchObject({
      state: 'QUEUED',
      repositoryPath: repo.path,
      sourceRef: 'refs/heads/feature',
      baseRef: 'refs/heads/main',
      profile: 'standard',
      maxIterations: 5,
    });
  });

  it('without checks only when the user accepts that, and says where to add them', async () => {
    const base = 'version: 1\nchecks: [{ name: test, argv: [make, test] }]\n';
    const { start, asked } = setup('', { base });
    const refused = start({}, ({ kind }) => kind === 'DATA');
    await expect(refused).rejects.toThrow(
      /repos\/repo_\w{26}\.yaml\n {2}proposed by the repository: test: \["make","test"\]/,
    );
    const decide = ({ kind }: Notice) => kind !== 'COMMAND';
    asked.length = 0;
    const { proposals } = await start({}, decide);
    expect(asked).toEqual(['COMMAND', 'NO_CHECKS']);
    expect(proposals).toMatchObject([{ kind: 'check', name: 'test', argv: ['make', 'test'] }]);
    await start({}, decide);
    expect(asked).toEqual(['COMMAND', 'NO_CHECKS', 'COMMAND']);
  });

  it('with a command of the repository once the user approved exactly that', async () => {
    const proposing = (argv: string) => `version: 1\nchecks: [{ name: test, argv: ${argv} }]\n`;
    const { repo, start, asked } = setup('', { base: proposing('[make, test]') });
    expect((await start()).proposals).toEqual([]);
    await start();
    expect(asked).toEqual(['DATA', 'COMMAND']);
    repo.git('switch', '--quiet', 'main');
    repo.commit('other', { '.reviewloop.yaml': proposing('[make, deploy]') });
    repo.git('switch', '--quiet', 'feature');
    await start();
    expect(asked).toEqual(['DATA', 'COMMAND', 'COMMAND']);
  });

  it('with the settings of the base, not those of the branch under review', async () => {
    const limit = (n: number) => `version: 1\nworkflow: { maxIterations: ${n} }\n`;
    const { runtime, start } = setup(CHECK, { base: limit(3), feature: limit(1) });
    expect(runtime.details((await start()).jobId).maxIterations).toBe(3);
  });

  it('with the settings of the user for this repository, and flags above all', async () => {
    const { runtime, start, configure } = setup('');
    const { repositoryConfigPath } = await start();
    const name = repositoryConfigPath.slice(repositoryConfigPath.indexOf('repos/'));
    configure(name, `${CHECK}workflow: { maxIterations: 4 }\n`);
    expect(runtime.details((await start()).jobId).maxIterations).toBe(4);
    const quick = await start({ profile: 'quick', maxIterations: 7 });
    expect(runtime.details(quick.jobId)).toMatchObject({ profile: 'quick', maxIterations: 7 });
  });

  it('in place of another one', async () => {
    const { runtime, start } = setup();
    const { jobId } = await start();
    const next = await start({ supersedes: jobId });
    expect(runtime.details(jobId).state).toBe('CANCELLED');
    expect(runtime.details(next.jobId).supersedesJobId).toBe(jobId);
    await expect(start({ supersedes: 'x' })).rejects.toThrow('not a job ID');
  });

  it('with a word about what is not reviewed, or should not be there', async () => {
    const { repo, start } = setup();
    repo.commit('oops', { '.env': 'A=1' });
    repo.write({ a: 'changed', b: 'new' });
    expect(await start()).toMatchObject({ uncommittedFiles: 2, secretFiles: ['.env'] });
  });
});

describe('one user', () => {
  it('has one engine at a time, and keeps the jobs', async () => {
    const { runtime, start, open, home } = setup();
    const { jobId } = await start();
    expect(() => open()).toThrow('already running');
    await runtime.close();
    const next = open();
    expect(next.details(jobId).state).toBe('QUEUED');
    expect(() => next.details('job_x')).toThrow('there is no job');
    const dir = process.platform === 'darwin' ? 'Library/Application Support/ReviewLoop' : '';
    const dataDir = join(home, dir || '.local/share/reviewloop');
    expect(statSync(dataDir).mode & 0o777).toBe(0o700);
  });
});
