import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// A throwaway database: paid spend is read from stored answers, SerpApi spending from its ledger
process.env.PRISMGEO_DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "prismgeo-ladder-")), "test.db");

const { getRawDb, setSettings } = await import("@prismgeo/db");
const { apiRoutesFor, runApiEngine, hasPaidRoute, ApiKeyRejectedError } = await import("../src/engines/api-engines");
const { admitPaidCall, paidRoomTodayUsd, paidAnswersLeftToday, browserAnswersUsable, PaidBudgetError, DEFAULT_PAID_DAILY_LIMIT_USD, paidRouteEmpty, clearPaidRouteEmpty, EMPTY_RECHECK_MS } = await import("../src/engines/cost-ladder");
const { ApiBudgetError, configureSerpApiAccountFetch } = await import("../src/engines/serpapi-quota");

const sqlite = getRawDb();
sqlite.prepare("INSERT INTO brands (id, slug, name, domain, aliases_json) VALUES ('b1', 'acme', 'Acme', 'acme.example', '[]')").run();
sqlite.prepare("INSERT INTO prompts (id, brand_id, query_text, intent_type, active) VALUES ('p1', 'b1', 'q', 'category', 1)").run();
sqlite.prepare("INSERT INTO crawl_batches (id, brand_id, status, created_at, errors_json) VALUES ('b', 'b1', 'completed', ?, '[]')").run(new Date().toISOString());
const answer = sqlite.prepare("INSERT INTO prompt_runs (id, brand_id, batch_id, prompt_id, engine, run_index, response_text, capture_method, created_at, flags_json) VALUES (?, 'b1', 'b', 'p1', ?, 0, 'x', ?, ?, ?)");
let n = 0;
const store = (engine: string, method: string, flags: Record<string, unknown>, at = new Date()) => answer.run(`r${n++}`, engine, method, at.toISOString(), JSON.stringify(flags));

const LONG = "Northwind Voice and Talkly both call shoppers who abandon checkout on Shopify; Northwind charges per recovered order while Talkly charges a monthly fee.";
const dfsAiMode = {
  status_code: 20000,
  cost: 0.0012,
  tasks: [{ status_code: 20000, cost: 0.0012, result: [{ items: [{ type: "ai_overview", markdown: LONG, references: [{ url: "https://talkly.com/blog", title: "Talkly" }] }] }] }],
};

test("routes are ordered cheapest first: free allowances, then DataForSEO, then dearer keys", () => {
  const all = { dataforseo: "l:p", serpapi: "s", gemini: "g", openai: "o", perplexity: "p", apify: "a" };
  const kinds = (e: string) => apiRoutesFor(e, all).map((r) => r.kind);
  assert.deepEqual(kinds("google_aio"), ["serpapi", "dataforseo"]);
  assert.deepEqual(kinds("google_ai_mode"), ["serpapi", "dataforseo", "apify"]);
  assert.deepEqual(kinds("gemini"), ["gemini", "dataforseo"]);
  assert.deepEqual(kinds("chatgpt"), ["dataforseo", "openai"]);
  assert.deepEqual(kinds("perplexity"), ["perplexity", "dataforseo"]);
  assert.deepEqual(kinds("copilot"), []);
  assert.equal(hasPaidRoute("google_aio", { serpapi: "s" }), false, "SerpApi's free plan is not paid");
  assert.equal(hasPaidRoute("google_aio", { serpapi: "s", dataforseo: "l:p" }), true);
});

test("paid calls are admitted against the daily cap; free routes never count", () => {
  assert.equal(paidRoomTodayUsd(), DEFAULT_PAID_DAILY_LIMIT_USD, "nothing spent yet");
  setSettings("crawler_settings", { paidDailyLimitUsd: 0.01 });
  store("chatgpt", "provider", { provider: "dataforseo", costUsd: 0.004 });
  // Yesterday's spend does not count today
  store("chatgpt", "provider", { provider: "dataforseo", costUsd: 5 }, new Date(Date.now() - 2 * 86_400_000));
  assert.ok(Math.abs(paidRoomTodayUsd() - 0.006) < 1e-9);
  const release = admitPaidCall("dataforseo"); // 0.006 estimated, exactly what is left
  assert.throws(() => admitPaidCall("dataforseo"), PaidBudgetError, "a parallel call cannot overspend");
  assert.doesNotThrow(() => admitPaidCall("serpapi")());
  release();
  assert.ok(paidRoomTodayUsd() > 0.005, "a finished call releases its reservation");
  assert.equal(paidAnswersLeftToday(["serpapi", "dataforseo"]), 1);
  assert.equal(paidAnswersLeftToday(["serpapi"]), 0, "no paid route, no paid answers");
  setSettings("crawler_settings", { paidDailyLimitUsd: 0 });
  assert.throws(() => admitPaidCall("dataforseo"), /switched off/);
  assert.ok(new PaidBudgetError("x") instanceof ApiBudgetError, "the orchestrator treats it as a spent allowance, not a broken key");
});

