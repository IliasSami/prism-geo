import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

// deploy/cloudflare runs in Cloudflare's runtime: a copy of it gets a stand-in for the one built-in module
const copy = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "prismgeo-cf-")), "worker.mjs");
const source = fs.readFileSync(new URL("../../../deploy/cloudflare/src/index.js", import.meta.url), "utf8");
fs.writeFileSync(copy, source.replace(/^import .* from "cloudflare:workers";$/m, "class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }"));

type Hub = { alarm(): Promise<void>; keepRunning(): Promise<void> };
const load = async () => (await import(pathToFileURL(copy).href)) as { default: { fetch(r: Request, env: object): Promise<Response> }; PrismGeo: new (ctx: object, env: object) => Hub };

function fakeContainer(answers: () => boolean) {
  const log: string[] = [];
  const store = new Map<string, unknown>();
  let alarm: number | null = null;
  const container = {
    running: false,
    images: { app: "app@1" },
    start: (o: { env: Record<string, string> }) => { log.push("start"); container.running = true; container.env = o.env; },
    env: {} as Record<string, string>,
    monitor: () => new Promise(() => undefined),
    signal: (n: number) => { log.push(`signal ${n}`); container.running = false; },
    destroy: async () => { log.push("destroy"); container.running = false; },
    getTcpPort: () => ({ fetch: async () => new Response("{}", { status: answers() ? 200 : 503 }) }),
  };
  const storage = {
    getAlarm: async () => alarm,
    setAlarm: async (t: number) => void (alarm = t),
    put: async (k: string | object, v?: unknown) => { for (const [a, b] of typeof k === "string" ? [[k, v] as const] : Object.entries(k)) store.set(a, b); },
    get: async (keys: string[]) => new Map(keys.filter((k) => store.has(k)).map((k) => [k, store.get(k)])),
  };
  return { ctx: { container, storage }, container, store, log, alarm: () => alarm };
}

test("the Worker passes on nothing without a sign-in, and only for its own address", async () => {
  const { default: worker } = await load();
  let passed = 0;
  const env = { TEAM_HOST: "geo.example.com", HUB: { getByName: () => ({ fetch: async () => (passed++, new Response("ok")) }) } };
  assert.equal((await worker.fetch(new Request("https://geo.example.com/today"), env)).status, 403);
  assert.equal((await worker.fetch(new Request("https://other.example.com/today"), env)).status, 403);
  assert.equal(passed, 0);
});

test("the container is started once, kept running, and replaced only after five silent minutes", async () => {
  const { PrismGeo } = await load();
  let up = true;
  const f = fakeContainer(() => up);
  const hub = new PrismGeo(f.ctx, { TEAM_HOST: "geo.example.com" });
  await hub.keepRunning();
  await hub.keepRunning();
  assert.deepEqual(f.log, ["start"]);
  assert.equal(f.container.env.PRISMGEO_URL, "https://geo.example.com");
  assert.ok(f.alarm(), "the next check is planned");

  up = false;
  await hub.alarm();
  assert.equal(f.store.get("misses"), 0, "silence while it starts is not counted");
  f.store.set("startedAt", Date.now() - 10 * 60_000);
  for (let i = 0; i < 4; i++) await hub.alarm();
  assert.deepEqual(f.log, ["start"]);
  await hub.alarm();
  assert.deepEqual(f.log, ["start", "destroy", "start"]);

  // The host went away: the next check starts it again
  f.container.running = false;
  await hub.alarm();
  assert.equal(f.log.at(-1), "start");
});

test("a new version stops the old container in an orderly way, then starts the new one", async () => {
  const { PrismGeo } = await load();
  const f = fakeContainer(() => true);
  const hub = new PrismGeo(f.ctx, { TEAM_HOST: "geo.example.com" });
  await hub.keepRunning();
  f.container.images.app = "app@2";
  await hub.alarm();
  await hub.alarm();
  assert.deepEqual(f.log, ["start", "signal 15", "start"]);
  assert.equal(f.store.get("image"), "app@2");
});
