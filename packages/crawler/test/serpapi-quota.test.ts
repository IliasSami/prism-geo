import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.PRISMGEO_DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "prismgeo-serpapi-")), "test.db");
const { setSettings } = await import("@prismgeo/db");
const { spendSerpApi, dailyAllowance, reserveFor, configureSerpApiAccountFetch, serpApiBudgetState, serpApiKeyStates, noteSerpApiAccountError, ApiBudgetError } = await import("../src/engines/serpapi-quota");

let accountChecks = 0;
let left = 229;
configureSerpApiAccountFetch(async () => (accountChecks++, { total_searches_left: left, searches_per_month: 250 }));

test("the free plan is shared out over the month after a reserve", () => {
  assert.equal(reserveFor(250), 25);
  // 229 left on 2 November (29 days left, today included): (229 - 25) / 29 = 7 a day
  assert.equal(dailyAllowance({ leftAtDayStart: 229, perMonth: 250 }, new Date("2026-11-02T10:00:00Z")), 7);
  // Last day of the month: everything beyond the reserve
  assert.equal(dailyAllowance({ leftAtDayStart: 60, perMonth: 250 }, new Date("2026-11-30T10:00:00Z")), 35);
  assert.equal(dailyAllowance({ leftAtDayStart: 20, perMonth: 250 }, new Date("2026-11-30T10:00:00Z")), 0, "never into the reserve");
});

test("a spend-by day uses the plan up before a monthly report", () => {
  // 250 on 1 December, spend by the 4th: (250 - 25) / 4 = 56 a day
  assert.equal(dailyAllowance({ leftAtDayStart: 250, perMonth: 250 }, new Date("2026-12-01T10:00:00Z"), 4), 56);
  assert.equal(dailyAllowance({ leftAtDayStart: 81, perMonth: 250 }, new Date("2026-12-04T10:00:00Z"), 4), 56, "the last day before the report takes the rest");
  // After the spend-by day: what is left is shared over the rest of the month again
  assert.equal(dailyAllowance({ leftAtDayStart: 52, perMonth: 250 }, new Date("2026-12-05T10:00:00Z"), 4), 1);
  assert.equal(dailyAllowance({ leftAtDayStart: 229, perMonth: 250 }, new Date("2026-11-02T10:00:00Z"), 0), 7, "0 keeps the even spread");
});

