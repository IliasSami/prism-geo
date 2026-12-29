/**
 * Stands in for node:sqlite on Cloudflare: the part of DatabaseSync that PrismGEO uses, on top of the
 * Durable Object's own SQLite. Both of PrismGEO's files live in that one database (their tables have
 * different names); only their schema versions are kept apart.
 */
type Row = Record<string, unknown>;
interface Cursor extends Iterable<Row> { toArray(): Row[]; readonly rowsRead: number; readonly rowsWritten: number }
interface Storage { sql: { exec(query: string, ...args: unknown[]): Cursor }; transactionSync<T>(fn: () => T): T }

const g = globalThis as typeof globalThis & { __prismStorage?: Storage; __prismRowsRead?: number; __prismRowsWritten?: number; __prismForget?: () => void };
const storage = (): Storage => {
  if (!g.__prismStorage) throw new Error("The database is only reachable inside the Durable Object");
  return g.__prismStorage;
};

/**
 * Answers of SELECTs, kept until something is written. Pages and the minute check repeat the same
 * queries, and Cloudflare counts every row they read (5 million a day are free).
 */
const cache = new Map<string, Row[]>();
let cachedRows = 0;
const MAX_CACHED_ROWS = 50_000;
const forget = () => {
  cache.clear();
  cachedRows = 0;
};
/** Forgets only answers that may have changed: those naming the written table, or a view. */
function forgetFor(write: string): void {
  const table = /^\s*(?:insert\s+(?:or\s+(?:ignore|abort|fail)\s+)?into|update)\s+["`]?(\w+)/i.exec(write)?.[1].toLowerCase();
  // Deleting can reach other tables through foreign keys, and so can replacing
  if (!table) return forget();
  for (const [key, rows] of cache) {
    const sql = key.slice(0, key.indexOf("\u0000")).toLowerCase();
    if (sql.includes(table) || /\w_v\b/.test(sql)) {
      cache.delete(key);
      cachedRows -= rows.length + 1;
    }
  }
}
// For writes that go past this file (copying data in)
g.__prismForget = forget;

const plain = (value: unknown): unknown => (typeof value === "bigint" ? Number(value) : value === undefined ? null : value);
const reads = (sql: string) => /^\s*(select|with|explain|pragma\s+(table_info|foreign_key_check|index_list))\b/i.test(sql);

function query(sql: string, args: unknown[]): Row[] {
  const values = args.map(plain);
  if (!reads(sql)) {
    forgetFor(sql);
    const cursor = storage().sql.exec(sql, ...values);
    const rows = cursor.toArray();
    g.__prismRowsWritten = (g.__prismRowsWritten ?? 0) + cursor.rowsWritten;
    g.__prismRowsRead = (g.__prismRowsRead ?? 0) + cursor.rowsRead;
    return rows;
  }
  // Random or clock-based queries would be frozen by the cache
  const cacheable = !/\b(random|changes|last_insert_rowid)\s*\(|'now'|current_timestamp/i.test(sql);
  const key = cacheable ? `${sql}\u0000${JSON.stringify(values)}` : "";
  let rows = cacheable ? cache.get(key) : undefined;
  if (!rows) {
    const cursor = storage().sql.exec(sql, ...values);
    rows = cursor.toArray();
    g.__prismRowsRead = (g.__prismRowsRead ?? 0) + cursor.rowsRead;
    if (cacheable && rows.length <= MAX_CACHED_ROWS / 2) {
      if (cachedRows + rows.length > MAX_CACHED_ROWS) forget();
      cache.set(key, rows);
      cachedRows += rows.length + 1;
    }
  }
  // Copies: callers may change the rows they get
  return rows.map((r) => ({ ...r }));
}

class StatementSync {
  constructor(private db: DatabaseSync, private sql: string) {}
  all(...args: unknown[]): Row[] {
    return this.db.version(this.sql) ?? query(this.sql, args);
  }
  get(...args: unknown[]): Row | undefined {
    return this.all(...args)[0];
  }
  *iterate(...args: unknown[]): IterableIterator<Row> {
    yield* storage().sql.exec(this.sql, ...args.map(plain));
  }
  run(...args: unknown[]): { changes: number; lastInsertRowid: number } {
    query(this.sql, args);
    const r = storage().sql.exec("SELECT changes() AS c, last_insert_rowid() AS i").toArray()[0];
    return { changes: Number(r.c), lastInsertRowid: Number(r.i) };
  }
}

export class DatabaseSync {
  private name: string;
  constructor(file: string) {
    this.name = file.split("/").pop() || file;
  }
  /** Answers and changes "PRAGMA user_version", which this SQLite does not have; null for other statements. */
  version(sql: string): Row[] | null {
    const m = /^\s*PRAGMA\s+user_version\s*(?:=\s*(\d+))?\s*;?\s*$/i.exec(sql);
    if (!m) return null;
    const { sql: db } = storage();
    db.exec("CREATE TABLE IF NOT EXISTS _schema_version (name TEXT PRIMARY KEY, version INTEGER NOT NULL)");
    if (m[1]) db.exec("INSERT OR REPLACE INTO _schema_version VALUES (?, ?)", this.name, Number(m[1]));
    return [{ user_version: Number(db.exec("SELECT version FROM _schema_version WHERE name = ?", this.name).toArray()[0]?.version ?? 0) }];
  }
  prepare(sql: string): StatementSync {
    return new StatementSync(this, sql);
  }
  exec(sql: string): void {
    if (this.version(sql)) return;
    // Connection settings are Cloudflare's; a schema version inside a longer script is set on its own
    const own = [...sql.matchAll(/PRAGMA\s+user_version\s*=\s*\d+/gi)].map((m) => m[0]);
    const rest = sql.replace(/PRAGMA\s+(journal_mode|synchronous|busy_timeout|foreign_keys|query_only|user_version)\s*=\s*\w+\s*;?/gi, "").trim();
    forget();
    if (rest) storage().sql.exec(rest);
    for (const v of own) this.version(v);
  }
  transactionSync<T>(fn: () => T): T {
    try {
      return storage().transactionSync(fn);
    } catch (err) {
      forget(); // Answers read before it was undone
      throw err;
    }
  }
  close(): void {}
}
