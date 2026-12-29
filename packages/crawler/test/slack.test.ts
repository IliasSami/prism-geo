import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// A throwaway database with a fictional client; Slack is faked and nothing is sent anywhere
process.env.PRISMGEO_DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "prismgeo-slack-")), "data", "test.db");
process.env.PRISMGEO_LOG_FILE = "off";
const { getRawDb, getSettings, setSettings } = await import("@prismgeo/db");
const { connectSlack, dailySummary, disconnectSlack, isSlackWebhook, postToSlack, runSlack, slackSettings, slackState, switchSlack, testSlack } = await import("../src/slack");
const { slackCheckSoon } = await import("../src/engines/notify");

const HOOK = ["https://hooks.slack.com/services", "T00000000", "B00000000", "XXXXXXXXXXXXXXXXXXXXXXXX"].join("/");
const db = getRawDb();
db.prepare("INSERT INTO brands (id, slug, name, domain, aliases_json) VALUES ('b1', 'northwind', 'Northwind <!channel>', 'northwind.example', '[\"Northwind\"]')").run();
for (const [id, text] of [["p1", "Best tea shop?"], ["p2", "Is Northwind good?"]]) db.prepare("INSERT INTO prompts (id, brand_id, query_text, intent_type, active) VALUES (?, 'b1', ?, 'category', 1)").run(id, text);
db.prepare("INSERT INTO crawl_batches (id, brand_id, status, created_at, finished_at, errors_json) VALUES ('h0', 'b1', 'completed', '2026-10-30T10:00:00Z', '2026-10-30T10:00:00Z', '[]')").run();

const now = new Date("2026-11-02T15:00:00Z");
const later = (hours: number) => new Date(now.getTime() + hours * 3_600_000);
let sent: string[] = [];
const slack = (status = 200, body = "ok") =>
  (async (url: string, init: RequestInit) => {
    assert.equal(url, HOOK);
    if (status === 200) sent.push(JSON.parse(String(init.body)).text);
    return new Response(body, { status });
  }) as unknown as typeof fetch;
let n = 0;
const answer = (prompt: string, engine: string, at: string, named: boolean, flags = "{}") => {
  const id = `r${n++}`;
  db.prepare("INSERT INTO prompt_runs (id, batch_id, prompt_id, brand_id, engine, run_index, response_text, capture_method, flags_json, created_at) VALUES (?, 'h0', ?, 'b1', ?, 0, 'x', 'browser', ?, ?)").run(id, prompt, engine, flags, at);
  if (named) db.prepare("INSERT INTO entity_mentions (id, brand_id, run_id, entity_name, is_target_brand) VALUES (?, 'b1', ?, 'Northwind', 1)").run(`m${id}`, id);
};
/** ChatGPT and Google AI Overviews are on; only ChatGPT answered, so there is one problem. */
beforeEach(() => {
  sent = [];
  delete process.env.PRISMGEO_NO_NOTIFY;
  db.exec("DELETE FROM entity_mentions; DELETE FROM prompt_runs");
  setSettings("engine_settings", { mode: "hybrid", perplexity: false, gemini: false });
  setSettings("crawler_settings", { scheduleEnabled: true, scheduleHour: 9, scheduleTimeZone: "UTC" });
  setSettings("schedule_state", { lastRunDate: "2026-11-02" });
  setSettings("slack_settings", {});
  setSettings("slack_state", {});
  slackCheckSoon();
  answer("p1", "chatgpt", "2026-11-02T10:00:00Z", true);
});

test("only Slack's own webhook addresses are accepted", async () => {
  assert.ok(isSlackWebhook(HOOK));
  for (const bad of ["", HOOK.replace("https", "http"), HOOK.replace("slack.com", "slack.com.evil.example"), HOOK.replace("hooks.", "evil@hooks."), `${HOOK}?x=1`, `${HOOK}/more`, "https://hooks.slack.com/triggers/T0/1/x", "http://127.0.0.1/services/T/B/x"]) assert.ok(!isSlackWebhook(bad), bad);
  let called = false;
  assert.match((await postToSlack("http://127.0.0.1/", "x", (async () => ((called = true), new Response()))as unknown as typeof fetch))!, /not a Slack webhook/);
  assert.equal(called, false);
});

