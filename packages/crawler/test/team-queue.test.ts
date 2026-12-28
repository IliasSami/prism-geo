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
const { runTeamQueue, yieldTeamAudit, dropAnswered, dropRequested, spareRoom } = await import("../src/queue/team-queue");
const { dailyAuditState, dailyAuditNeed, runScheduledAuditsIfDue } = await import("../src/queue/scheduler");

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
  // Logged-out Gemini: 50 a day. Nothing asked yet: 30 for the daily audit, 5 in reserve
  assert.equal(spareRoom("gemini", "b1", noon).room, 15);
  // What the team asked does not count as the daily audit's share: it cannot use it up bit by bit
  for (const id of ids.slice(0, 15)) answer("gemini", id, noon - 3_600_000);
  assert.equal(spareRoom("gemini", "b1", noon).room, 0);
  sqlite.exec("DELETE FROM prompt_runs");
  sqlite.prepare("INSERT INTO crawl_batches (id, brand_id, status, created_at, finished_at) VALUES ('daily', 'b1', 'completed', ?, ?)").run(new Date(noon).toISOString(), new Date(noon).toISOString());
  setSettings("schedule_state", { lastRunDate: "2026-11-02", batches: [{ id: "daily", at: new Date(noon - 3_600_000).toISOString() }] });
  for (const id of ids.slice(0, 30)) answer("gemini", id, noon - 3_600_000, "daily");
  assert.equal(spareRoom("gemini", "b1", noon).room, 15, "the daily audit's own questions are already counted");
  for (const id of [...ids.slice(30), ...ids.slice(0, 5)]) answer("gemini", id, noon - 3_600_000);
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

/** A slice that runs until the returned function ends it. */
function held(kind = "stopped", begin = true) {
  let end!: () => void;
  let start!: () => void;
  const gate = new Promise<void>((r) => (end = r));
  const begun = new Promise<void>((r) => (start = r));
  const execute = async (o: CrawlBatchOptions) => {
    if (!begin) await begun;
    const id = await fake(() => false, kind)(o);
    await gate;
    return id;
  };
  return { execute, end, start };
}

test("an allowance of keys is kept for the daily audit until it has run that day (UTC)", () => {
  setSettings("engine_settings", { mode: "byok", ...Object.fromEntries(["chatgpt", "perplexity", "gemini", "copilot", "google_aio"].map((e) => [e, false])) });
  setSettings("byok_api_keys", { dataforseo: "a:b" });
  setSettings("crawler_settings", { scheduleEnabled: true, scheduleHour: 9, scheduleTimeZone: "UTC", schedulePromptsPerDay: 15, paidDailyLimitUsd: 0.2 });
  const before = spareRoom("google_ai_mode", "b1", noon).room;
  setSettings("schedule_state", { lastRunDate: "2026-11-02", batches: [{ id: "daily", at: "2026-11-02T09:00:00.000Z" }] });
  const after = spareRoom("google_ai_mode", "b1", noon).room;
  assert.ok(after > 0);
  assert.equal(after - before, 15);
  // The next UTC day has a new allowance, which the daily audit has not used yet
  assert.equal(spareRoom("google_ai_mode", "b1", noon + 13 * 3_600_000).room, before);
  setSettings("byok_api_keys", {});
});

test("the team's audit makes way an hour before the daily one, and goes on afterwards", async () => {
  setSettings("crawler_settings", { scheduleEnabled: true, scheduleHour: 13, scheduleTimeZone: "UTC", schedulePromptsPerDay: 1 });
  const r = ask({ gemini: ["p1", "p2"] });
  const slice = held();
  const running = runTeamQueue(noon - 3_600_000, slice.execute);
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(audit(r.id).status, "running");
  await runTeamQueue(noon - 1_800_000);
  assert.equal((audit(r.id).payload as { yielded?: boolean }).yielded, undefined);
  await runTeamQueue(noon + 60_000);
  assert.equal((audit(r.id).payload as { yielded?: boolean }).yielded, true);
  // Even when it is still not finished at the hour, the daily audit does not start next to it
  const batches = () => (sqlite.prepare("SELECT COUNT(*) AS n FROM crawl_batches").get() as { n: number }).n;
  const had = batches();
  await runScheduledAuditsIfDue(new Date(noon + 3_660_000));
  assert.equal(batches(), had);
  slice.end();
  await running;
  assert.deepEqual([audit(r.id).status, audit(r.id).payload.plan], ["queued", { gemini: ["p1", "p2"] }]);
});

