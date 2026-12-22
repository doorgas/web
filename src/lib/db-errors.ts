/**
 * Helpers for recognising MySQL errors. Depending on the driver / ORM version
 * the original error is either thrown directly or wrapped (with the original
 * in `cause`), so the code is looked up through the whole chain.
 */
export function dbErrorCode(error: unknown, depth = 0): string | undefined {
  if (typeof error !== 'object' || error === null || depth > 5) return undefined;
  const { code, cause } = error as { code?: unknown; cause?: unknown };
  if (typeof code === 'string' && code.startsWith('ER_')) return code;
  return cause ? dbErrorCode(cause, depth + 1) : undefined;
}

/** A unique key already holds this value. */
export const isDuplicateKeyError = (error: unknown): boolean => dbErrorCode(error) === 'ER_DUP_ENTRY';

/** Two transactions got in each other's way; the statement can simply be retried or skipped. */
export function isContentionError(error: unknown): boolean {
  const code = dbErrorCode(error);
  return code === 'ER_LOCK_DEADLOCK' || code === 'ER_LOCK_WAIT_TIMEOUT' || code === 'ER_DUP_ENTRY';
}
