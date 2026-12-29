import type { DatabaseSync } from "node:sqlite";

/**
 * Runs `fn` in one write transaction: all of its changes are kept, or none when it throws. `fn` must
 * not wait for anything. On Cloudflare the database has no BEGIN; there it brings its own method.
 */
export function transaction<T>(db: DatabaseSync, fn: () => T): T {
  const own = (db as unknown as { transactionSync?: (fn: () => T) => T }).transactionSync;
  if (own) return own.call(db, fn);
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}