test("follow-ups of any client go before the team's audits", async () => {
  setSettings("crawler_settings", { scheduleEnabled: true, scheduleHour: 9, scheduleTimeZone: "UTC", schedulePromptsPerDay: 1 });
  const state = (minutes: number) => setSettings("schedule_state", { lastRunDate: "2026-11-02", followUps: { b2: { date: "2026-11-02", engines: ["chatgpt"], next: new Date(noon + minutes * 60_000).toISOString(), count: 0 } } });
  ask({ gemini: ["p1"], chatgpt: ["p1"] });
  state(30);
  await runTeamQueue(noon, fake(() => true));
  assert.equal(calls.length, 0);
  state(90);
  await runTeamQueue(noon, fake(() => true));
  assert.deepEqual(calls[0].promptIdsByEngine, { gemini: ["p1"] }, "ChatGPT is kept for the other client's follow-up");
});

test("stopped for the daily audit, then restarted: the request goes on", async () => {
  const r = ask({ gemini: ["p1"] });
  sqlite.prepare("INSERT INTO crawl_batches (id, brand_id, status, created_at, finished_at, errors_json) VALUES ('cut2', 'b1', 'failed', ?, ?, ?)").run(new Date(noon).toISOString(), new Date(noon).toISOString(), JSON.stringify([{ engine: "gemini", promptId: "p1", kind: "stopped", message: "x" }]));
  moveRequest(r.id, ["queued"], { status: "running", batchId: "cut2", payload: { ...(getRequest(r.id)!.payload as object), yielded: true } as never });
  await runTeamQueue(noon, fake(() => true));
  assert.equal(audit(r.id).status, "queued");
});

test("cancelled while it was starting: the audit is asked to stop", async () => {
  const { CrawlerOrchestrator } = await import("../src/queue/crawler-orchestrator");
  const real = CrawlerOrchestrator.requestStop;
  const stopped: string[] = [];
  CrawlerOrchestrator.requestStop = (id: string) => (stopped.push(id), true);
  try {
    const r = ask({ gemini: ["p1"] });
    const slice = held("stopped", false);
    const running = runTeamQueue(noon, slice.execute);
    moveRequest(r.id, ["running"], { status: "cancelled" });
    slice.start();
    slice.end();
    await running;
    assert.equal(stopped.length, 1);
    assert.equal(audit(r.id).status, "cancelled");
    assert.equal(yieldTeamAudit(), false);
  } finally {
    CrawlerOrchestrator.requestStop = real;
  }
});

test("a request that keeps getting answers is not given up; questions held for a person stay in it", async () => {
  const r = ask({ gemini: ["p1", "p2", "p3"] });
  const day = 86_400_000;
  await runTeamQueue(noon + 6 * day, fake((_, id) => id === "p1", "waiting_for_person", noon + 6 * day));
  assert.deepEqual(audit(r.id).payload.plan, { gemini: ["p2", "p3"] });
  await runTeamQueue(noon + 10 * day, fake((_, id) => id === "p2", "waiting_for_person", noon + 10 * day));
  assert.equal(audit(r.id).status, "queued");
  await runTeamQueue(noon + 18 * day, fake(() => true));
  assert.equal(audit(r.id).status, "failed");
});

