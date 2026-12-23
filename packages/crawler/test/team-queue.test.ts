import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { CrawlBatchOptions } from "../src/queue/crawler-orchestrator";

// A throwaway database with fictional clients; `execute` is faked, so no engine is ever reached
process.env.PRISMGEO_DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "prismgeo-teamqueue-")), "data", "test.db");
process.env.PRISMGEO_LOG_FILE = "off";
const { getRawDb, setSettings, createRequest, getRequest, listRequests, moveRequest, getTeamDb } = await import("@prismgeo/db");
const { runTeamQueue, dropAnswered, dropRequested, spareRoom } = await import("../src/queue/team-queue");
const { dailyAuditState, dailyAuditNeed } = await import("../src/queue/scheduler");

const sqlite = getRawDb();
sqlite.prepare("INSERT INTO brands (id, slug, name, domain, aliases_json) VALUES ('b1', 'northwind', 'Northwind', 'northwind.example', '[]')").run();
const ids = Array.from({ length: 40 }, (_, i) => `p${i}`);
for (const id of ids) sqlite.prepare("INSERT INTO prompts (id, brand_id, query_text, intent_type, active) VALUES (?, 'b1', ?, 'category', 1)").run(id, `Question ${id}`);

const noon = Date.parse("2026-11-02T12:00:00Z");
let calls: CrawlBatchOptions[] = [];
let n = 0;
const answer = (engine: string, prompt: string, at: number, batch = "old") =>
  sqlite
    .prepare("INSERT INTO prompt_runs (id, batch_id, prompt_id, brand_id, engine, run_index, response_text, capture_method, created_at) VALUES (?, ?, ?, 'b1', ?, 0, 'x', 'browser', ?)")
    .run(`r${n++}`, batch, prompt, engine, new Date(at).toISOString());
/** Answers what `answers` says, and records `errors` for the rest. */
const fake =
  (answers: (engine: string, id: string) => boolean, kind = "budget_reached", at = noon) =>
  async (o: CrawlBatchOptions) => {
    calls.push(o);
    const batch = `batch${n++}`;
    sqlite.prepare("INSERT INTO crawl_batches (id, brand_id, status, created_at, finished_at, errors_json) VALUES (?, 'b1', 'completed', ?, ?, '[]')").run(batch, new Date(at).toISOString(), new Date(at).toISOString());
    o.onStarted?.(batch);
    const errors: object[] = [];
    for (const [engine, list] of Object.entries(o.promptIdsByEngine ?? {})) for (const id of list!) answers(engine, id) ? answer(engine, id, at, batch) : errors.push({ engine, promptId: id, kind, message: "x" });
    sqlite.prepare("UPDATE crawl_batches SET errors_json = ? WHERE id = ?").run(JSON.stringify(errors), batch);
    return batch;
  };
const ask = (plan: Record<string, string[]>, over: object = {}, approved = true) => {
  const r = createRequest({ brandId: "b1", kind: "audit", payload: { plan, total: Object.values(plan).flat().length, answered: 0, repeat: false, ...over }, createdBy: "ada@northwind.test", createdName: "Ada", approved });
  getTeamDb().prepare("UPDATE requests SET created_at = ?, decided_at = ? WHERE id = ?").run(new Date(noon).toISOString(), approved ? new Date(noon).toISOString() : null, r.id);
  return r;
};
const audit = (id: string) => getRequest(id) as unknown as { status: string; note: string | null; payload: { plan: Record<string, string[]>; answered: number; waiting?: string } };

beforeEach(() => {
  calls = [];
  for (const t of ["prompt_runs", "crawl_batches"]) sqlite.exec(`DELETE FROM ${t}`);
  sqlite.prepare("INSERT INTO crawl_batches (id, brand_id, status, created_at, finished_at) VALUES ('old', 'b1', 'completed', '2026-10-01T00:00:00Z', '2026-10-01T00:00:00Z')").run();
  getTeamDb().exec("DELETE FROM requests");
  setSettings("engine_settings", { mode: "stealth" });
  setSettings("crawler_settings", {});
  setSettings("schedule_state", {});
});