test("audits stop at today's share; calibration spends from the reserve; the account is checked sparingly", async () => {
  const day = new Date("2026-11-02T10:00:00Z");
  for (let i = 0; i < 7; i++) await spendSerpApi("k", 1, "audit", day);
  await assert.rejects(spendSerpApi("k", 1, "audit", day), (e: Error) => e instanceof ApiBudgetError && /Today's share/.test(e.message));
  await spendSerpApi("k", 2, "reserve", day);
  assert.equal(serpApiBudgetState(day, ["k"]).usedToday, 7, "calibration is counted apart");
  assert.equal(serpApiBudgetState(day, ["k"]).usedReserve, 2);
  assert.equal(accountChecks, 1, "one account check per ten minutes");
  // Next day: a fresh share from what is left
  left = 221;
  await spendSerpApi("k", 1, "audit", new Date("2026-11-03T10:00:00Z"));
  assert.equal(serpApiBudgetState(new Date("2026-11-03T10:00:00Z"), ["k"]).usedToday, 1);
});

test("parallel spends are all counted; a renewed plan starts a fresh share", async () => {
  setSettings("serpapi_ledger:k", {});
  left = 229;
  configureSerpApiAccountFetch(async () => (await new Promise((r) => setTimeout(r, 20)), { total_searches_left: left, searches_per_month: 250 }));
  const day = new Date("2026-11-10T10:00:00Z");
  // 9 in parallel against a share of (229 - 25) / 21 = 9
  await Promise.all(Array.from({ length: 9 }, () => spendSerpApi("k", 1, "audit", day)));
  assert.equal(serpApiBudgetState(day, ["k"]).usedToday, 9);
  await assert.rejects(spendSerpApi("k", 1, "audit", day), ApiBudgetError);
  // Ten minutes later the account shows the plan renewed: 250 left
  left = 250;
  const later = new Date("2026-11-10T10:11:00Z");
  await spendSerpApi("k", 1, "audit", later);
  assert.equal(serpApiBudgetState(later, ["k"]).usedToday, 1);
});

test("nothing is spent when the plan cannot be checked", async () => {
  setSettings("serpapi_ledger:k", {});
  configureSerpApiAccountFetch(async () => ({ error: "Invalid API key" }));
  await assert.rejects(spendSerpApi("bad", 1, "audit", new Date("2026-11-05T10:00:00Z")), ApiBudgetError);
});

test("several keys pool their plans with one reserve, kept on the key that renews last", async () => {
  const lefts: Record<string, number> = { "key-one-aaaaaaaa": 32, "key-two-bbbbbbbb": 250 };
  configureSerpApiAccountFetch(async (url) => ({ total_searches_left: lefts[new URL(url).searchParams.get("api_key")!], searches_per_month: 250 }));
  const day = new Date("2026-11-20T10:00:00Z");
  // 20 November, 11 days left. key-two holds the pool's one reserve (most left): (250 - 25) / 11 = 20;
  // key-one keeps none: 32 / 11 = 2. Before, each key kept 25 back and key-one gave nothing.
  const used = await Promise.all(Array.from({ length: 3 }, () => spendSerpApi("key-one-aaaaaaaa, key-two-bbbbbbbb", 1, "audit", day)));
  assert.deepEqual(used, ["key-one-aaaaaaaa", "key-one-aaaaaaaa", "key-two-bbbbbbbb"]);
  const state = serpApiBudgetState(day, ["key-one-aaaaaaaa", "key-two-bbbbbbbb"]);
  assert.equal(state.left, 30 + 249);
  assert.equal(state.reserve, 25);
  assert.equal(state.allowanceToday, 22);
  assert.equal(state.usedToday, 3);
  assert.equal(state.keys, 2);
  assert.equal(state.connected, 2);
});

test("each key is spread up to its own renewal date; the one renewing soonest is spent first", async () => {
  // Three free accounts, one renewing on the 14th with 28 left
  const acc: Record<string, { left: number; renew: string }> = {
    "acct-a-0000aaaa": { left: 41, renew: "2027-01-02" },
    "acct-b-0000bbbb": { left: 28, renew: "2026-12-14" },
    "acct-c-0000cccc": { left: 218, renew: "2027-01-02" },
  };
  configureSerpApiAccountFetch(async (url) => {
    const a = acc[new URL(url).searchParams.get("api_key")!];
    return { total_searches_left: a.left, searches_per_month: 250, plan_renewal_date: a.renew, plan_name: "Free Plan" };
  });
  const day = new Date("2026-12-10T10:00:00Z");
  const keys = Object.keys(acc);
  const first = await spendSerpApi(keys.join("\n"), 1, "audit", day);
  assert.equal(first, "acct-b-0000bbbb", "the searches that lapse on the 14th go first");
  const states = serpApiKeyStates(day, keys);
  // b: 28 over 4 days = 7; a: 41 over 23 days = 1; c holds the reserve (renews last, most left): (218 - 25) / 23 = 8
  assert.deepEqual(states.map((s) => s.allowanceToday), [1, 7, 8]);
  assert.deepEqual(states.map((s) => s.reserve), [0, 0, 25]);
  assert.deepEqual(states.map((s) => s.renewsOn), ["2027-01-02", "2026-12-14", "2027-01-02"]);
  assert.equal(states[1].status, "connected");
  assert.equal(states[1].plan, "Free Plan");
  assert.equal(states[1].id, "••••bbbb");
});

test("a key that runs out or is refused is skipped for the next one", async () => {
  configureSerpApiAccountFetch(async (url) => {
    const k = new URL(url).searchParams.get("api_key")!;
    return k === "bad-key-zzzzzzzz"
      ? { error: "Invalid API key. Your API key should be here: https://serpapi.com/manage-api-key" }
      : { total_searches_left: 200, searches_per_month: 250, plan_renewal_date: "2026-12-20" };
  });
  const day = new Date("2026-12-11T10:00:00Z");
  const pool = "bad-key-zzzzzzzz, good-one-11111111, good-two-22222222";
  const list = pool.split(/[\s,;]+/).filter(Boolean);
  assert.equal(await spendSerpApi(pool, 1, "audit", day), "good-one-11111111", "the refused key is left out");
  const st = serpApiKeyStates(day, list);
  assert.equal(st[0].status, "refused");
  assert.equal(st[0].problem, "Invalid API key.");
  assert.equal(noteSerpApiAccountError("good-one-11111111", "[SerpApiAio] Your account has run out of searches.", day), "empty");
  assert.equal(await spendSerpApi(pool, 1, "audit", day), "good-two-22222222", "an empty key hands over to the next");
  assert.equal(serpApiKeyStates(day, list)[1].status, "empty");
});

test("a monthly limit across all keys caps each day's searches, and a quiet day's share moves on", async () => {
  const { monthlyLimitToday, serpApiMonthUsed } = await import("../src/engines/serpapi-quota");
  setSettings("serpapi_ledger:big", {});
  setSettings("serpapi_month", {});
  configureSerpApiAccountFetch(async () => ({ total_searches_left: 970, searches_per_month: 1000 }));
  setSettings("crawler_settings", { serpapiMonthlyLimit: 750 });
  // 16 December: 750 over the 16 days left = 46 a day, though the 1,000-search plan would allow 59
  const day = new Date("2026-12-16T10:00:00Z");
  assert.equal(monthlyLimitToday(0, day), 46);
  for (let i = 0; i < 46; i++) await spendSerpApi("big", 1, "audit", day);
  await assert.rejects(spendSerpApi("big", 1, "audit", day), (e: Error) => e instanceof ApiBudgetError && /monthly limit/.test(e.message));
  assert.equal(serpApiMonthUsed(day), 46);
  assert.equal(serpApiBudgetState(day, ["big"]).allowanceToday, 46, "the dashboard shows the capped share");
  // Nothing sent on the 17th: the 18th shares (750 - 46) over 14 days = 50
  assert.equal(monthlyLimitToday(0, new Date("2026-12-18T10:00:00Z")), 50);
  // A new month starts from zero
  assert.equal(serpApiMonthUsed(new Date("2027-01-01T10:00:00Z")), 0);
  assert.equal(monthlyLimitToday(0, new Date("2027-01-01T10:00:00Z")), 24);
  setSettings("crawler_settings", {});
  assert.equal(monthlyLimitToday(0, day), Infinity, "no limit unless set");
});
