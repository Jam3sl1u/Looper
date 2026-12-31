import { createJobs, DaemonUnreachable, newsOf } from '@reviewloop/api-client';
import { connectLocally } from '@reviewloop/api-client/node';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import * as vscode from 'vscode';
import { createCommands } from './commands.js';
import { createDocuments, SCHEME } from './documents.js';

import { createTree } from './tree.js';
import { statusOf } from './view.js';

const START_MS = 30_000;

/** Starts the daemon. Does nothing if it runs. */
async function connect(): Promise<void> {
  const setting = vscode.workspace.getConfiguration('reviewloop').get<string[]>('command') ?? [];
  const [program = 'reviewloop', ...args] = setting;
  try {
    await promisify(execFile)(program, [...args, 'daemon', 'start'], { timeout: START_MS });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    throw new Error(`"${program}" was not found. Say how to run it in reviewloop.command.`, {
      cause: error,
    });
  }
}

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : 'unexpected error';

export function activate(context: vscode.ExtensionContext): void {
  const client = connectLocally({ client: 'vscode' });
  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left);
  status.command = 'reviewloop.jobs.focus';
  status.show();

  const jobs = createJobs(
    client,
    (job, before) => {
      const all = jobs.all();
      refresh();
      Object.assign(status, statusOf(all));
      void vscode.commands.executeCommand('setContext', 'reviewloop.online', all !== null);
      const news = job ? newsOf(before, job) : null;
      if (news === null) return;
      void vscode.window.showInformationMessage(news, 'Show').then((answer) => {
        if (answer) void vscode.commands.executeCommand('reviewloop.jobs.focus');
      });
    },
    (error) => {
      if (!(error instanceof DaemonUnreachable)) console.error('ReviewLoop:', error);
    },
  );
  const { tree, refresh } = createTree(client, jobs);
  Object.assign(status, statusOf(null));

  const controller = new AbortController();
  context.subscriptions.push(
    status,
    vscode.window.registerTreeDataProvider('reviewloop.jobs', tree),
    vscode.workspace.registerTextDocumentContentProvider(SCHEME, createDocuments(client)),
    ...Object.entries(createCommands(client, jobs, connect)).map(([name, run]) =>
      vscode.commands.registerCommand(`reviewloop.${name}`, (entry?: never) =>
        run(entry).catch((error: unknown) => {
          void vscode.window.showErrorMessage(`ReviewLoop: ${messageOf(error)}`);
        }),
      ),
    ),
    {
      dispose: () => {
        controller.abort();
      },
    },
  );
  void jobs.run(controller.signal);
}