test("an approved audit runs once, a request without approval never does", async () => {
  const open = ask({ gemini: ["p1"] }, {}, false);
  await runTeamQueue(noon, fake(() => true));
  assert.equal(calls.length, 0);
  assert.equal(audit(open.id).status, "open");
  const r = ask({ gemini: ["p2", "p3"] });
  await runTeamQueue(noon, fake(() => true));
  assert.deepEqual(calls[0].promptIdsByEngine, { gemini: ["p2", "p3"] });
  assert.deepEqual([audit(r.id).status, audit(r.id).payload.answered], ["done", 2]);
  await runTeamQueue(noon, fake(() => true));
  assert.equal(calls.length, 1);
});

test("questions answered in the last day are left out, unless the request says to repeat them", async () => {
  answer("gemini", "p1", noon - 3_600_000);
  answer("gemini", "p2", noon - 30 * 3_600_000);
  answer("chatgpt", "p3", noon - 3_600_000);
  ask({ gemini: ["p1", "p2", "p3"] });
  await runTeamQueue(noon, fake(() => true));
  assert.deepEqual(calls[0].promptIdsByEngine, { gemini: ["p2", "p3"] });
  ask({ gemini: ["p1"] }, { repeat: true });
  await runTeamQueue(noon, fake(() => true));
  assert.deepEqual(calls[1].promptIdsByEngine, { gemini: ["p1"] });
});

test("what an engine did not get to is asked later; what failed for good is not", async () => {
  const r = ask({ gemini: ["p1", "p2"], chatgpt: ["p1"] });
  await runTeamQueue(noon, fake((e, id) => e === "gemini" && id === "p1"));
  assert.equal(audit(r.id).status, "queued");
  assert.deepEqual(audit(r.id).payload.plan, { gemini: ["p2"], chatgpt: ["p1"] });
  await runTeamQueue(noon, fake(() => false, "no_answer"));
  assert.deepEqual([audit(r.id).status, audit(r.id).payload.answered], ["done", 1]);
});

test("a slice without any answer is not repeated every minute", async () => {
  const r = ask({ gemini: ["p1"] });
  await runTeamQueue(noon, fake(() => false));
  await runTeamQueue(noon + 60_000, fake(() => true));
  assert.equal(calls.length, 1);
  assert.match(audit(r.id).payload.waiting ?? "", /got no answer/);
  await runTeamQueue(noon + 61 * 60_000, fake(() => true));
  assert.equal(audit(r.id).status, "done");
});

test("an audit stopped by hand is not taken up again", async () => {
  const r = ask({ gemini: ["p1", "p2"] });
  await runTeamQueue(noon, fake((_, id) => id === "p1", "stopped"));
  assert.equal(audit(r.id).status, "cancelled");
});

test("nothing starts next to a running audit, nor just before or during the daily one", async () => {
  const r = ask({ gemini: ["p1"] });
  sqlite.prepare("INSERT INTO crawl_batches (id, brand_id, status, created_at, heartbeat_at) VALUES ('busy', 'b1', 'running', ?, ?)").run(new Date().toISOString(), new Date().toISOString());
  await runTeamQueue(noon, fake(() => true));
  assert.equal(audit(r.id).payload.waiting, "Another audit is running");
  sqlite.exec("DELETE FROM crawl_batches");
  setSettings("crawler_settings", { scheduleEnabled: true, scheduleHour: 12, scheduleTimeZone: "UTC", schedulePromptsPerDay: 5 });
  for (const at of [noon - 30 * 60_000, noon]) {
    await runTeamQueue(at, fake(() => true));
    assert.equal(calls.length, 0);
    assert.equal(audit(r.id).payload.waiting, "The daily audit goes first");
  }
  setSettings("schedule_state", { lastRunDate: "2026-11-02" });
  await runTeamQueue(noon, fake(() => true));
  assert.equal(calls.length, 1);
});

