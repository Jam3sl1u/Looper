import type { Client } from '@reviewloop/api-client';
import type { JobDetails, JobSummary, RemedyOption, ResumeRequest } from '@reviewloop/contracts';
import * as vscode from 'vscode';
import { documentUri } from './documents.js';
import type { Jobs } from './jobs.js';
import { pickFolder, requestStart } from './start.js';
import { approvalName, approvalText, type Entry, isWorking, nameOf, titleOf } from './view.js';

const MINUTE = 60_000;
const { window } = vscode;

const confirm = async (title: string, detail: string, yes: string): Promise<boolean> =>
  (await window.showWarningMessage(title, { modal: true, detail }, yes)) === yes;

async function openText(uri: vscode.Uri, line?: number | null): Promise<void> {
  const start = new vscode.Position(Math.max(0, (line ?? 1) - 1), 0);
  await window.showTextDocument(uri, {
    preview: true,
    ...(line != null && { selection: new vscode.Range(start, start) }),
  });
}

async function answerQuestion(client: Client, job: JobDetails, id: string): Promise<void> {
  const question = job.questions.find((q) => q.id === id);
  if (!question) return;
  const own = { label: 'Another answer…', choiceId: null };
  const picked =
    question.choices.length === 0
      ? own
      : await window.showQuickPick(
          [
            ...question.choices.map((choice) => ({
              label: choice.label,
              description: choice.id === question.recommendedChoiceId ? 'recommended' : '',
              detail: choice.consequence,
              choiceId: choice.id,
            })),
            own,
          ],
          { title: question.question, placeHolder: question.whyItMatters, ignoreFocusOut: true },
        );
  if (!picked) return;
  if (picked.choiceId !== null) {
    await client.answer(job.id, id, { choiceId: picked.choiceId });
    return;
  }
  const text = await window.showInputBox({
    title: question.question,
    prompt: question.whyItMatters,
    ignoreFocusOut: true,
  });
  if (text?.trim()) await client.answer(job.id, id, { text });
}

async function decideApproval(client: Client, job: JobDetails, id: string): Promise<void> {
  const approval = job.approvals.find((a) => a.id === id);
  if (!approval) return;
  const { subjectHash } = approval;
  const answer = await window.showWarningMessage(
    `${approvalName(approval)}?`,
    { modal: true, detail: approvalText(approval) },
    'Allow',
    'Refuse',
  );
  if (answer === undefined) return;
  if (answer === 'Refuse') {
    await client.decide(job.id, id, { decision: 'DENY', subjectHash });
    return;
  }
  const reason =
    approval.kind === 'WAIVER'
      ? await window.showInputBox({ title: 'Why is this acceptable?', ignoreFocusOut: true })
      : undefined;
  if (approval.kind === 'WAIVER' && !reason?.trim()) return;
  await client.decide(job.id, id, {
    decision: 'GRANT',
    subjectHash,
    ...(reason !== undefined && { reason }),
  });
}

function remedyLabel({ kind, needsGuidance, limit }: RemedyOption): string {
  if (limit) {
    const isTime = limit.name === 'jobActiveTime';
    return `Allow more than ${isTime ? `${limit.value / MINUTE} minutes` : limit.value}…`;
  }
  if (kind === 'ALLOW_OVERAGE') return 'Pay beyond your plan';
  if (kind === 'DISCARD_PARTIAL_WORK') return 'Give up what is in the worktree (a copy is kept)';
  return needsGuidance ? 'Try again with advice…' : 'The problem is solved, try again';
}

