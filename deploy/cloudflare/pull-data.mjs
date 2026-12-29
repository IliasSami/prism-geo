/**
 * Saves a full copy of PrismGEO's data on Cloudflare as SQLite files, for backups and reports:
 *   DATA_KEY=… node deploy/cloudflare/pull-data.mjs <https://address> <new folder>
 * The files hold API keys and e-mail addresses, as the originals do; only their owner can read them.
 */
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";

const [address, folder] = process.argv.slice(2);
const key = process.env.DATA_KEY;
if (!address || !folder || !key) throw new Error("Usage: DATA_KEY=… node pull-data.mjs <address> <new folder>");
const TEAM = new Set(["members", "activity", "requests", "comments", "tasks", "frozen_reports"]);
const call = async (action) => {
  const res = await fetch(new URL(`/__data/${action}`, address), { headers: { authorization: `Bearer ${key}` } });
  if (!res.ok) throw new Error(`${action.split("?")[0]}: ${res.status} ${(await res.text()).slice(0, 200)}`);
  return res.json();
};

const { tables, schema, versions } = await call("tables");
fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
const open = (name) => {
  const file = path.join(folder, name);
  if (fs.existsSync(file)) throw new Error(`${file} already exists`);
  const db = new DatabaseSync(file);
  fs.chmodSync(file, 0o600);
  db.exec("PRAGMA foreign_keys = OFF; BEGIN");
  return db;
};
const files = { "prismgeo.db": open("prismgeo.db"), "team.db": open("team.db") };
const fileOf = (table) => files[TEAM.has(table) ? "team.db" : "prismgeo.db"];

for (const part of schema.filter((s) => s.type === "table")) fileOf(part.table).exec(part.sql);
let rows = 0;
for (const table of new Set(schema.map((s) => s.table))) {
  let count = 0;
  for (let after = 0; after !== null; ) {
    const page = await call(`export?table=${table}&after=${after}`);
    for (const { _rowid, ...row } of page.rows) {
      const names = Object.keys(row);
      fileOf(table).prepare(`INSERT INTO "${table}" (${names.map((n) => `"${n}"`).join(", ")}) VALUES (${names.map(() => "?").join(", ")})`).run(...Object.values(row));
      count++;
    }
    after = page.next;
  }
  if (count < tables[table]) throw new Error(`${table}: only ${count} of ${tables[table]} rows arrived`);
  rows += count;
}
for (const part of schema.filter((s) => s.type !== "table")) fileOf(part.table).exec(part.sql);
for (const [name, db] of Object.entries(files)) {
  db.exec(`COMMIT; PRAGMA user_version = ${Number(versions[name] ?? 0)}`);
  if (db.prepare("PRAGMA integrity_check").get().integrity_check !== "ok") throw new Error(`${name} is damaged`);
  db.close();
}
console.log(`${rows} rows saved in ${folder}`);
