import {
  type ChangedFile,
  type Place,
  type Snapshot,
  type Workspace,
  WorkspaceError,
} from '@reviewloop/core/ports';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';

type Files = Readonly<Record<string, string>>;
interface Commit {
  readonly tree: string;
  readonly parent: string | null;
  readonly attemptId: string | null;
}
const sha1 = (value: unknown): string =>
  createHash('sha1').update(JSON.stringify(value)).digest('hex');
const linesOf = (text: string | undefined): string[] => (text ? text.split('\n') : []);

/** Not part of the content, as if `.gitignore` named it. */
const IGNORED = 'node_modules';

function readTree(dir: string, prefix = ''): Record<string, string> {
  const files: Record<string, string> = {};
  for (const name of readdirSync(join(dir, prefix)).sort()) {
    const path = prefix === '' ? name : `${prefix}/${name}`;
    if (name === IGNORED) continue;
    if (statSync(join(dir, path)).isDirectory()) Object.assign(files, readTree(dir, path));
    else files[path] = readFileSync(join(dir, path), 'utf8');
  }
  return files;
}

/**
 * Commits and refs in memory, worktrees as real directories, so that a scripted agent changes real
 * files. The object plays the disk: it survives a crash of the engine.
 */
export class FakeWorkspace implements Workspace {
  readonly #trees = new Map<string, Files>();
  readonly #commits = new Map<string, Commit>();
  readonly #refs = new Map<string, string>();
  readonly #heads = new Map<string, string>();

  constructor(private readonly root: string) {}

