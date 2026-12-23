import { existsSync, realpathSync } from 'node:fs';
import { idSchema } from '@reviewloop/contracts';
import { describe, expect, it } from 'vitest';
import { ManualClock } from './clock.js';
import { SequentialIds } from './ids.js';
import { makeTmpDir } from './tmp-dir.js';
import { makeTmpRepo } from './tmp-repo.js';

describe('makeTmpDir', () => {
  let previous = '';
  it('returns a canonical path', () => {
    previous = makeTmpDir();
    expect(realpathSync(previous)).toBe(previous);
  });
  it('has removed the directory of the previous test', () => {
    expect(previous).not.toBe('');
    expect(existsSync(previous)).toBe(false);
  });
});

describe('ManualClock', () => {
  it('moves only when told to', () => {
    const clock = new ManualClock(1000);
    expect([clock.now(), clock.now()]).toEqual([1000, 1000]);
    clock.advance(5);
    expect(clock.now()).toBe(1005);
    expect(() => {
      clock.advance(-1);
    }).toThrow();
  });
});

describe('SequentialIds', () => {
  it('gives valid, increasing, repeatable IDs', () => {
    const { next } = new SequentialIds();
    const ids = Array.from({ length: 100 }, () => next('job'));
    for (const id of ids) expect(idSchema('job').safeParse(id).success).toBe(true);
    expect(new Set(ids).size).toBe(100);
    expect([...ids].sort()).toEqual(ids);
    expect(new SequentialIds().next('job')).toBe(ids[0]);
  });
});

describe('makeTmpRepo', () => {
  const build = () => {
    const repo = makeTmpRepo();
    repo.commit('first', { 'src/a.ts': 'export const a = 1;\n' });
    repo.git('switch', '--quiet', '--create', 'feature');
    return { repo, head: repo.commit('second', { 'src/ü b.ts': 'export {};\n' }) };
  };

  it('gives the same hash for the same steps on every machine', () => {
    const { repo, head } = build();
    expect(build().head).toBe(head);
    expect(head).toMatchInlineSnapshot(`"8e1ba839ded30880d6816016cdf57b86941b68bf"`);
    expect(repo.git('status', '--porcelain')).toBe('');
    expect(repo.git('branch', '--show-current')).toBe('feature');
  });

  it('leaves written files uncommitted', () => {
    const { repo } = build();
    repo.write({ 'notes.txt': 'draft' });
    expect(repo.git('status', '--porcelain')).toBe('?? notes.txt');
  });

  it('fails loudly when Git fails', () => {
    expect(() => makeTmpRepo().git('rev-parse', 'HEAD')).toThrow();
  });
});
