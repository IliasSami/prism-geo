import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// A throwaway database with a fictional client; the server is faked and nothing is sent anywhere
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "prismgeo-health-"));
process.env.PRISMGEO_DB_PATH = path.join(dir, "data", "test.db");
process.env.PRISMGEO_LOG_FILE = "off";
const { getRawDb, setSettings } = await import("@prismgeo/db");
const { checkHealth, sendAlert } = await import("../src/health");

const db = getRawDb();
db.prepare("INSERT INTO brands (id, slug, name, domain, aliases_json) VALUES ('b1', 'northwind', 'Northwind', 'northwind.example', '[]')").run();
db.prepare("INSERT INTO prompts (id, brand_id, query_text, intent_type, active) VALUES ('p1', 'b1', 'Question', 'category', 1)").run();

const now = new Date("2026-11-02T15:00:00Z");
const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000).toISOString();
const up = (async () => new Response("{}")) as unknown as typeof fetch;
const check = (over: object = {}) => checkHealth({ url: "http://127.0.0.1:3333", now, fetcher: up, ...over });
let n = 0;
const batch = (at: string, errors: object[] = []) => db.prepare("INSERT INTO crawl_batches (id, brand_id, status, created_at, finished_at, errors_json) VALUES (?, 'b1', 'completed', ?, ?, ?)").run(`h${n++}`, at, at, JSON.stringify(errors));
const answer = (engine: string, at: string) =>
  db.prepare("INSERT INTO prompt_runs (id, batch_id, prompt_id, brand_id, engine, run_index, response_text, capture_method, created_at) VALUES (?, 'h0', 'p1', 'b1', ?, 0, 'x', 'browser', ?)").run(`r${n++}`, engine, at);

beforeEach(() => {
  n = 0;
  for (const t of ["prompt_runs", "crawl_batches", "action_requests"]) db.exec(`DELETE FROM ${t}`);
  setSettings("engine_settings", { mode: "hybrid", perplexity: false, gemini: false });
  setSettings("byok_api_keys", {});
  setSettings("crawler_settings", { scheduleEnabled: true, scheduleHour: 9, scheduleTimeZone: "UTC" });
  setSettings("schedule_state", { lastRunDate: "2026-11-02" });
  batch(hoursAgo(72));
  answer("chatgpt", hoursAgo(5));
  answer("google_aio", hoursAgo(5));
});

test("a working installation has no problems, and engines never set up are not one", async () => {
  assert.deepEqual((await check()).problems, []);
});

test("a server that is down or answers with an error is a problem", async () => {
  const down = (async () => { throw new Error("ECONNREFUSED"); }) as unknown as typeof fetch;
  assert.match((await check({ fetcher: down })).problems.join(), /does not answer/);
  const broken = (async () => new Response("{}", { status: 503 })) as unknown as typeof fetch;
  assert.match((await check({ fetcher: broken })).problems.join(), /HTTP 503/);
});

test("a daily audit that did not run is a problem an hour after its time, not before", async () => {
  setSettings("schedule_state", { lastRunDate: "2026-11-01" });
  assert.match((await check()).problems.join(), /daily audit has not run/);
  assert.deepEqual((await check({ now: new Date("2026-11-02T09:20:00Z") })).problems, []);
  setSettings("crawler_settings", { scheduleEnabled: false });
  assert.deepEqual((await check()).problems, []);
});

test("an engine silent for two days is a problem; a Google page without an Overview is an outcome", async () => {
  db.exec("DELETE FROM prompt_runs");
  answer("chatgpt", hoursAgo(50));
  batch(hoursAgo(5), [{ engine: "google_aio", promptId: "p1", kind: "no_ai_overview", message: "x" }]);
  const { problems } = await check();
  assert.equal(problems.length, 1);
  assert.match(problems[0], /ChatGPT gave no answer for 48 hours/);
});

test("a new client without two days of history is left alone", async () => {
  db.exec("DELETE FROM prompt_runs; DELETE FROM crawl_batches");
  batch(hoursAgo(3));
  assert.deepEqual((await check()).problems, []);
});

test("backups are checked only when their folder is named, by the newest copy", async () => {
  const backups = path.join(dir, "backups");
  fs.mkdirSync(path.join(backups, "2026-11-01"), { recursive: true });
  assert.match((await check({ backupDir: backups })).problems.join(), /No database backup/);
  const file = path.join(backups, "2026-11-01", "prismgeo.db");
  fs.writeFileSync(file, "x");
  fs.utimesSync(file, new Date(hoursAgo(40)), new Date(hoursAgo(40)));
  assert.match((await check({ backupDir: backups })).problems.join(), /40 hours old/);
  fs.utimesSync(file, new Date(hoursAgo(10)), new Date(hoursAgo(10)));
  assert.deepEqual((await check({ backupDir: backups })).problems, []);
});

test("an alert carries the problems and never throws", async () => {
  let body = "";
  const ok = (async (_: string, init: RequestInit) => ((body = String(init.body)), new Response("ok"))) as unknown as typeof fetch;
  assert.equal(await sendAlert("https://chat.example/hook", ["One"], ok), true);
  assert.deepEqual(JSON.parse(body), { text: "PrismGEO needs attention:\n• One" });
  const down = (async () => { throw new Error("no"); }) as unknown as typeof fetch;
  assert.equal(await sendAlert("https://chat.example/hook", ["One"], down), false);
});

test("a standby without contact or without a full copy is reported before audits stop unnoticed", async () => {
  const file = path.join(dir, "state.json");
  process.env.PRISMGEO_STANDBY_FILE = file;
  const problems = async (state: object) => {
    fs.writeFileSync(file, JSON.stringify(state));
    return (await check()).problems.join(" ");
  };
  const at = (h: number) => now.getTime() - h * 3_600_000;
  try {
    assert.equal(await problems({ main: "computer", checkedAt: at(0.2), syncedAt: at(0.2) }), "");
    assert.match(await problems({ main: "computer", checkedAt: at(3), syncedAt: at(3) }), /for 3 hours.*stop here after 5 hours/);
    assert.match(await problems({ main: "computer", checkedAt: at(7), syncedAt: at(7) }), /do not run here now/);
    assert.match(await problems({ main: "computer", checkedAt: at(0.2), syncedAt: at(40) }), /no complete copy/);
  } finally {
    delete process.env.PRISMGEO_STANDBY_FILE;
  }
});