/** How to go on. Null if the user does not want to. */
async function askRemedy(job: JobDetails): Promise<ResumeRequest | null> {
  if (job.state !== 'BLOCKED') return {};
  const picked = await window.showQuickPick(
    job.remedies.map((option) => ({ label: remedyLabel(option), option })),
    { title: job.reasonDetail ?? nameOf(job.state) },
  );
  if (!picked) return null;
  const { kind, limit, needsGuidance } = picked.option;
  if (limit) {
    const unit = limit.name === 'jobActiveTime' ? MINUTE : 1;
    const text = await window.showInputBox({
      title: unit === 1 ? 'New limit' : 'New limit in minutes',
      validateInput: (value) =>
        /^\d{1,4}$/.test(value) && Number(value) * unit > limit.value
          ? null
          : `A number above ${limit.value / unit}`,
    });
    if (text === undefined) return null;
    return { remedy: { kind: 'RAISE_LIMIT', limit: limit.name, value: Number(text) * unit } };
  }
  if (kind === 'RAISE_LIMIT') return null;
  if (!needsGuidance || kind !== 'RETRY') return { remedy: { kind } };
  const guidance = await window.showInputBox({ title: 'Advice for the model' });
  return guidance?.trim() ? { remedy: { kind, guidance } } : null;
}

async function applyJob(client: Client, job: JobDetails): Promise<void> {
  if (job.resultCommit === null) {
    void window.showInformationMessage('Nothing had to be changed.');
    return;
  }
  const own = `Move ${job.sourceRef.replace('refs/heads/', '')} to the reviewed result`;
  const picked = await window.showQuickPick([own, 'Add the fixes to another branch…'], {
    title: `Apply the review of ${titleOf(job)}`,
  });
  if (picked === undefined) return;
  let targetRef = job.sourceRef;
  let mode: 'fast-forward' | 'cherry-pick' = 'fast-forward';
  if (picked !== own) {
    const branch = await window.showInputBox({ title: 'Branch', value: 'main' });
    if (!branch) return;
    targetRef = `refs/heads/${branch}`;
    mode = 'cherry-pick';
  }
  const detail =
    mode === 'fast-forward'
      ? `${targetRef} in ${job.repositoryPath}. Your files change too, if it is checked out. Nothing is pushed.`
      : `${targetRef} in ${job.repositoryPath} gets one commit. This combination was not reviewed. Nothing is pushed.`;
  if (!(await confirm('Apply the result?', detail, 'Apply'))) return;
  await client.apply(job.id, { mode, targetRef, confirm: true });
  void window.showInformationMessage(`${targetRef.replace('refs/heads/', '')} has the fixes now.`);
}

async function exportPatch(client: Client, job: JobDetails): Promise<void> {
  const content = await client.patch(job.id);
  const uri = await window.showSaveDialog({ filters: { Patch: ['patch'] } });
  if (uri) await vscode.workspace.fs.writeFile(uri, content);
}

async function showLog(client: Client, job: JobDetails): Promise<void> {
  const { attempts } = await client.history(job.id);
  const logs = attempts.flatMap((attempt) =>
    attempt.logs.map(({ name, sha256 }) => ({
      label: attempt.stage.toLowerCase().replaceAll('_', ' '),
      description: name,
      detail: new Date(attempt.startedAt).toLocaleString(),
      sha256,
    })),
  );
  const picked = await window.showQuickPick(logs.reverse(), { title: 'Log' });
  if (!picked) return;
  await openText(documentUri('log.txt', { kind: 'log', job: job.id, sha256: picked.sha256 }));
}

async function goToCode(job: JobDetails, id: string): Promise<void> {
  const finding = job.findings.find((f) => f.id === id);
  const commit = job.resultCommit ?? job.sourceCommit;
  if (!finding?.file || commit === null) return;
  const { file: path, line } = finding;
  await openText(documentUri(path, { kind: 'file', job: job.id, commit, path }), line);
}

