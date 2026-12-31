// A stand-in for the parts of the VS Code API that the extension uses. It remembers what was shown
// and gives the answers that a test prepared.
import type { Uri as RealUri } from 'vscode';

type Handler = (...args: unknown[]) => unknown;

export const shown = {
  /** Every message, picker and box, by its text. */
  asked: [] as string[],
  /** Answers for the next of them. */
  answers: [] as unknown[],
  documents: [] as { uri: RealUri; line: number | null }[],
  diffs: [] as unknown[][],
  tree: undefined as unknown,
  provider: undefined as unknown,
  status: { text: '', tooltip: '' },
  settings: {} as Record<string, unknown>,
};
const handlers = new Map<string, Handler>();

const ask = (text: string): Promise<unknown> => {
  shown.asked.push(text);
  return Promise.resolve(shown.answers.shift());
};

export class EventEmitter<T> {
  readonly #listeners: ((value: T) => void)[] = [];
  event = (listener: (value: T) => void): void => {
    this.#listeners.push(listener);
  };
  fire(value: T): void {
    for (const listener of this.#listeners) listener(value);
  }
}
export class TreeItem {
  constructor(
    readonly label: string,
    readonly collapsibleState: number,
  ) {}
}
export class ThemeIcon {
  constructor(readonly id: string) {}
}
export class Position {
  constructor(
    readonly line: number,
    readonly character: number,
  ) {}
}
export class Range {
  constructor(
    readonly start: Position,
    readonly end: Position,
  ) {}
}
export const TreeItemCollapsibleState = { None: 0, Collapsed: 1, Expanded: 2 };
export const StatusBarAlignment = { Left: 1, Right: 2 };
export const Uri = { from: (parts: object) => parts };

const message = (text: string, options?: { detail?: string }) =>
  ask(typeof options === 'object' ? `${text}\n${options.detail ?? ''}` : text);

export const window = {
  createStatusBarItem: () => Object.assign(shown.status, { show: () => undefined }),
  registerTreeDataProvider: (_: string, tree: unknown) => (shown.tree = tree),
  showInformationMessage: message,
  showWarningMessage: message,
  showErrorMessage: message,
  showInputBox: ({ title }: { title: string }) => ask(title),
  async showQuickPick(items: (string | { label: string })[], { title }: { title: string }) {
    const wanted = await ask(title);
    return items.find((item) => (typeof item === 'string' ? item : item.label) === wanted);
  },
  showTextDocument(uri: RealUri, { selection }: { selection?: Range }) {
    shown.documents.push({ uri, line: selection ? selection.start.line + 1 : null });
    return Promise.resolve();
  },
};
export const workspace = {
  workspaceFolders: [] as { uri: { fsPath: string } }[],
  getConfiguration: () => ({ get: (name: string) => shown.settings[name] }),
  registerTextDocumentContentProvider: (_: string, provider: unknown) =>
    (shown.provider = provider),
};
export const commands = {
  registerCommand: (name: string, handler: Handler) => handlers.set(name, handler),
  executeCommand(name: string, ...args: unknown[]) {
    if (name === 'vscode.diff') shown.diffs.push(args);
    return Promise.resolve(handlers.get(name)?.(...args));
  },
};
