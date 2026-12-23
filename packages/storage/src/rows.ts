import type { z } from 'zod';
import type { Db } from './db.js';
import { StorageError } from '@reviewloop/core/ports';

const toCamel = (column: string): string =>
  column.replace(/_([a-z0-9])/g, (_match, letter: string) => letter.toUpperCase());
const toColumn = (key: string): string => key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

/**
 * Turns a row into a validated record. Columns become camelCase, and `x_json` becomes a parsed `x`.
 * Stored data is checked rather than cast, so damage is found when it is read.
 */
export function decode<T>(schema: z.ZodType<T>, row: unknown, table: string): T {
  const record: Record<string, unknown> = {};
  for (const [column, value] of Object.entries(row as Record<string, unknown>)) {
    if (column.endsWith('_json') && typeof value === 'string') {
      try {
        record[toCamel(column.slice(0, -'_json'.length))] = JSON.parse(value);
      } catch (error) {
        throw new StorageError('ROW_INVALID', `${table}.${column} is not JSON`, { cause: error });
      }
    } else record[toCamel(column)] = value;
  }
  const result = schema.safeParse(record);
  if (result.success) return result.data;
  const fields = result.error.issues.map((issue) => issue.path.join('.')).join(', ');
  throw new StorageError('ROW_INVALID', `invalid row in ${table}: ${fields}`);
}

export function decodeOptional<T>(
  schema: z.ZodType<T>,
  row: unknown,
  table: string,
): T | undefined {
  return row === undefined ? undefined : decode(schema, row, table);
}

/** `SET` clause for the given fields. Names come from `allowed`, never from the caller's object. */
export function assignments(
  patch: Readonly<Record<string, unknown>>,
  allowed: readonly string[],
): { sql: string[]; values: unknown[] } {
  const keys = allowed.filter((key) => patch[key] !== undefined);
  return { sql: keys.map((key) => `${toColumn(key)} = ?`), values: keys.map((key) => patch[key]) };
}

/** For operations that are only safe together with other writes. */
export function requireTx(db: Db, operation: string): void {
  if (!db.inTransaction) {
    throw new StorageError('NOT_IN_TRANSACTION', `${operation} must run inside tx()`);
  }
}