test("yesterday's follow-up after midnight UTC does not release today's allowance; a large one is shared all day", () => {
  setSettings("engine_settings", { mode: "byok", ...Object.fromEntries(["perplexity", "gemini", "copilot", "google_aio", "google_ai_mode"].map((e) => [e, false])) });
  setSettings("byok_api_keys", { dataforseo: "a:b" });
  const settings = { scheduleEnabled: true, scheduleHour: 23, scheduleTimeZone: "UTC", schedulePromptsPerDay: 40 };
  setSettings("crawler_settings", { ...settings, paidDailyLimitUsd: 0.1 });
  setSettings("schedule_state", { lastRunDate: "2026-11-01", batches: [{ id: "f", at: "2026-11-02T01:00:00.000Z", followUp: true }] });
  assert.equal(spareRoom("chatgpt", "b1", noon).room, 0);
  setSettings("crawler_settings", { ...settings, paidDailyLimitUsd: 100 });
  assert.equal(spareRoom("chatgpt", "b1", noon).room, 50);
  setSettings("byok_api_keys", {});
});

test("made way once, stopped by hand later: it stays stopped", async () => {
  const { BatchRunningError } = await import("../src/queue/crawler-orchestrator");
  const r = ask({ gemini: ["p1"] });
  await runTeamQueue(noon, async () => {
    yieldTeamAudit();
    throw new BatchRunningError("busy");
  });
  assert.equal(audit(r.id).status, "queued");
  await runTeamQueue(noon, fake(() => false, "stopped"));
  assert.equal(audit(r.id).status, "cancelled");
});

test("a follow-up starts no audit while the allowances are used, and asks only engines with room", async () => {
  const { CrawlerOrchestrator } = await import("../src/queue/crawler-orchestrator");
  const real = CrawlerOrchestrator.executeBatch;
  CrawlerOrchestrator.executeBatch = fake(() => true) as typeof real;
  const left = () => (sqlite.prepare("SELECT value_json FROM system_settings WHERE key = 'schedule_state'").get() as { value_json: string }).value_json;
  const due = (count: number) => setSettings("schedule_state", { lastRunDate: "2026-11-02", followUps: { b1: { date: "2026-11-02", engines: ["perplexity", "chatgpt"], next: new Date(noon - 1000).toISOString(), count, since: "2026-11-02T09:00:00.000Z", targets: { perplexity: ["p1", "p2"], chatgpt: ["p1", "p2"] } } } });
  const settings = { scheduleEnabled: true, scheduleHour: 9, scheduleTimeZone: "UTC", schedulePromptsPerDay: 2 };
  try {
    setSettings("engine_settings", { mode: "byok" }); // no free browser to carry on with
    setSettings("byok_api_keys", { dataforseo: "a:b" });
    setSettings("crawler_settings", { ...settings, paidDailyLimitUsd: 0 });
    due(0);
    await runScheduledAuditsIfDue(new Date(noon));
    assert.equal(calls.length, 0);
    const f = JSON.parse(left()).followUps.b1;
    assert.deepEqual([f.engines.sort(), f.count, f.next], [["chatgpt", "perplexity"], 1, new Date(noon + 2 * 3_600_000).toISOString()]);
    due(3);
    await runScheduledAuditsIfDue(new Date(noon));
    assert.deepEqual([calls.length, JSON.parse(left()).followUps], [0, {}], "the last one of the day ends it");

    setSettings("crawler_settings", { ...settings, paidDailyLimitUsd: 100 });
    setSettings("engine_settings", { mode: "hybrid", keysFirst: ["chatgpt"], browserOnly: ["perplexity"] });
    setSettings("browser_blocks", { perplexity: { blocks: 1, lastBlockAt: new Date(noon).toISOString(), until: new Date(noon + 6 * 3_600_000).toISOString(), reason: "x" } });
    due(0);
    await runScheduledAuditsIfDue(new Date(noon));
    assert.deepEqual(calls.map((c) => c.engines), [["chatgpt"]]);
    assert.deepEqual(JSON.parse(left()).followUps.b1.engines, ["perplexity"], "the one without room waits for the next follow-up");

    // Room for some of its questions, all of them answered: the others are still asked later today
    setSettings("browser_blocks", {});
    const many = Array.from({ length: 40 }, (_, i) => `many${i}`);
    for (const id of many) sqlite.prepare("INSERT INTO prompts (id, brand_id, query_text, intent_type, active) VALUES (?, 'b1', ?, 'category', 1)").run(id, id);
    setSettings("schedule_state", { lastRunDate: "2026-11-02", followUps: { b1: { date: "2026-11-02", engines: ["perplexity"], next: new Date(noon - 1000).toISOString(), count: 0, since: "2026-11-02T09:00:00.000Z", targets: { perplexity: many } } } });
    await runScheduledAuditsIfDue(new Date(noon));
    const asked = calls.at(-1)!.promptIdsByEngine!.perplexity!.length;
    assert.ok(asked > 0 && asked < many.length, `asked ${asked}`);
    assert.deepEqual(JSON.parse(left()).followUps.b1?.engines, ["perplexity"], "an engine with room for only a part stays on the list");
  } finally {
    CrawlerOrchestrator.executeBatch = real;
    sqlite.exec("DELETE FROM prompt_runs WHERE prompt_id LIKE 'many%'; DELETE FROM prompts WHERE id LIKE 'many%'");
    setSettings("byok_api_keys", {});
    setSettings("browser_blocks", {});
  }
});