export async function openEntry(client: Client, { jobId: job, target }: Entry): Promise<void> {
  switch (target?.kind) {
    case undefined:
      return;
    case 'question':
      return answerQuestion(client, await client.get(job), target.id);
    case 'approval':
      return decideApproval(client, await client.get(job), target.id);
    case 'code':
      return goToCode(await client.get(job), target.id);
    case 'finding':
      return openText(documentUri(`${target.id}.txt`, { kind: 'finding', job, id: target.id }));
    case 'log':
      return openText(documentUri('log.txt', { kind: 'log', job, sha256: target.sha256 }));
    case 'diff': {
      const { from, to, path } = target;
      const side = (commit: string) => documentUri(path, { kind: 'file', job, commit, path });
      await vscode.commands.executeCommand('vscode.diff', side(from), side(to), `${path} (fixes)`);
    }
  }
}

/** Every command. Those for a job get the entry of the tree, or ask which job is meant. */
export function createCommands(
  client: Client,
  jobs: Jobs,
  connect: () => Promise<void>,
): Readonly<Record<string, (entry?: Entry) => Promise<void>>> {
  const forJob =
    (fits: (job: JobSummary) => boolean, act: (job: JobDetails) => Promise<unknown>) =>
    async (entry?: Entry): Promise<void> => {
      let id = entry?.jobId;
      if (id === undefined) {
        const items = (jobs.all() ?? [])
          .filter(fits)
          .map((job) => ({ label: titleOf(job), description: nameOf(job.state), id: job.id }));
        id = (await window.showQuickPick(items, { title: 'Review' }))?.id;
      }
      if (id !== undefined) await act(await client.get(id));
    };
  const isOpen = (job: JobSummary): boolean => job.finishedAt === null;
  const isReady = (job: JobSummary): boolean => job.state === 'READY_TO_MERGE';

  return {
    connect,
    async start() {
      const repoPath = await pickFolder();
      if (repoPath === null) return;
      const base = await window.showInputBox({
        title: 'Review this branch',
        prompt: 'What it will be merged into. Empty: the main branch',
      });
      if (base === undefined) return;
      await connect();
      const profile = vscode.workspace.getConfiguration('reviewloop').get<string>('profile');
      const job = await requestStart(client, {
        repoPath,
        ...(base.trim() && { base: base.trim() }),
        ...(profile && { profile }),
      });
      if (!job) return;
      await vscode.commands.executeCommand('reviewloop.jobs.focus');
      if (job.uncommittedFiles > 0) {
        void window.showWarningMessage(
          `${job.uncommittedFiles} file(s) with changes that are not committed are not reviewed.`,
        );
      }
    },
    pause: forJob(
      (job) => isWorking(job.state),
      (job) => client.pause(job.id),
    ),
    resume: forJob(
      (job) => isOpen(job) && !isWorking(job.state) && !isReady(job),
      async (job) => {
        const request = await askRemedy(job);
        if (request) await client.resume(job.id, request);
      },
    ),
    cancel: forJob(isOpen, async (job) => {
      const detail = 'It cannot be continued. What was changed so far stays on its own branch.';
      if (await confirm(`Cancel the review of ${titleOf(job)}?`, detail, 'Cancel Review')) {
        await client.cancel(job.id);
      }
    }),
    apply: forJob(isReady, (job) => applyJob(client, job)),
    accept: forJob(isReady, (job) => client.accept(job.id)),
    discard: forJob(
      (job) => !isOpen(job),
      async (job) => {
        const detail = `${job.worktreePath ?? '-'}\nBranch ${job.branch ?? '-'}`;
        if (await confirm('Remove files and branch of this review?', detail, 'Remove')) {
          await client.discard(job.id, { branch: 'delete', confirm: true });
        }
      },
    ),
    patch: forJob(
      () => true,
      (job) => exportPatch(client, job),
    ),
    log: forJob(
      () => true,
      (job) => showLog(client, job),
    ),
    async open(entry) {
      if (entry) await openEntry(client, entry);
    },
    async code(entry) {
      if (entry?.target?.kind !== 'finding') return;
      await openEntry(client, { ...entry, target: { kind: 'code', id: entry.target.id } });
    },
  };
}
