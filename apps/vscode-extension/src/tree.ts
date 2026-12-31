import type { Client } from '@reviewloop/api-client';
import * as vscode from 'vscode';
import type { Jobs } from './jobs.js';
import { type Entry, jobEntry, partsOf } from './view.js';

export function createTree(client: Client, jobs: Jobs) {
  const changed = new vscode.EventEmitter<undefined>();
  const tree: vscode.TreeDataProvider<Entry> = {
    onDidChangeTreeData: changed.event,
    getTreeItem(entry) {
      const { key, label, description, tooltip, icon, menu, target, children } = entry;
      const isOpen = children !== undefined;
      const isJob = key === entry.jobId;
      const item = new vscode.TreeItem(
        label,
        isJob
          ? vscode.TreeItemCollapsibleState.Collapsed
          : isOpen
            ? vscode.TreeItemCollapsibleState.Expanded
            : vscode.TreeItemCollapsibleState.None,
      );
      item.id = key;
      if (description !== undefined) item.description = description;
      // A string, not Markdown: links and commands in it would work.
      item.tooltip = tooltip ?? label;
      if (icon !== undefined) item.iconPath = new vscode.ThemeIcon(icon);
      if (menu !== undefined) item.contextValue = menu;
      if (target) item.command = { command: 'reviewloop.open', title: 'Open', arguments: [entry] };
      return item;
    },
    async getChildren(entry) {
      if (!entry) return (jobs.all() ?? []).map(jobEntry);
      if (entry.children) return [...entry.children];
      if (entry.key !== entry.jobId) return [];
      const job = await client.get(entry.jobId);
      return partsOf(job, job.resultCommit === null ? null : await client.changes(job.id));
    },
  };
  return {
    tree,
    refresh: () => {
      changed.fire(undefined);
    },
  };
}
