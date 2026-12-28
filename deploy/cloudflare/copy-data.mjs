/**
 * Brings PrismGEO's data on Cloudflare up to date with this computer's, row by row:
 *   DATA_KEY=… node deploy/cloudflare/copy-data.mjs <https://address> [folder with prismgeo.db and team.db] [--max-writes=80000] [--check]
 *
 * Every row there is compared with the one here; only new and changed rows are sent, and rows that no
 * longer exist here are removed. The free plan allows 100,000 written rows a day (each index counts as
 * one more), and refuses everything until midnight UTC once they are used. So this stops at
 * --max-writes; run it again the next day to go on. --check only compares.
 */
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";

const flags = process.argv.slice(2).filter((a) => a.startsWith("--"));
const [address, folder = "data"] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const key = process.env.DATA_KEY;
if (!address || !key) throw new Error("Usage: DATA_KEY=… node copy-data.mjs <address> [folder] [--max-writes=80000] [--check]");
const maxWrites = Number(flags.find((f) => f.startsWith("--max-writes="))?.split("=")[1] ?? 80_000);
const checkOnly = flags.includes("--check");

const call = async (action, body) => {
  const res = await fetch(new URL(`/__data/${action}`, address), { method: body ? "POST" : "GET", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: body && JSON.stringify(body) });
  if (!res.ok) throw new Error(`${action.split("?")[0]}: ${res.status} ${(await res.text()).slice(0, 200)}`);
  return res.json();
};
async function rowsThere(table) {
  const rows = [];
  for (let after = 0; after !== null; ) {
    const page = await call(`export?table=${table}&after=${after}`);
    rows.push(...page.rows);
    after = page.next;
  }
  return rows;
}

// Parents before children, so every reference exists when a row arrives
const ORDER = ["brands", "competitors", "prompts", "crawl_batches", "prompt_runs", "citations", "entity_mentions", "reverse_rag_chunks"];
const rank = (n) => (ORDER.includes(n) ? ORDER.indexOf(n) : ORDER.length);
const there = (await call("tables")).tables;
const work = [];
for (const file of ["prismgeo.db", "team.db"]) {
  if (!fs.existsSync(path.join(folder, file))) continue;
  const db = new DatabaseSync(path.join(folder, file), { readOnly: true });
  for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all()) {
    if (!(name in there)) throw new Error(`The table ${name} does not exist there. Open the address once, so that PrismGEO creates its tables.`);
    const columns = db.prepare(`PRAGMA table_info("${name}")`).all();
    work.push({ db, name, columns: columns.map((c) => c.name), pk: columns.filter((c) => c.pk).map((c) => c.name) });
  }
}
work.sort((a, b) => rank(a.name) - rank(b.name));

let written = 0;
let open = 0;
for (const { db, name, columns, pk } of work) {
  const id = (row) => JSON.stringify(pk.map((c) => row[c]));
  const content = (row) => JSON.stringify(columns.map((c) => row[c]));
  const old = new Map((await rowsThere(name)).map((r) => [id(r), r]));
  const send = [];
  let total = 0;
  for (const row of db.prepare(`SELECT * FROM "${name}"`).iterate()) {
    total++;
    const other = old.get(id(row));
    if (!other || content(other) !== content(row)) send.push(row);
    old.delete(id(row));
  }
  const remove = [...old.values()].map((r) => pk.map((c) => r[c]));
  let sent = 0;
  if (!checkOnly) {
    for (let i = 0; i < remove.length && written < maxWrites; i += 500) written += (await call(`import?table=${name}`, { pk, remove: remove.splice(0, 500) })).written;
    while (sent < send.length && written < maxWrites) {
      const rows = [];
      for (let size = 0; sent < send.length && rows.length < 250 && size < 1_000_000; sent++) {
        rows.push(send[sent]);
        size += JSON.stringify(send[sent]).length;
      }
      written += (await call(`import?table=${name}`, { pk, rows })).written;
    }
  }
  const left = send.length - sent + remove.length;
  open += left;
  console.log(`${left ? "…" : "✓"} ${name}: ${total} rows here${sent ? `, ${sent} sent` : ""}${left ? `, ${left} differ` : ", all the same there"}`);
}
console.log(`${written} rows written of ${maxWrites} allowed in this run. ${open ? `${open} rows are still different${checkOnly ? "" : ": run this again tomorrow"}.` : "Everything is the same."}`);
process.exitCode = open ? 1 : 0;
