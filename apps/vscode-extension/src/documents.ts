import { ApiFailure, type Client } from '@reviewloop/api-client';
import * as vscode from 'vscode';
import { z } from 'zod';
import { findingText } from './view.js';

export const SCHEME = 'reviewloop';

const Source = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('file'), job: z.string(), commit: z.string(), path: z.string() }),
  z.object({ kind: z.literal('log'), job: z.string(), sha256: z.string() }),
  z.object({ kind: z.literal('finding'), job: z.string(), id: z.string() }),
]);

/** The address of a read-only document. Its name is only for people, and for the language. */
export const documentUri = (name: string, source: z.infer<typeof Source>): vscode.Uri =>
  vscode.Uri.from({ scheme: SCHEME, path: `/${name}`, query: JSON.stringify(source) });

/** Text from the daemon as documents. VS Code shows them as text, whatever they contain. */
export const createDocuments = (client: Client): vscode.TextDocumentContentProvider => ({
  async provideTextDocumentContent(uri) {
    const source = Source.parse(JSON.parse(uri.query));
    switch (source.kind) {
      case 'log':
        return client.log(source.job, source.sha256);
      case 'finding':
        return findingText(await client.get(source.job), source.id);
      case 'file':
        return client.file(source.job, source.commit, source.path).catch((error: unknown) => {
          // A side of a diff that does not exist, because the file was added or deleted.
          if (error instanceof ApiFailure && error.status === 404) return '';
          throw error;
        });
    }
  },
});
