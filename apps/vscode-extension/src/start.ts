import { ApiFailure, type Client } from '@reviewloop/api-client';
import { Notice, type StartJobRequest, type StartJobResponse } from '@reviewloop/contracts';
import * as vscode from 'vscode';

interface NoticeText {
  readonly title: string;
  readonly detail: string;
  readonly yes: string;
  /** Missing if a "no" ends it. */
  readonly no?: string;
}

function noticeText(notice: Notice): NoticeText {
  const { repositoryPath } = notice;
  if (notice.kind === 'DATA') {
    return {
      title: `Send code of ${repositoryPath} to OpenAI and Anthropic?`,
      detail:
        'Their programs run here with your logins, and may read and send any file of the repository. The terms of your accounts apply. You need the right to share this code. ReviewLoop removes known kinds of secrets from its logs, but cannot find all of them.',
      yes: 'Send Code',
    };
  }
  if (notice.kind === 'NO_CHECKS') {
    return {
      title: `Review ${repositoryPath} without tests?`,
      detail:
        'No required check is configured. Without tests or a build, nothing but the opinion of the models says that a fix works.',
      yes: 'Review Without Tests',
    };
  }
  return {
    title: `Run the ${notice.purpose} "${notice.name}" in every review of this repository?`,
    detail: `The repository proposes this command:\n${JSON.stringify(notice.argv)}\nIt would run in the sandbox, without network.`,
    yes: 'Run It',
    no: 'Do Not Run It',
  };
}

/** Asks for everything that the user has not decided yet. Null if the user wants no review. */
export async function requestStart(
  client: Client,
  request: StartJobRequest,
): Promise<StartJobResponse | null> {
  const accept: string[] = [];
  const decline: string[] = [];
  for (;;) {
    try {
      return await client.start({ ...request, accept, decline });
    } catch (error) {
      const notice =
        error instanceof ApiFailure && error.code === 'NOT_ACCEPTED'
          ? Notice.safeParse(error.details['notice']).data
          : undefined;
      if (!notice) throw error;
      const { title, detail, yes, no } = noticeText(notice);
      const choices = no === undefined ? [yes] : [yes, no];
      const answer = await vscode.window.showWarningMessage(
        title,
        { modal: true, detail },
        ...choices,
      );
      if (answer === undefined) return null;
      (answer === yes ? accept : decline).push(notice.key);
    }
  }
}

/** The folder to review. Asks if the window has several. */
export async function pickFolder(): Promise<string | null> {
  const folders = vscode.workspace.workspaceFolders ?? [];
  if (folders.length > 1) {
    const picked = await vscode.window.showWorkspaceFolderPick({ placeHolder: 'Repository' });
    return picked?.uri.fsPath ?? null;
  }
  if (!folders[0])
    void vscode.window.showErrorMessage('Open a folder with a Git repository first.');
  return folders[0]?.uri.fsPath ?? null;
}
