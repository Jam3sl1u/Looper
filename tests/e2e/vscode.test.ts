import { answer } from '@reviewloop/provider-fake';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { ExtensionContext, TextDocumentContentProvider, TreeDataProvider, Uri } from 'vscode';
import { activate } from '../../apps/vscode-extension/src/extension.js';
import type { Entry } from '../../apps/vscode-extension/src/view.js';
import { question, reviewOf } from '../support/engine/agents.js';
import { canRunChecks, makeSlice } from '../support/slice.js';
import { commands, shown, workspace } from '../support/vscode.js';

type Slice = ReturnType<typeof makeSlice>;
const files = { 'src/app.ts': 'one\nBUG leak\n' };

beforeEach(() => {
  Object.assign(shown, { asked: [], answers: [], documents: [], diffs: [], settings: {} });
});

/** The extension with the home directory and the repository of a slice. */
async function open(slice: Slice) {
  vi.stubEnv('HOME', slice.home);
  vi.stubEnv('XDG_DATA_HOME', undefined);
  workspace.workspaceFolders = [{ uri: { fsPath: slice.repo.path } }];
  await slice.launch();
  // Runs, so there is nothing to start.
  shown.settings['command'] = [process.execPath, '-e', ''];
  const context = { subscriptions: [] as { dispose?: () => void }[] };
  activate(context as unknown as ExtensionContext);
  onTestFinished(() => {
    for (const { dispose } of context.subscriptions) dispose?.();
    vi.unstubAllEnvs();
  });
  const tree = shown.tree as TreeDataProvider<Entry>;
  const provider = shown.provider as TextDocumentContentProvider;
  const children = async (entry?: Entry) => (await tree.getChildren(entry)) ?? [];
  const job = async (): Promise<Entry> => (await children())[0] ?? expect.fail('no job');
  return {
    run: (name: string, entry?: Entry) => commands.executeCommand(`reviewloop.${name}`, entry),
    text: async (uri: Uri) =>
      provider.provideTextDocumentContent(uri, undefined as never) as Promise<string>,
    job,
    /** An entry inside of the job, at any depth. */
    async find(label: string): Promise<Entry> {
      const parts = await children(await job());
      const all = parts.flatMap((part) => [part, ...(part.children ?? [])]);
      return all.find((entry) => entry.label.includes(label)) ?? expect.fail(`no ${label}`);
    },
    until: (description: string) =>
      vi.waitFor(async () => {
        expect((await job()).description).toBe(description);
      }, 10_000),
    item: (entry: Entry) => tree.getTreeItem(entry),
  };
}

describe.skipIf(!canRunChecks)('the VS Code extension', () => {
  it('starts a review, shows what it found and changed, and applies it', async () => {
    const slice = makeSlice({ files });
    const editor = await open(slice);
    shown.answers = ['main', 'Send Code'];
    await editor.run('start');
    await editor.until('ready');
    expect(shown.asked[1]).toContain('to OpenAI and Anthropic?');
    expect(shown.asked.at(-1)).toMatch(/^The review of feature \(.*\) is ready\.$/);
    expect(shown.status.text).toBe('ReviewLoop $(bell-dot) 1');

    const finding = await editor.find('leak');
    await editor.run('open', finding);
    const [text] = shown.documents;
    expect(await editor.text(text?.uri as Uri)).toContain('F1  leak\n');
    await editor.run('code', finding);
    const code = shown.documents[1];
    expect(code?.uri.path).toBe('/src/app.ts');
    expect(await editor.text(code?.uri as Uri)).toBe('one\nok\n');

    await editor.run('open', await editor.find('src/app.ts'));
    const [left, right] = shown.diffs[0] as Uri[];
    expect(await editor.text(left as Uri)).toBe('one\nBUG leak\n');
    expect(await editor.text(right as Uri)).toBe('one\nok\n');

    shown.answers = ['Move feature to the reviewed result', undefined];
    await editor.run('apply', await editor.job());
    expect(slice.repo.git('show', 'feature:src/app.ts')).toContain('BUG');
    shown.answers = ['Move feature to the reviewed result', 'Apply'];
    await editor.run('apply', await editor.job());
    expect(slice.repo.git('show', 'feature:src/app.ts')).toBe('one\nok');
    await editor.until('completed');
  });

  it('asks the question of a model, and goes on with the answer', async () => {
    const slice = makeSlice({
      files,
      agents: {
        initialReview: (call) =>
          call.nth === 1
            ? answer(reviewOf(call, { verdict: 'NEEDS_INPUT', questions: [question()] }))
            : undefined,
      },
    });
    const editor = await open(slice);
    shown.answers = ['', 'Send Code'];
    await editor.run('start');
    await editor.until('has a question for you');
    shown.answers = ['An hour'];
    await editor.run('open', await editor.find('How long may a token live?'));
    await editor.until('ready');
    expect((await slice.client.get((await editor.job()).jobId)).questions).toMatchObject([
      { status: 'ANSWERED', answer: { choiceId: 'short' } },
    ]);
  });

  it('starts nothing when the user does not agree', async () => {
    const slice = makeSlice({ files });
    const editor = await open(slice);
    shown.answers = ['', undefined];
    await editor.run('start');
    expect((await slice.client.list()).items).toEqual([]);
  });

  it('shows text of others as text', async () => {
    const title = '[click](command:evil)<img/src=x/onerror=alert(1)>$(trash)';
    const slice = makeSlice({ files: { 'src/app.ts': `BUG ${title}\n` } });
    const editor = await open(slice);
    shown.answers = ['', 'Send Code'];
    await editor.run('start');
    const finding = await vi.waitFor(() => editor.find('[click]'), 10_000);
    const item = await editor.item(finding);
    expect(item.label).toContain(title);
    // Markdown would be an object. In a string, links and commands do nothing.
    expect(typeof item.tooltip).toBe('string');
  });

  it('says when the daemon is gone, and comes back with it', async () => {
    const slice = makeSlice({ files });
    await open(slice);
    await vi.waitFor(() => {
      expect(shown.status.tooltip).toContain('0 review(s) running');
    });
    await slice.stop();
    await vi.waitFor(() => {
      expect(shown.status.tooltip).toBe('ReviewLoop is not running');
    }, 5000);
    await slice.launch();
    await vi.waitFor(() => {
      expect(shown.status.tooltip).toContain('0 review(s) running');
    }, 10_000);
  });
});
