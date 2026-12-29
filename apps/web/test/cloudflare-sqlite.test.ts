import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync as Real } from "node:sqlite";
import { DatabaseSync } from "../../../deploy/cloudflare/stubs/sqlite";

/** The Durable Object's storage, played by node:sqlite. */
function storage() {
  const db = new Real(":memory:");
  let reads = 0;
  const g = globalThis as Record<string, unknown>;
  g.__prismStorage = {
    sql: {
      exec(sql: string, ...args: never[]) {
        // As on Cloudflare: neither transactions nor the schema version can be written in SQL
        if (/^\s*(begin|commit|rollback)|user_version|journal_mode/i.test(sql)) throw new Error(`not authorized: ${sql}`);
        if (!args.length && /;\s*\S/.test(sql)) return db.exec(sql), { toArray: () => [], rowsRead: 0 };
        if (/^\s*select/i.test(sql) && !/changes\(\)|_schema_version/.test(sql)) reads++;
        const rows = db.prepare(sql).all(...args);
        return { toArray: () => rows, rowsRead: rows.length, [Symbol.iterator]: () => rows[Symbol.iterator]() };
      },
    },
    transactionSync(fn: () => unknown) {
      db.exec("BEGIN");
      try {
        const result = fn();
        db.exec("COMMIT");
        return result;
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    },
  };
  (g.__prismForget as () => void)();
  return { reads: () => reads };
}

test("schema versions of the two files are kept apart, also inside a longer script", () => {
  storage();
  const main = new DatabaseSync("/data/prismgeo.db");
  const team = new DatabaseSync("/data/team.db");
  main.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
  main.exec("PRAGMA user_version = 8");
  team.exec("CREATE TABLE members (id TEXT); PRAGMA user_version = 2;");
  assert.equal(main.prepare("PRAGMA user_version").get()?.user_version, 8);
  assert.equal(team.prepare("PRAGMA user_version").get()?.user_version, 2);
});

test("answers are kept until their own table is written, and callers cannot change them", () => {
  const { reads } = storage();
  const db = new DatabaseSync("x.db");
  db.exec("CREATE TABLE a (n INTEGER); CREATE TABLE b (n INTEGER);");
  assert.deepEqual(db.prepare("INSERT INTO a VALUES (?)").run(1), { changes: 1, lastInsertRowid: 1 });
  const all = () => db.prepare("SELECT n FROM a").all();
  all()[0].n = 99;
  assert.deepEqual(all(), [{ n: 1 }]);
  assert.equal(reads(), 1);
  db.prepare("INSERT INTO b VALUES (1)").run();
  all();
  assert.equal(reads(), 1);
  db.prepare("UPDATE a SET n = 2").run();
  assert.deepEqual(all(), [{ n: 2 }]);
  db.prepare("DELETE FROM a").run();
  assert.deepEqual(all(), []);
});

test("a failed transaction leaves neither rows nor remembered answers", () => {
  storage();
  const db = new DatabaseSync("x.db");
  db.exec("CREATE TABLE a (n INTEGER)");
  assert.throws(() =>
    db.transactionSync(() => {
      db.prepare("INSERT INTO a VALUES (1)").run();
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM a").get()?.n, 1);
      throw new Error("stop");
    }),
  );
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM a").get()?.n, 0);
});