test("follow-ups ask only the day's questions still without a result; a browser-only engine is asked what its free budget allows", async () => {
  const { CrawlerOrchestrator } = await import("../src/queue/crawler-orchestrator");
  const { missedPromptIds } = await import("../src/queue/scheduler");
  const real = CrawlerOrchestrator.executeBatch;
  const asked: Array<Record<string, string[]>> = [];
  let failed = "";
  const since = "2030-12-01T09:00:00.000Z";
  const state = () => JSON.parse((sqlite.prepare("SELECT value_json FROM system_settings WHERE key = 'schedule_state'").get() as { value_json: string }).value_json);
  CrawlerOrchestrator.executeBatch = (async (o: { promptIdsByEngine: Record<string, string[]>; onStarted?: (id: string) => void }) => {
    const id = `day${asked.length}`;
    asked.push(o.promptIdsByEngine);
    // The provider fails on chatgpt's first question; everything else is answered
    failed ||= o.promptIdsByEngine.chatgpt[0];
    sqlite.prepare("INSERT INTO crawl_batches (id, brand_id, status, created_at, errors_json) VALUES (?, 'b1', 'completed', ?, ?)").run(id, since, JSON.stringify(asked.length === 1 ? [{ engine: "chatgpt", promptId: failed, kind: "error", message: "Internal SE Server Error" }] : []));
    for (const [engine, ids] of Object.entries(o.promptIdsByEngine))
      for (const p of ids) if (!(asked.length === 1 && engine === "chatgpt" && p === failed)) sqlite.prepare("INSERT INTO prompt_runs (id, brand_id, batch_id, prompt_id, engine, run_index, response_text, capture_method, created_at) VALUES (?, 'b1', ?, ?, ?, 0, 'x', 'browser', ?)").run(`${id}-${engine}-${p}`, id, p, engine, since);
    o.onStarted?.(id);
    return id;
  }) as unknown as typeof real;
  try {
    setSettings("browser_blocks", {});
    setSettings("engine_settings", { mode: "hybrid", keysFirst: ["chatgpt"], browserOnly: ["perplexity"], gemini: false, copilot: false, google_aio: false, google_ai_mode: false });
    setSettings("byok_api_keys", { dataforseo: "a:b" });
    setSettings("crawler_settings", { scheduleEnabled: true, scheduleHour: 9, scheduleTimeZone: "UTC", schedulePromptsPerDay: 2, paidDailyLimitUsd: 100 });
    setSettings("schedule_state", {});
    await runScheduledAuditsIfDue(new Date(since));
    assert.deepEqual(Object.keys(asked[0]).sort(), ["chatgpt", "perplexity"]);
    assert.deepEqual(state().followUps.b1.engines, ["chatgpt"], "a provider failure is followed up; an engine that answered everything is not");
    await runScheduledAuditsIfDue(new Date(Date.parse(since) + 2 * 3_600_000 + 1000));
    assert.deepEqual(asked[1], { chatgpt: [failed] }, "only the missing question");
    assert.deepEqual(state().followUps, {}, "nothing is left to ask today");
    assert.deepEqual(missedPromptIds("b1", { chatgpt: [failed], gemini: [failed] }, since), { gemini: [failed] });
  } finally {
    CrawlerOrchestrator.executeBatch = real;
    setSettings("byok_api_keys", {});
    setSettings("schedule_state", {});
  }
});