test("an address is saved only after Slack took the test message", async () => {
  assert.match((await connectSlack("alerts", HOOK, slack(404, "no_service")))!, /does not accept/);
  assert.equal(slackSettings().alerts, undefined);
  assert.equal(await connectSlack("alerts", HOOK, slack()), null);
  assert.equal(slackSettings().alerts?.webhook, HOOK);
  assert.equal(sent.length, 1);
  disconnectSlack("alerts");
  assert.equal(slackSettings().alerts, undefined);
});

test("no reason ever contains the address", async () => {
  const thrown = (async () => { throw new Error(`connect failed ${HOOK}`); }) as unknown as typeof fetch;
  for (const f of [thrown, slack(500, HOOK), slack(302, HOOK), slack(410, "channel_is_archived"), slack(403, "action_prohibited"), slack(429, "")]) {
    const reason = await postToSlack(HOOK, "x", f);
    assert.ok(reason && !reason.includes("hooks.slack.com"), String(reason));
  }
});

test("a problem is reported once, again after a day, and anew after it was solved", async () => {
  await connectSlack("alerts", HOOK, slack());
  sent = [];
  await runSlack(now, slack());
  assert.equal(sent.length, 1);
  assert.match(sent[0], /AI Overviews gave no answer for 48 hours/);
  assert.match(sent[0], /Northwind &lt;!channel&gt;/, "a name cannot ping the channel");
  await runSlack(later(0.1), slack());
  await runSlack(later(1), slack());
  assert.equal(sent.length, 1);
  answer("p1", "chatgpt", later(24).toISOString(), false);
  setSettings("schedule_state", { lastRunDate: "2026-11-03" });
  await runSlack(later(25), slack());
  assert.equal(sent.length, 2);
  answer("p1", "google_aio", later(25).toISOString(), false);
  await runSlack(later(26), slack());
  assert.deepEqual(slackState().told, {});
  assert.equal(sent.length, 2);
});

test("a message Slack refused is tried again and shown in Settings", async () => {
  await connectSlack("alerts", HOOK, slack());
  sent = [];
  await runSlack(now, slack(500, ""));
  assert.match(slackState().last!.alerts!.error!, /500/);
  await runSlack(later(0.5), slack());
  assert.equal(sent.length, 1);
  assert.equal(slackState().last!.alerts!.error, null);
});

test("nothing is sent when switched off, not connected, or on a test copy", async () => {
  await runSlack(now, slack());
  await connectSlack("alerts", HOOK, slack());
  await connectSlack("team", HOOK, slack());
  sent = [];
  switchSlack({ problems: false });
  await runSlack(now, slack());
  switchSlack({ problems: true, dailySummary: true });
  process.env.PRISMGEO_NO_NOTIFY = "1";
  await runSlack(now, slack());
  assert.deepEqual(sent, []);
});

test("the daily summary counts the day's answers once, without questions that name the client", async () => {
  await connectSlack("team", HOOK, slack());
  switchSlack({ dailySummary: true });
  answer("p1", "chatgpt", "2026-11-02T11:00:00Z", false);
  answer("p1", "gemini", "2026-11-02T11:00:00Z", false);
  answer("p2", "chatgpt", "2026-11-02T11:00:00Z", true); // names the client
  answer("p1", "chatgpt", "2026-11-01T20:00:00Z", true); // yesterday
  answer("p1", "chatgpt", "2026-11-02T11:00:00Z", true, '{"localisedTo":"Norway"}');
  sent = [];
  setSettings("schedule_state", { lastRunDate: "2026-11-02", followUps: { b1: { date: "2026-11-02", engines: ["gemini"], next: later(1).toISOString(), count: 1 } } });
  await runSlack(now, slack());
  assert.deepEqual(sent, [], "follow-ups are still to come");
  setSettings("schedule_state", { lastRunDate: "2026-11-02" });
  await runSlack(later(1), slack());
  await runSlack(later(2), slack());
  assert.equal(sent.length, 1);
  assert.match(sent[0], /named in 1 of 3 AI answers today \(2026-11-02\)/);
  assert.match(sent[0], /ChatGPT: 1 of 2/);
  assert.equal(dailySummary(later(48)), null);
});

test("the test button reports to Settings", async () => {
  assert.match((await testSlack("team", slack()))!, /not connected/);
  await connectSlack("team", HOOK, slack());
  assert.equal(await testSlack("team", slack()), null);
  assert.equal(getSettings<{ last?: { team?: { error: string | null } } }>("slack_state", {}).last?.team?.error, null);
});
