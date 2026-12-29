/** Shared by copy-data.mjs, pull-data.mjs and standby.mjs: reading and comparing PrismGEO's data here and on Cloudflare. */
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";

export const FILES = ["prismgeo.db", "team.db"];
// Parents before children, so every reference exists when a row arrives
const ORDER = ["brands", "competitors", "prompts", "crawl_batches", "prompt_runs", "citations", "entity_mentions", "reverse_rag_chunks"];
const rank = (n) => (ORDER.includes(n) ? ORDER.indexOf(n) : ORDER.length);

/** Calls the /__data/ API of the PrismGEO at `address`. */
export function client(address, key, timeoutMs = 60_000) {
  const call = async (action, body) => {
    const res = await fetch(new URL(`/__data/${action}`, address), { method: body ? "POST" : "GET", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) throw Object.assign(new Error(`${action.split("?")[0]}: ${res.status} ${(await res.text()).slice(0, 200)}`), { status: res.status, allowanceUsed: res.headers.get("x-prismgeo-allowance") === "used" });
    return res.json();
  };
  call.rows = async (table) => {
    const rows = [];
    for (let after = 0; after !== null; ) {
      const page = await call(`export?table=${table}&after=${after}`);
      rows.push(...page.rows);
      after = page.next;
    }
    return rows;
  };
  return call;
}

/** The tables in `folder`, parents first, with how to name and compare their rows. */
export function tablesIn(folder, options = { readOnly: true }) {
  const work = [];
  const open = [];
  for (const file of FILES) {
    if (!fs.existsSync(path.join(folder, file))) continue;
    const db = new DatabaseSync(path.join(folder, file), options);
    open.push(db);
    for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all()) {
      const info = db.prepare(`PRAGMA table_info("${name}")`).all();
      const columns = info.map((c) => c.name);
      const pk = info.filter((c) => c.pk).map((c) => c.name);
      work.push({ db, file, name, columns, pk, id: (row) => JSON.stringify(pk.map((c) => row[c])), content: (row) => JSON.stringify(columns.map((c) => row[c])), all: () => db.prepare(`SELECT * FROM "${name}"`).all() });
    }
  }
  work.sort((a, b) => rank(a.name) - rank(b.name));
  return Object.assign(work, { close: () => open.forEach((db) => db.close()) });
}

/** A consistent copy of the live databases, taken while PrismGEO goes on working. */
export function snapshot(from, to) {
  fs.mkdirSync(to, { recursive: true, mode: 0o700 });
  for (const file of FILES) {
    if (!fs.existsSync(path.join(from, file))) continue;
    const target = path.join(to, file);
    fs.rmSync(target, { force: true });
    const db = new DatabaseSync(path.join(from, file), { readOnly: true });
    db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
    db.close();
    fs.chmodSync(target, 0o600);
  }
}

/**
 * Sends the rows of `folder` that are new or changed, and removes those that no longer exist here.
 * Compared with `base`, the copy sent last time, when there is one (reads nothing there); otherwise
 * with every row there. Stops at `maxWrites` written rows. Returns { written, open }.
 */
export async function send(call, folder, { base = null, maxWrites = 80_000, checkOnly = false, log = () => {} } = {}) {
  const work = tablesIn(folder);
  const before = base ? tablesIn(base) : null;
  let written = 0;
  let open = 0;
  try {
    const there = before ? null : (await call("tables")).tables;
    for (const { name, pk, id, content, all } of work) {
      const last = before?.find((t) => t.name === name);
      if (before ? !last : !(name in there)) throw new Error(`The table ${name} does not exist there. Open the address once, so that PrismGEO creates its tables.`);
      const old = new Map((last ? last.all() : await call.rows(name)).map((r) => [id(r), r]));
      const changed = [];
      const rows = all();
      for (const row of rows) {
        const other = old.get(id(row));
        if (!other || content(other) !== content(row)) changed.push(row);
        old.delete(id(row));
      }
      const remove = [...old.values()].map((r) => pk.map((c) => r[c]));
      let sent = 0;
      if (!checkOnly) {
        while (remove.length && written < maxWrites) written += (await call(`import?table=${name}`, { pk, remove: remove.splice(0, 500) })).written;
        while (sent < changed.length && written < maxWrites) {
          const part = [];
          for (let size = 0; sent < changed.length && part.length < 250 && size < 1_000_000; sent++) {
            part.push(changed[sent]);
            size += JSON.stringify(changed[sent]).length;
          }
          written += (await call(`import?table=${name}`, { pk, rows: part })).written;
        }
      }
      const left = changed.length - sent + remove.length;
      open += left;
      log(`${left ? "…" : "✓"} ${name}: ${rows.length} rows here${sent ? `, ${sent} sent` : ""}${left ? `, ${left} differ` : ", all the same there"}`);
    }
  } finally {
    work.close();
    before?.close();
  }
  return { written, open };
}

/**
 * Brings what happened there into the live databases in `folder`. `base` is what both sides had when
 * they last agreed, so for every row it is clear who changed it: a change made on one side only is
 * kept, whichever side it was; where both changed a row, the other side's counts, because it was in
 * charge. Without a base nothing is removed. All rows are fetched first, then each database changes in one step or not at all.
 */
export async function merge(call, folder, base) {
  const live = tablesIn(folder, { timeout: 20_000 });
  const last = base ? tablesIn(base) : [];
  const counts = { taken: 0, removed: 0, kept: 0 };
  try {
    const theirs = new Map();
    for (const t of live) theirs.set(t.name, await call.rows(t.name));
    for (const db of new Set(live.map((t) => t.db))) {
      db.exec("PRAGMA foreign_keys = OFF; BEGIN IMMEDIATE");
      try {
        for (const t of live.filter((t) => t.db === db)) {
          const agreed = new Map((last.find((b) => b.name === t.name)?.all() ?? []).map((r) => [t.id(r), t.content(r)]));
          const mine = new Map(t.all().map((r) => [t.id(r), t.content(r)]));
          const put = db.prepare(`INSERT OR REPLACE INTO "${t.name}" (${t.columns.map((c) => `"${c}"`).join(", ")}) VALUES (${t.columns.map(() => "?").join(", ")})`);
          const drop = db.prepare(`DELETE FROM "${t.name}" WHERE ${t.pk.map((c) => `"${c}" = ?`).join(" AND ")}`);
          const seen = new Set();
          for (const row of theirs.get(t.name)) {
            const id = t.id(row);
            seen.add(id);
            const content = t.content(row);
            if (mine.get(id) === content) continue;
            if (agreed.get(id) === content) counts.kept++; // only changed (or removed) here, just before the silence
            else {
              put.run(...t.columns.map((c) => row[c] ?? null));
              counts.taken++;
            }
          }
          for (const id of mine.keys()) {
            if (seen.has(id)) continue;
            if (agreed.has(id)) {
              drop.run(...JSON.parse(id));
              counts.removed++;
            } else counts.kept++;
          }
        }
        // What belongs to something the other side removed goes with it
        for (let broken; (broken = db.prepare("PRAGMA foreign_key_check").all()).length; ) for (const b of broken) db.prepare(`DELETE FROM "${b.table}" WHERE rowid = ?`).run(b.rowid);
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    }
  } finally {
    live.close();
    last.close?.();
  }
  return counts;
}