test("a daily audit cut off by a restart carries on the same day with only its open questions", async () => {
  const { CrawlerOrchestrator } = await import("../src/queue/crawler-orchestrator");
  const real = CrawlerOrchestrator.executeBatch;
  const state = () => JSON.parse((sqlite.prepare("SELECT value_json FROM system_settings WHERE key = 'schedule_state'").get() as { value_json: string }).value_json);
  const start = Date.parse("2030-12-02T09:00:00.000Z");
  const at = (minutes: number) => new Date(start + minutes * 60_000);
  /** Answers only the first question of each slice, then ends the way `how` says. */
  const cut = (how: "stops" | "throws") => (async (o: CrawlBatchOptions) => {
    calls.push(o);
    const id = `cut${n++}`;
    sqlite.prepare("INSERT INTO crawl_batches (id, brand_id, status, created_at, errors_json) VALUES (?, 'b1', 'failed', ?, '[]')").run(id, at(0).toISOString());
    o.onStarted?.(id);
    answer("chatgpt", o.promptIdsByEngine!.chatgpt![0], start + 1000, id);
    if (how === "throws") throw new Error("disk full");
    atStop = state(); // what a process that dies here leaves behind
    return id;
  }) as unknown as typeof real;
  let atStop: Record<string, unknown> = {};
  try {
    setSettings("engine_settings", { mode: "hybrid", keysFirst: ["chatgpt"], gemini: false, copilot: false, perplexity: false, google_aio: false, google_ai_mode: false });
    setSettings("byok_api_keys", { dataforseo: "a:b" });
    setSettings("crawler_settings", { scheduleEnabled: true, scheduleHour: 9, scheduleTimeZone: "UTC", schedulePromptsPerDay: 4, paidDailyLimitUsd: 100 });

    CrawlerOrchestrator.executeBatch = cut("stops");
    await runScheduledAuditsIfDue(at(0));
    const planned = calls[0].promptIdsByEngine!.chatgpt!;
    assert.equal(planned.length, 4);

    // Restarted 10 minutes later: the open three are asked at once, the answered one is not
    setSettings("schedule_state", atStop);
    await runScheduledAuditsIfDue(at(10));
    assert.deepEqual(calls[1].promptIdsByEngine, { chatgpt: planned.slice(1) });
    assert.equal(calls.length, 2, "no second daily audit");

    // A slice that stops PrismGEO every time ends after the day's follow-ups
    for (let i = 0; i < 8; i++) {
      setSettings("schedule_state", atStop);
      await runScheduledAuditsIfDue(at(20 + i));
    }
    assert.ok(calls.length <= 5, `${calls.length} slices`);

    // The next day starts its own audit and does not carry the old one over
    calls = [];
    setSettings("schedule_state", atStop);
    CrawlerOrchestrator.executeBatch = fake(() => true, "error", start + 86_400_000) as typeof real;
    await runScheduledAuditsIfDue(at(24 * 60));
    assert.deepEqual([calls.length, calls[0].promptIdsByEngine!.chatgpt!.length], [1, 4]);
    assert.equal(state().followUps.b1, undefined, "nothing left open after a complete audit");

    // An audit that fails after it started is followed up after the usual gap, not every minute
    calls = [];
    setSettings("schedule_state", {});
    sqlite.exec("DELETE FROM prompt_runs");
    CrawlerOrchestrator.executeBatch = cut("throws");
    await runScheduledAuditsIfDue(at(0));
    await runScheduledAuditsIfDue(at(1));
    assert.equal(calls.length, 1);
    assert.equal(state().followUps.b1.next, at(120).toISOString());
  } finally {
    CrawlerOrchestrator.executeBatch = real;
    setSettings("byok_api_keys", {});
    setSettings("schedule_state", {});
  }
});
