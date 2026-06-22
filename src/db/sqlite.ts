/**
 * Host SQLite layer — bun:sqlite wrapper.
 *
 * The host runs on Bun and uses the built-in `bun:sqlite` (no native
 * better-sqlite3 addon). Three behavioral gaps with better-sqlite3 are bridged
 * here so the rest of the host DB code is unchanged:
 *
 *   1. Named parameters. better-sqlite3 binds `@name`/`:name`/`$name` from BARE
 *      JS object keys (`{ id }`); bun:sqlite requires the prefix in the key
 *      (`{ '@id': ... }`). `openDb()` returns statements that auto-prefix a
 *      single plain-object bind argument, so existing call sites — and the
 *      dynamic SET-clause builders that emit `@${key}` — keep working untouched.
 *      Positional `?` params (scalar/varargs/array) pass through unchanged.
 *
 *   2. `db.pragma()`. bun:sqlite has no `.pragma()`; callers use
 *      `db.exec("PRAGMA …")` to set and `db.prepare("PRAGMA …").get()/.all()`
 *      to read. This module sets no pragmas — each caller owns its own
 *      (central DB = WAL, session DBs = DELETE).
 *
 *   3. Bind typing. `@types/bun` types statement params strictly
 *      (`SQLQueryBindings`), rejecting the rich typed objects the host binds by
 *      name. The `Database`/`Statement` interfaces below intentionally type
 *      binds as `unknown[]` (the runtime values are always valid SQLite
 *      bindings) so no call site needs a cast. `Database` is the single import
 *      seam for `db:` annotations across the host.
 */
import { Database as BunDatabase } from 'bun:sqlite';

export interface RunResult {
  changes: number;
  lastInsertRowid: number | bigint;
}

export interface Statement<Row = unknown> {
  run(...params: unknown[]): RunResult;
  get(...params: unknown[]): Row | undefined;
  all(...params: unknown[]): Row[];
  values(...params: unknown[]): unknown[][];
  iterate(...params: unknown[]): IterableIterator<Row>;
}

export interface Database {
  prepare<Row = unknown>(sql: string): Statement<Row>;
  query<Row = unknown>(sql: string): Statement<Row>;
  exec(sql: string): void;
  run(sql: string, ...params: unknown[]): RunResult;
  // better-sqlite3-compatible transaction: returns a callable with the same
  // signature as `fn`. The `.deferred/.immediate/.exclusive` modifiers are
  // unused by the host, so they are omitted from the type.
  transaction<F extends (...args: never[]) => unknown>(fn: F): F;
  close(): void;
}

/**
 * If the single argument is a plain (non-array) object, return a copy with each
 * key prefixed by `@` unless it already carries a named-parameter sigil. Any
 * other shape (no args, scalars, varargs, an array) is returned verbatim.
 */
function prefixNamedParams(args: unknown[]): unknown[] {
  if (
    args.length === 1 &&
    args[0] !== null &&
    typeof args[0] === 'object' &&
    !Array.isArray(args[0])
  ) {
    const obj = args[0] as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(obj)) {
      const sigil = key.charCodeAt(0);
      // '@' = 64, '$' = 36, ':' = 58
      const prefixed = sigil === 64 || sigil === 36 || sigil === 58 ? key : `@${key}`;
      out[prefixed] = obj[key];
    }
    return [out];
  }
  return args;
}

// Statement methods that bind parameters — wrapped to auto-prefix named binds.
const BIND_METHODS = new Set(['run', 'get', 'all', 'values', 'iterate']);

const statementHandler: ProxyHandler<Record<string | symbol, unknown>> = {
  get(target, prop) {
    if (typeof prop === 'string' && BIND_METHODS.has(prop)) {
      const method = target[prop];
      if (typeof method === 'function') {
        const call = (method as (...a: unknown[]) => unknown).bind(target);
        // bun:sqlite's .get() returns null for no-row; better-sqlite3 returned
        // undefined. Normalize so existing `=== undefined` / `?? x` / toBeUndefined
        // call sites keep their semantics. (.get() never yields a real null row.)
        if (prop === 'get') {
          return (...args: unknown[]) => {
            const row = call(...prefixNamedParams(args));
            return row === null ? undefined : row;
          };
        }
        return (...args: unknown[]) => call(...prefixNamedParams(args));
      }
    }
    const value = Reflect.get(target, prop, target);
    return typeof value === 'function' ? (value as () => unknown).bind(target) : value;
  },
};

const databaseHandler: ProxyHandler<BunDatabase> = {
  get(target, prop) {
    if (prop === 'prepare' || prop === 'query') {
      const make = target[prop as 'prepare'].bind(target);
      return (sql: string) => new Proxy(make(sql) as object, statementHandler);
    }
    const value = Reflect.get(target, prop, target);
    return typeof value === 'function' ? (value as () => unknown).bind(target) : value;
  },
};

export interface OpenDbOptions {
  readonly?: boolean;
}

/**
 * Open a bun:sqlite database with auto-prefixing named-param binds. Returns the
 * permissive `Database` interface so existing `db: Database` signatures and
 * by-name binds work without casts. Pragmas are the caller's responsibility.
 */
export function openDb(dbPath: string, opts: OpenDbOptions = {}): Database {
  const db = new BunDatabase(dbPath, opts.readonly ? { readonly: true } : undefined);
  return new Proxy(db, databaseHandler) as unknown as Database;
}