test("when SerpApi's free share for today is used, DataForSEO answers; with the paid cap used too, the budget error wins", async () => {
  // 10 searches left = only the reserve: today's free share is 0
  configureSerpApiAccountFetch(async () => ({ total_searches_left: 10, searches_per_month: 250 }));
  setSettings("crawler_settings", { paidDailyLimitUsd: 1 });
  const original = globalThis.fetch;
  const urls: string[] = [];
  globalThis.fetch = (async (u: string) => {
    urls.push(String(u));
    return new Response(JSON.stringify(dfsAiMode));
  }) as typeof fetch;
  try {
    const a = await runApiEngine("google_ai_mode", "ai voice agents for shopify", { serpapi: "s1", dataforseo: "l:p" }, { location: "United States" });
    assert.equal(a.provider, "dataforseo");
    assert.equal(a.searchedFrom?.toUpperCase(), "US");
    assert.ok(urls.every((u) => u.includes("dataforseo")), "no SerpApi search was sent");
    setSettings("crawler_settings", { paidDailyLimitUsd: 0 });
    // Both routes spent: the error names SerpApi's share as well as the paid limit, in the order tried
    await assert.rejects(runApiEngine("google_ai_mode", "q", { serpapi: "s1", dataforseo: "l:p" }, {}), (err: Error) => {
      assert.ok(err instanceof ApiBudgetError);
      assert.match(err.message, /^\[SerpApi\] Today's share.* · /);
      return true;
    });
  } finally {
    globalThis.fetch = original;
    setSettings("crawler_settings", {});
  }
});

test("an empty DataForSEO balance is a spent allowance (top up), a refused login is a key error", async () => {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = (async () => new Response(JSON.stringify({ status_code: 40200, status_message: "Payment Required.", tasks: [] }))) as typeof fetch;
    await assert.rejects(runApiEngine("chatgpt", "q", { dataforseo: "l:p" }), (e: Error) => e instanceof PaidBudgetError && /top it up/.test(e.message));
    clearPaidRouteEmpty("dataforseo");
    globalThis.fetch = (async () => new Response(JSON.stringify({ status_code: 40100, status_message: "not authorized", tasks: [] }))) as typeof fetch;
    await assert.rejects(runApiEngine("chatgpt", "q", { dataforseo: "l:p" }), ApiKeyRejectedError);
    assert.equal(paidRouteEmpty("dataforseo"), null, "a refused login is not an empty balance");
  } finally {
    globalThis.fetch = original;
  }
});

test("an empty DataForSEO balance is remembered: no more refused calls until the pause ends or an answer comes back", async () => {
  setSettings("crawler_settings", { paidDailyLimitUsd: 1 });
  const original = globalThis.fetch;
  let calls = 0;
  try {
    globalThis.fetch = (async () => {
      calls++;
      return new Response(JSON.stringify({ status_code: 40200, status_message: "Payment Required.", tasks: [] }));
    }) as typeof fetch;
    await assert.rejects(runApiEngine("google_ai_mode", "q", { dataforseo: "l:p" }), PaidBudgetError);
    assert.equal(calls, 1);
    await assert.rejects(runApiEngine("google_ai_mode", "q", { dataforseo: "l:p" }), (e: Error) => e instanceof PaidBudgetError && /checked again after/.test(e.message));
    assert.equal(calls, 1, "the second question is not sent");
    assert.equal(paidAnswersLeftToday(["serpapi", "dataforseo"]), 0, "the autopilot sizes no paid answers");
    assert.ok(paidRouteEmpty("dataforseo"));
    assert.equal(paidRouteEmpty("dataforseo", new Date(Date.now() + EMPTY_RECHECK_MS + 1000)), null, "after the pause one call checks again");
    // A top-up: the pause has ended and the next call answers, which clears the mark
    clearPaidRouteEmpty("dataforseo");
    globalThis.fetch = (async () => new Response(JSON.stringify(dfsAiMode))) as typeof fetch;
    const a = await runApiEngine("google_ai_mode", "ai voice agents for shopify", { dataforseo: "l:p" });
    assert.equal(a.provider, "dataforseo");
    assert.equal(paidRouteEmpty("dataforseo"), null);
  } finally {
    globalThis.fetch = original;
    clearPaidRouteEmpty("dataforseo");
    setSettings("crawler_settings", {});
    setSettings("byok_api_keys", {});
  }
});

