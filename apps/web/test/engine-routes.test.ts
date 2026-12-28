import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.PRISMGEO_DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "prismgeo-routes-")), "data", "test.db");
process.env.PRISMGEO_LOG_FILE = "off";
// Loaded inside the tests, after the database path above is set
const load = async () => {
  const { setSettings } = await import("@prismgeo/db");
  const { getEngineHealth } = await import("../src/lib/engine-health");
  return { setSettings, of: (engine: string) => routes(getEngineHealth, engine) };
};
const routes = (getEngineHealth: typeof import("../src/lib/engine-health").getEngineHealth, engine: string) => {
  const h = getEngineHealth(undefined).find((e) => e.engine === engine)!;
  return [h.apiFallback, h.keysFirst, h.routeLabel];
};

test("the Engines page names only the routes an audit may use, in their order", async () => {
  const { setSettings, of } = await load();
  setSettings("byok_api_keys", { dataforseo: "login:password", gemini: "g-key", serpapi: "s-key" });
  setSettings("engine_settings", { mode: "hybrid", browserOnly: ["perplexity", "google_ai_mode"], keysFirst: ["chatgpt", "perplexity"] });
  assert.deepEqual(of("perplexity"), [false, false, null], "browser only: no key is used, whatever is saved");
  assert.deepEqual(of("chatgpt"), [true, true, "DataForSEO"]);
  assert.deepEqual(of("google_aio"), [true, false, "SerpApi, then DataForSEO"]);
  assert.equal(of("google_ai_mode")[0], true, "AI Mode has no browser route, so browser only does not apply");
  assert.deepEqual(of("gemini"), [true, false, "Gemini API, then DataForSEO"]);
  setSettings("paid_route_empty", { gemini: { at: new Date().toISOString(), reason: "no quota" } });
  assert.deepEqual(of("gemini"), [true, false, "DataForSEO"], "a refused key is not promised");
});

test("free browser mode names no key route", async () => {
  const { setSettings, of } = await load();
  setSettings("engine_settings", { mode: "stealth" });
  assert.deepEqual(of("chatgpt"), [false, false, null]);
});
