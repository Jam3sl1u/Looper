export type StorageErrorCode =
  | 'SCHEMA_TOO_NEW'
  | 'MIGRATION_CHANGED'
  | 'MIGRATION_FAILED'
  | 'PRAGMA_REJECTED'
  | 'VERSION_CONFLICT'
  | 'LEASE_LOST'
  | 'NOT_FOUND'
  | 'NOT_IN_TRANSACTION'
  | 'ROW_INVALID'
  | 'ARTIFACT_MISSING'
  | 'ARTIFACT_CORRUPT';

export class StorageError extends Error {
  override readonly name = 'StorageError';

  constructor(
    readonly code: StorageErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}
