import * as fc from 'fast-check';
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { makeTmpDir } from '../../../tests/support/tmp-dir.js';
import { globProblem, isInside, resolveInside } from '../src/index.js';

let root = '';
let outside = '';
beforeEach(() => {
  const dir = makeTmpDir();
  root = join(dir, 'repo');
  outside = join(dir, 'repo-other');
  mkdirSync(join(root, 'src'), { recursive: true });
  mkdirSync(join(root, '.git'));
  mkdirSync(outside);
  writeFileSync(join(root, 'src/a.ts'), '');
  writeFileSync(join(outside, 'secret'), '');
  symlinkSync(outside, join(root, 'way-out'));
  symlinkSync(join(outside, 'secret'), join(root, 'secret'));
  symlinkSync(join(outside, 'not-yet'), join(root, 'dangling'));
  symlinkSync('loop', join(root, 'loop'));
  symlinkSync('src', join(root, 'inner'));
  symlinkSync('.git', join(root, 'innocent'));
});
const reasonOf = (path: string): string => {
  const result = resolveInside(root, path);
  return result.ok ? `allowed: ${result.path.slice(root.length)}` : result.reason;
};

describe('resolveInside', () => {
  it('allows files in the repository, existing or new', () => {
    expect(reasonOf('src/a.ts')).toBe('allowed: /src/a.ts');
    expect(reasonOf(join(root, 'src/a.ts'))).toBe('allowed: /src/a.ts');
    expect(reasonOf('src/new/deep.ts')).toBe('allowed: /src/new/deep.ts');
    expect(reasonOf('src/../src/a.ts')).toBe('allowed: /src/a.ts');
    expect(reasonOf('inner/a.ts')).toBe('allowed: /src/a.ts');
    expect(reasonOf('.')).toBe('allowed: ');
    expect(reasonOf('..hidden')).toBe('allowed: /..hidden');
  });

  it.each([
    '..',
    '../repo-other/secret',
    '/etc/passwd',
    'secret',
    'way-out/secret',
    'way-out/new-file',
    'src/../../repo-other',
  ])('refuses %s, which is outside', (path) => {
    expect(reasonOf(path)).toBe('the path is outside the repository');
  });

  it.each(['.git', '.git/config', '.GIT/hooks/x', 'sub/.Git/x', 'innocent/config', '.g\u200cit/x'])(
    "refuses %s, which is Git's",
    (path) => {
      expect(reasonOf(path)).toBe("the path belongs to Git's data");
    },
  );

  it.each(['dangling', 'dangling/x', 'loop', '', 'a\0b'])('refuses %j', (path) => {
    expect(resolveInside(root, path).ok).toBe(false);
  });

  it('never allows a path that is really somewhere else', () => {
    const part = fc.constantFrom(
      '..',
      '.',
      'src',
      'inner',
      'way-out',
      'secret',
      '/',
      'new',
      '.git',
    );
    void fc.assert(
      fc.property(fc.array(part, { maxLength: 8 }), (parts) => {
        const result = resolveInside(root, parts.join('/'));
        if (!result.ok) return;
        expect(isInside(realpathSync(root), result.path)).toBe(true);
        expect(result.path).not.toContain('.git');
      }),
    );
  });
});

describe('globProblem', () => {
  it.each(['**/*.ts', 'src/**', '*.{ts,tsx}', '**/.*', 'a..b/*', '[a-z]*.ts', '!(x)'])(
    'allows %s',
    (pattern) => {
      expect(globProblem(pattern)).toBeNull();
    },
  );
  it.each([
    '/etc/*',
    '~/.ssh/*',
    '../*',
    'src/../../*',
    '{src,/etc}/*',
    '{src,..}/*',
    '{.,}./*',
    '[.]./x',
    '\\.\\./x',
    'C:/x',
  ])('refuses %s', (pattern) => {
    expect(globProblem(pattern)).not.toBeNull();
  });
});