  /** Sets a ref to a new commit with exactly these files. */
  commitRef(ref: string, files: Files, parentRef?: string): string {
    const parent = parentRef === undefined ? null : (this.#refs.get(parentRef) ?? null);
    const commit = this.#addCommit({ tree: this.#addTree(files), parent, attemptId: null });
    this.#refs.set(ref, commit);
    return commit;
  }
  moveRef(ref: string, commit: string): void {
    this.#refs.set(ref, commit);
  }
  deleteRef(ref: string): void {
    this.#refs.delete(ref);
  }
  /** Moves the HEAD of a worktree, as someone else might. */
  commitIn(path: string): void {
    const parent = this.#head(path);
    const tree = this.#addTree(readTree(path));
    this.#heads.set(path, this.#addCommit({ tree, parent, attemptId: null }));
  }
  filesIn(path: string): Files {
    return readTree(path);
  }
  /** Commits of a worktree that belong to an attempt, newest first. */
  checkpointsOf(path: string): string[] {
    const found: string[] = [];
    for (let at: string | null = this.#head(path); at !== null; at = this.#commit(at).parent) {
      if (this.#commit(at).attemptId !== null) found.push(at);
    }
    return found;
  }

  #addTree(files: Files): string {
    const sorted = Object.fromEntries(Object.entries(files).sort(([a], [b]) => (a < b ? -1 : 1)));
    const tree = sha1(['tree', sorted]);
    this.#trees.set(tree, sorted);
    return tree;
  }
  #addCommit(commit: Commit): string {
    const id = sha1(['commit', commit]);
    this.#commits.set(id, commit);
    return id;
  }
  #commit(id: string): Commit {
    const commit = this.#commits.get(id);
    if (!commit) throw new Error(`no commit ${id}`);
    return commit;
  }
  #head(path: string): string {
    const head = this.#heads.get(path);
    if (head === undefined) throw new Error(`no worktree at ${path}`);
    return head;
  }
  /** Files of a commit or tree. */
  #filesOf(id: string): Files {
    const files = this.#trees.get(this.#commits.get(id)?.tree ?? id);
    if (!files) throw new Error(`no commit or tree ${id}`);
    return files;
  }
  #ref(name: string): string {
    const commit = this.#refs.get(name);
    if (commit === undefined) throw new WorkspaceError('INVALID_REF', `there is no ref ${name}`);
    return commit;
  }

  resolvePins: Workspace['resolvePins'] = ({ sourceRef, baseRef }) =>
    Promise.resolve().then(() => {
      const [source, base] = [this.#ref(sourceRef), this.#ref(baseRef)];
      const ancestors = new Set<string>();
      for (let at: string | null = base; at !== null; at = this.#commit(at).parent) {
        ancestors.add(at);
      }
      let at: string | null = source;
      while (at !== null && !ancestors.has(at)) at = this.#commit(at).parent;
      if (at === null) throw new WorkspaceError('INVALID_REPOSITORY', 'no common history');
      return { sourceCommit: source, baseCommit: base, mergeBase: at };
    });

  currentRefs: Workspace['currentRefs'] = ({ sourceRef, baseRef }) =>
    Promise.resolve({
      source: this.#refs.get(sourceRef) ?? null,
      base: this.#refs.get(baseRef) ?? null,
    });

  prepare: Workspace['prepare'] = ({ jobId, sourceCommit }) =>
    Promise.resolve().then(() => {
      const path = join(this.root, jobId);
      if (!this.#heads.has(path)) {
        if (existsSync(path)) {
          throw new WorkspaceError('AMBIGUOUS_STATE', 'a directory is in the way');
        }
        mkdirSync(path, { recursive: true });
        this.#heads.set(path, sourceCommit);
        this.#write(path, this.#filesOf(sourceCommit));
      }
      return { path, branch: `reviewloop/${jobId}` };
    });

  #write(path: string, files: Files): void {
    for (const [name, content] of Object.entries(files)) {
      mkdirSync(dirname(join(path, name)), { recursive: true });
      writeFileSync(join(path, name), content);
    }
  }

  snapshot: Workspace['snapshot'] = (path) =>
    Promise.resolve().then((): Snapshot => {
      const head = this.#head(path);
      const { tree, parent, attemptId } = this.#commit(head);
      return { head, headTree: tree, tree: this.#addTree(readTree(path)), parent, attemptId };
    });

  #changes(before: Files, after: Files): ChangedFile[] {
    const paths = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
    return paths
      .filter((path) => before[path] !== after[path])
      .map((path) => {
        const [a, b] = [linesOf(before[path]), linesOf(after[path])];
        const lines =
          a.filter((line) => !b.includes(line)).length +
          b.filter((line) => !a.includes(line)).length;
        const kind =
          before[path] === undefined ? 'added' : after[path] === undefined ? 'deleted' : 'modified';
        return { path, kind, lines };
      });
  }

  changes: Workspace['changes'] = (path, from, to) =>
    Promise.resolve().then(() =>
      this.#changes(this.#filesOf(from), to === null ? readTree(path) : this.#filesOf(to)),
    );

  diff: Workspace['diff'] = (path, from, to) =>
    Promise.resolve().then(() => {
      const [before, after] = [
        this.#filesOf(from),
        to === null ? readTree(path) : this.#filesOf(to),
      ];
      return this.#changes(before, after)
        .map(({ path: file }) =>
          [
            `--- ${file}`,
            ...linesOf(before[file]).map((line) => `-${line}`),
            ...linesOf(after[file]).map((line) => `+${line}`),
          ].join('\n'),
        )
        .join('\n');
    });

  readFiles: Workspace['readFiles'] = (_path, commit, names) =>
    Promise.resolve().then(() => {
      const files = this.#filesOf(commit);
      return new Map(names.map((name) => [name, files[name] ?? null]));
    });

  checkpoint: Workspace['checkpoint'] = (path, { attemptId }) =>
    Promise.resolve().then(() => {
      const parent = this.#head(path);
      const tree = this.#addTree(readTree(path));
      const commit = this.#addCommit({ tree, parent, attemptId });
      this.#heads.set(path, commit);
      return { commit, parent, tree };
    });

  discardChanges: Workspace['discardChanges'] = (path) =>
    Promise.resolve().then(() => {
      for (const name of Object.keys(readTree(path))) rmSync(join(path, name));
      this.#write(path, this.#filesOf(this.#head(path)));
    });

  reset: Workspace['reset'] = (path, commit) => {
    this.#heads.set(path, commit);
    return this.discardChanges(path);
  };

  // Applying needs real Git: see tests/e2e/s16-apply.test.ts.
  remove: Workspace['remove'] = () => Promise.reject(new Error('not simulated'));
  isKeptElsewhere: Workspace['isKeptElsewhere'] = () => Promise.reject(new Error('not simulated'));
  prepareApply: Workspace['prepareApply'] = () => Promise.reject(new Error('not simulated'));
  moveBranch: Workspace['moveBranch'] = () => Promise.reject(new Error('not simulated'));

  /** Follows a line by its text, which is enough for the small files of the tests. */
  locationMap: Workspace['locationMap'] = (_path, from, to) =>
    Promise.resolve().then(() => {
      const [before, after] = [this.#filesOf(from), this.#filesOf(to)];
      return ({ file, startLine, endLine }: Place) => {
        const text = after[file];
        if (text === undefined) return null;
        if (startLine === null) return { file, startLine, endLine };
        const line = linesOf(before[file])[startLine - 1];
        const index = line === undefined ? -1 : linesOf(text).indexOf(line);
        if (index < 0) return null;
        const length = (endLine ?? startLine) - startLine;
        return {
          file,
          startLine: index + 1,
          endLine: endLine === null ? null : index + 1 + length,
        };
      };
    });
}