test("the day's state around the scheduled hour, also at midnight", () => {
  const at = (iso: string) => dailyAuditState(new Date(iso));
  assert.equal(at("2026-11-02T12:00:00Z"), "off");
  setSettings("crawler_settings", { scheduleEnabled: true, scheduleHour: 9, scheduleTimeZone: "UTC" });
  assert.deepEqual([at("2026-11-02T07:59:00Z"), at("2026-11-02T08:00:00Z"), at("2026-11-02T09:00:00Z")], ["later", "soon", "due"]);
  setSettings("schedule_state", { lastRunDate: "2026-11-02" });
  assert.deepEqual([at("2026-11-02T13:00:00Z"), at("2026-11-03T08:30:00Z")], ["done", "soon"]);
  setSettings("crawler_settings", { scheduleEnabled: true, scheduleHour: 0, scheduleTimeZone: "UTC" });
  assert.equal(at("2026-11-02T23:10:00Z"), "soon");
});

test("the next daily audit's share of the free budget is kept back", () => {
  setSettings("crawler_settings", { scheduleEnabled: true, scheduleHour: 9, scheduleTimeZone: "UTC", schedulePromptsPerDay: 30 });
  setSettings("schedule_state", { lastRunDate: "2026-11-02" });
  assert.equal(dailyAuditNeed(), 30);
  // Logged-out Gemini: 50 a day. Nothing asked yet: 30 for the daily audit, 10 in reserve
  assert.equal(spareRoom("gemini", "b1", noon).room, 10);
  for (const id of ids.slice(0, 30)) answer("gemini", id, noon - 3_600_000);
  assert.equal(spareRoom("gemini", "b1", noon).room, 10, "the daily audit's own questions are already counted");
  for (const id of ids.slice(30)) answer("gemini", id, noon - 3_600_000);
  const none = spareRoom("gemini", "b1", noon);
  assert.equal(none.room, 0);
  assert.match(none.waiting!, /kept for the daily audit/);
  setSettings("schedule_state", { lastRunDate: "2026-11-02", followUps: { b1: { date: "2026-11-02", engines: ["chatgpt"], next: "x", count: 0 } } });
  assert.match(spareRoom("chatgpt", "b1", noon).waiting!, /still needs it today/);
});

test("an audit left running by a stopped process goes on with what was not asked", async () => {
  const r = ask({ gemini: ["p1", "p2"] });
  sqlite.prepare("INSERT INTO crawl_batches (id, brand_id, status, created_at, finished_at, errors_json) VALUES ('cut', 'b1', 'failed', ?, ?, '[]')").run(new Date(noon).toISOString(), new Date(noon).toISOString());
  answer("gemini", "p1", noon, "cut");
  moveRequest(r.id, ["queued"], { status: "running", batchId: "cut" });
  await runTeamQueue(noon + 1000, fake(() => true, "x", noon + 1000));
  assert.deepEqual(calls[0].promptIdsByEngine, { gemini: ["p2"] });
  assert.deepEqual([audit(r.id).status, audit(r.id).payload.answered], ["done", 2]);
});

test("after a week without room the request is closed and says why", async () => {
  setSettings("engine_settings", { mode: "stealth", gemini: false });
  const r = ask({ gemini: ["p1"] });
  await runTeamQueue(noon, fake(() => true));
  assert.match(audit(r.id).payload.waiting!, /switched off/);
  await runTeamQueue(noon + 8 * 86_400_000, fake(() => true));
  assert.equal(audit(r.id).status, "failed");
  assert.match(audit(r.id).note!, /switched off/);
  assert.equal(calls.length, 0);
});

test("two requests never hold the same question for the same engine", () => {
  const first = ask({ gemini: ["p1", "p2"] }, {}, false);
  const { plan, others } = dropRequested("b1", { gemini: ["p2", "p3"], chatgpt: ["p1"] });
  assert.deepEqual(plan, { gemini: ["p3"], chatgpt: ["p1"] });
  assert.deepEqual(others.map((o) => o.id), [first.id]);
  sqlite.prepare("UPDATE prompts SET active = 0 WHERE id = 'p3'").run();
  assert.deepEqual(dropAnswered("b1", plan, null), { plan: { chatgpt: ["p1"] }, dropped: 1 });
  sqlite.prepare("UPDATE prompts SET active = 1 WHERE id = 'p3'").run();
  assert.equal(listRequests({ brandId: "b1" }).length, 1);
});
