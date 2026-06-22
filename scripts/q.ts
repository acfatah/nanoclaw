/**
 * scripts/q.ts — sqlite3 CLI replacement for skill SQL invocations.
 *
 * Usage:
 *   bun scripts/q.ts <db-path> "<sql>"
 *
 * Classifies SQL by leading keyword: queries (SELECT / CTE / PRAGMA / EXPLAIN
 * / VALUES) print rows in sqlite3 CLI default ("list") format — pipe-separated,
 * no header — so existing skill text reads identically. Everything else is a
 * mutation, run via db.exec() which also handles compound statements
 * ("DELETE ...; INSERT ...;").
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

// bun:sqlite has no better-sqlite3 `stmt.reader`; classify by leading keyword.
const isQuery = /^\s*(SELECT|WITH|PRAGMA|EXPLAIN|VALUES)\b/i.test(sql);

const db = new Database(dbPath);
try {
  if (isQuery) {
    const rows = db.prepare(sql).all() as Record<string, unknown>[];
    for (const row of rows) {
      console.log(
        Object.values(row)
          .map((v) => (v === null ? '' : String(v)))
          .join('|'),
      );
    }
  } else {
    // db.exec() runs single and compound mutations.
    db.exec(sql);
  }
} finally {
  db.close();
}
