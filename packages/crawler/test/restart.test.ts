import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.PRISMGEO_DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "prismgeo-restart-")), "test.db");

test("a restart inside the same process closes the audit that was running", async () => {
  const { getRawDb, nowIso } = await import("@prismgeo/db");
  const orchestrator = await import("../src/queue/crawler-orchestrator");
  await import("../src/queue/scheduler");
  const g = globalThis as unknown as { __prismActiveBatches: Set<string>; __prismOnRestart: Array<() => void> };
  const db = getRawDb();
  const now = nowIso();
  db.prepare("INSERT INTO brands (id, slug, name, domain, aliases_json, value_props_json, created_at, updated_at) VALUES ('b', 'b', 'Northwind', 'northwind.example', '[]', '[]', ?, ?)").run(now, now);
  const before = orchestrator.PROCESS_OWNER;
  db.prepare("INSERT INTO crawl_batches (id, brand_id, status, sample_size, total_runs, owner, heartbeat_at, created_at) VALUES ('x', 'b', 'running', 1, 5, ?, ?, ?)").run(before, now, now);
  g.__prismActiveBatches.add("x");
  assert.equal(orchestrator.closeStaleBatches(), 0, "a live audit is left alone");
  for (const forget of g.__prismOnRestart) forget();
  assert.notEqual(orchestrator.PROCESS_OWNER, before);
  assert.equal((db.prepare("SELECT status FROM crawl_batches WHERE id = 'x'").get() as { status: string }).status, "failed");
});