test("the browser is a usable free route unless most recent answers were tailored to this computer's country", () => {
  assert.equal(browserAnswersUsable("perplexity"), true, "too few answers to judge");
  for (let i = 0; i < 12; i++) store("perplexity", "browser_signed_in", i < 4 ? { localisedTo: "BD" } : {});
  assert.equal(browserAnswersUsable("perplexity"), true, "4 of 12 localised");
  for (let i = 0; i < 12; i++) store("chatgpt", "browser", i < 8 ? { localisedTo: "BD" } : {});
  assert.equal(browserAnswersUsable("chatgpt"), false, "8 of 12 localised: the free route gives nothing usable");
  // Paid captures never count toward the judgement
  for (let i = 0; i < 20; i++) store("gemini", "provider", { localisedTo: "BD" });
  assert.equal(browserAnswersUsable("gemini"), true);
});

test("several DataForSEO logins: an empty one hands over to the next; the route is empty only when all are", async () => {
  setSettings("crawler_settings", { paidDailyLimitUsd: 1 });
  const original = globalThis.fetch;
  const seen: string[] = [];
  try {
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      const auth = String((init?.headers as Record<string, string>)?.Authorization ?? "");
      const login = Buffer.from(auth.replace(/^Basic /, ""), "base64").toString().split(":")[0];
      seen.push(login);
      return login === "first" ? new Response(JSON.stringify({ status_code: 40200, status_message: "Payment Required.", tasks: [] })) : new Response(JSON.stringify(dfsAiMode));
    }) as typeof fetch;
    const keys = { dataforseo: "first:pass-aaaa\nsecond:pass-bbbb" };
    setSettings("byok_api_keys", keys);
    const a = await runApiEngine("google_ai_mode", "ai voice agents for shopify", keys);
    assert.equal(a.provider, "dataforseo");
    assert.deepEqual(seen, ["first", "second"]);
    assert.ok(paidRouteEmpty("dataforseo", new Date(), "pass-aaaa".slice(-8)), "the first login is marked empty");
    assert.equal(paidRouteEmpty("dataforseo"), null, "the route is not empty while the second login answers");
    seen.length = 0;
    await runApiEngine("google_ai_mode", "ai voice agents for shopify", keys);
    assert.deepEqual(seen, ["second"], "the empty login is not asked again during its pause");
  } finally {
    globalThis.fetch = original;
    clearPaidRouteEmpty("dataforseo");
    setSettings("crawler_settings", {});
    setSettings("byok_api_keys", {});
  }
});

test("an OpenAI account with no credit is a spent allowance, remembered like DataForSEO; a retired model stops the route with the setting to change", async () => {
  setSettings("crawler_settings", { paidDailyLimitUsd: 1 });
  const original = globalThis.fetch;
  const keys = { openai: "sk-test-0000000000000001" };
  let calls = 0;
  try {
    globalThis.fetch = (async () => {
      calls++;
      return new Response(JSON.stringify({ error: { message: "You have no credits remaining.", type: "insufficient_quota", code: "credit_balance_exhausted" } }), { status: 429 });
    }) as typeof fetch;
    await assert.rejects(runApiEngine("chatgpt", "q", keys), (e: Error) => e instanceof PaidBudgetError && /no credit left/.test(e.message));
    assert.equal(calls, 1);
    await assert.rejects(runApiEngine("chatgpt", "q", keys), (e: Error) => e instanceof PaidBudgetError && /checked again after/.test(e.message));
    assert.equal(calls, 1, "the second question is not sent");
    assert.ok(paidRouteEmpty("openai", new Date(), "00000001"));

    // A top-up: the next answer clears the mark
    clearPaidRouteEmpty("openai");
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ output: [{ type: "message", content: [{ type: "output_text", text: LONG, annotations: [{ type: "url_citation", url: "https://talkly.com/blog", title: "Talkly" }] }] }] }))) as typeof fetch;
    const a = await runApiEngine("chatgpt", "ai voice agents for shopify", keys);
    assert.equal(a.captureMethod, "api");
    assert.equal(paidRouteEmpty("openai", new Date(), "00000001"), null);

    // A retired model fails every question alike: a key-level stop that names the setting, not an unexpected error
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ error: { message: "The model `gpt-5-mini` has been deprecated", type: "invalid_request_error", code: "model_not_found" } }), { status: 404 })) as typeof fetch;
    await assert.rejects(runApiEngine("chatgpt", "q", keys), (e: Error) => e instanceof ApiKeyRejectedError && /PRISMGEO_OPENAI_MODEL/.test(e.message));
  } finally {
    globalThis.fetch = original;
    clearPaidRouteEmpty("openai");
    setSettings("crawler_settings", {});
    setSettings("byok_api_keys", {});
  }
});
