/**
 * scripts/q.ts — sqlite3 CLI replacement for skill SQL invocations.
 *
 * Usage:
 *   bun scripts/q.ts <db-path> "<sql>"
 *
 * Queries (statements that produce result columns) print rows in sqlite3 CLI
 * default ("list") format — pipe-separated, no header — so existing skill text
 * reads identically. Everything else is a mutation, run via db.exec(), which
 * also handles compound statements ("DELETE ...; INSERT ...;") — bun:sqlite's
 * prepared-statement run() executes only the FIRST statement of a compound.
 *
 * Reader detection uses bun:sqlite's `stmt.columnNames` (non-empty ⇒ the
 * statement returns rows), the bun equivalent of better-sqlite3's `stmt.reader`.
 *
 * Why this exists: setup/verify.ts codifies that NanoClaw avoids depending on
 * the sqlite3 CLI binary; setup never installs or probes for it. Skills that
 * shell out to `sqlite3` therefore fail on hosts where it isn't preinstalled
 * (common on fresh Ubuntu — see #2191). This wrapper preserves the skill-text
 * shape (path then SQL string) while routing through Bun's built-in bun:sqlite.
 */
import { Database } from 'bun:sqlite';

const [, , dbPath, sql] = process.argv;

if (!dbPath || sql === undefined) {
  console.error('Usage: bun scripts/q.ts <db-path> "<sql>"');
  process.exit(2);
}

const db = new Database(dbPath);
try {
  let printed = false;
  try {
    const stmt = db.prepare(sql);
    if (stmt.columnNames.length > 0) {
      for (const row of stmt.all() as Record<string, unknown>[]) {
        console.log(
          Object.values(row)
            .map((v) => (v === null ? '' : String(v)))
            .join('|'),
        );
      }
      printed = true;
    }
  } catch {
    // Not preparable as a single reader (e.g. a compound statement) — fall
    // through to db.exec() below, which runs every statement.
  }
  if (!printed) db.exec(sql);
} finally {
  db.close();
}
