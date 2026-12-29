import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { inCharge, STOP_AFTER_MS } from "@prismgeo/crawler";

const from = (file: string) => import(pathToFileURL(path.join(__dirname, "../../../deploy", file)).href);
const HOUR = 3_600_000;
const T0 = Date.parse("2026-12-01T00:00:00Z");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "prismgeo-standby-"));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test("whatever fails and when, computer and standby are never in charge together", async () => {
  const { ask, check } = await from("cloudflare/src/standby.js");
  const { whileBlocked } = await from("cloudflare/standby.mjs");
  const file = path.join(tmp, "state.json");
  process.env.PRISMGEO_STANDBY_FILE = file;
  let seed = 7;
  const chance = (p: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648 < p;
  let takeovers = 0;
  let returns = 0;
  for (let round = 0; round < 60; round++) {
    let cloud: Record<string, unknown> = { main: "computer" };
    let mac: { main?: string; checkedAt?: number; contactAt?: number } = {};
    let macOn = true, network = true, allowance = true, begun = false;
    const wrote = () => fs.writeFileSync(file, JSON.stringify(mac));
    wrote();
    for (let now = T0; now < T0 + 10 * 24 * HOUR; now += 10 * 60_000) {
      if (chance(0.01)) macOn = !macOn;
      if (chance(0.01)) network = !network;
      if (chance(0.02)) allowance = !allowance;
      if (allowance) {
        const next = check(cloud, now);
        if (next.main === "cloud" && cloud.main === "computer") takeovers++;
        cloud = next;
      }
      const tell = (action: string, busy = false) => {
        const r = ask(cloud, action, now, busy);
        cloud = r.state;
        return r.ok as boolean;
      };
      if (macOn) {
        if (network && !allowance) {
          mac = { ...mac, ...whileBlocked(mac, now) };
        } else if (network) {
          if (tell("report")) {
            mac = { main: "computer", checkedAt: now, contactAt: now };
            if (chance(0.9)) tell("synced");
          } else {
            mac = { main: "cloud", checkedAt: now };
            if (begun || tell("begin", chance(0.3))) {
              begun = !chance(0.7); // cut off in the middle of the hand-back
              if (!begun && tell("finish")) {
                mac = { main: "computer", checkedAt: now, contactAt: now };
                returns++;
              }
            }
          }
        }
        wrote();
      }
      assert.ok(!(inCharge(now) && cloud.main !== "computer"), `both in charge in round ${round}`);
    }
  }
  assert.ok(takeovers > 20 && returns > 20, `${takeovers} takeovers, ${returns} returns`);
  delete process.env.PRISMGEO_STANDBY_FILE;
});

test("the standby waits for a full copy, and for silence it has watched itself", async () => {
  const { check, TAKE_OVER_MS } = await from("cloudflare/src/standby.js");
  assert.ok(TAKE_OVER_MS - STOP_AFTER_MS >= HOUR / 2, "the computer stops well before the standby starts");
  const watch = (state: object, hours: number, start = T0) => {
    let s: { main: string } = state as never;
    for (let t = start; t <= start + hours * HOUR; t += 5 * 60_000) s = check(s, t);
    return s.main;
  };
  assert.equal(watch({ main: "computer", seenAt: T0 }, 48), "computer", "no copy yet");
  assert.equal(watch({ main: "computer", seenAt: T0, syncedAt: T0 }, 5.9), "computer");
  assert.equal(watch({ main: "computer", seenAt: T0, syncedAt: T0 }, 6.2), "cloud");
  // Blocked for 18 hours (allowance used up): the computer could not report, so its silence starts anew
  assert.equal(watch({ main: "computer", seenAt: T0, syncedAt: T0, checkedAt: T0 }, 5, T0 + 18 * HOUR), "computer");
  // A hand-back that stopped in the middle
  assert.equal(watch({ main: "handing", since: T0, syncedAt: T0, checkedAt: T0 }, 1), "cloud");
});

test("a computer without a standby is always in charge, one without an agreement never", () => {
  delete process.env.PRISMGEO_STANDBY_FILE;
  assert.equal(inCharge(), true);
  process.env.PRISMGEO_STANDBY_FILE = path.join(tmp, "missing.json");
  assert.equal(inCharge(), false);
  delete process.env.PRISMGEO_STANDBY_FILE;
});

/** A standby with a real database, answering as deploy/cloudflare/src/index.js does. */
async function fakeStandby() {
  const { ask } = await from("cloudflare/src/standby.js");
  const db = new DatabaseSync(":memory:");
  const s = { state: { main: "computer" } as Record<string, unknown>, busy: false, down: 0, allowanceUsed: false, imports: 0, db };
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url!, "http://x");
    let text = "";
    for await (const part of req) text += part;
    const body = text ? JSON.parse(text) : {};
    const reply = (value: unknown, status = 200, headers = {}) => res.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify(value));
    if (url.pathname === "/api/health") return reply({ ok: true });
    if (s.allowanceUsed) return reply("used up", 503, { "x-prismgeo-allowance": "used" });
    if (s.down) return reply("fault", s.down);
    const table = url.searchParams.get("table");
    if (url.pathname === "/__data/standby") {
      const r = ask(s.state, body.action, Date.now(), s.busy);
      s.state = r.state;
      return reply({ ok: r.ok, main: r.state.main ?? "computer", busy: s.busy });
    }
    if (url.pathname === "/__data/tables") return reply({ tables: Object.fromEntries((db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]).map((t) => [t.name, 1])) });
    if (url.pathname === "/__data/export") return reply({ rows: db.prepare(`SELECT rowid AS _rowid, * FROM ${table}`).all(), next: null });
    if (s.state.main !== "computer") return reply("in charge", 409);
    s.imports++;
    for (const [id] of body.remove ?? []) db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(id);
    for (const r of body.rows ?? []) db.prepare(`INSERT OR REPLACE INTO ${table} (${Object.keys(r).join()}) VALUES (${Object.keys(r).map(() => "?").join()})`).run(...(Object.values(r) as string[]));
    reply({ written: (body.rows ?? []).length + (body.remove ?? []).length });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return Object.assign(s, { address: `http://127.0.0.1:${(server.address() as { port: number }).port}`, close: () => server.close() });
}
const SCHEMA = "CREATE TABLE brands (id TEXT PRIMARY KEY, name TEXT); CREATE TABLE prompts (id TEXT PRIMARY KEY, brand_id TEXT REFERENCES brands(id) ON DELETE CASCADE, text TEXT)";

test("changes go to the standby, its answers come back, and newer changes here are kept", async () => {
  const { run } = await from("cloudflare/standby.mjs");
  const there = await fakeStandby();
  const data = path.join(tmp, "data");
  fs.mkdirSync(data);
  const here = new DatabaseSync(path.join(data, "prismgeo.db"));
  here.exec(`PRAGMA journal_mode = WAL; ${SCHEMA}; INSERT INTO brands VALUES ('b', 'Northwind'); INSERT INTO prompts VALUES ('1','b','one'), ('2','b','two'), ('3','b','three'), ('4','b','four')`);
  there.db.exec(SCHEMA);
  const options = { address: there.address, key: "k", data, own: path.join(tmp, "own"), app: there.address, log: () => {} };
  const texts = (db: DatabaseSync) => (db.prepare("SELECT id || '=' || text AS t FROM prompts ORDER BY id").all() as { t: string }[]).map((r) => r.t).join(" ");
  const state = () => JSON.parse(fs.readFileSync(path.join(options.own, "state.json"), "utf8"));
  try {
    assert.equal(await run(options), "synced");
    assert.equal(texts(there.db), "1=one 2=two 3=three 4=four");
    assert.ok(there.state.syncedAt);

    here.exec("UPDATE prompts SET text = 'TWO' WHERE id = '2'; DELETE FROM prompts WHERE id = '4'");
    const before = there.imports;
    assert.equal(await run(options), "synced");
    assert.equal(texts(there.db), "1=one 2=TWO 3=three");
    assert.equal(there.imports, before + 2, "only the difference is sent");
    assert.equal(await run(options), "synced");
    assert.equal(there.imports, before + 2, "nothing is sent when nothing changed");

    // The computer stops with one change not yet sent; the standby takes over, answers and changes
    here.exec("UPDATE prompts SET text = 'three, newer' WHERE id = '3'; INSERT INTO prompts VALUES ('5','b','only here')");
    there.state = { ...there.state, main: "cloud" };
    there.db.exec("INSERT INTO prompts VALUES ('6','b','asked there'); UPDATE prompts SET text = 'two, there' WHERE id = '2'; DELETE FROM prompts WHERE id = '1'");
    there.busy = true;
    assert.equal(await run(options), "waiting", "an audit there is finished first");
    assert.equal(state().main, "cloud");
    assert.equal(texts(here), "1=one 2=TWO 3=three, newer 5=only here", "nothing taken over yet");
    there.busy = false;
    assert.equal(await run(options), "synced");
    const all = "2=two, there 3=three, newer 5=only here 6=asked there";
    assert.equal(texts(here), all);
    assert.equal(texts(there.db), all, "both sides agree again");
    assert.equal(state().main, "computer");
    assert.equal(there.state.main, "computer");
    assert.ok(fs.existsSync(path.join(options.own, "before-hand-back", "prismgeo.db")), "the data from before is kept");

    // Allowance used up: goes on. Any other fault: the agreement is not renewed
    const agreed = state().checkedAt;
    there.down = 500;
    assert.equal(await run({ ...options, now: agreed + HOUR }), "unreachable");
    assert.equal(state().checkedAt, agreed);
    there.allowanceUsed = true;
    assert.equal(await run({ ...options, now: agreed + HOUR / 2 }), "unreachable");
    assert.equal(state().checkedAt, agreed + HOUR / 2);
    there.allowanceUsed = false;
    there.down = 0;
    // PrismGEO here does not answer: nothing is reported, so the standby will take over
    const seen = there.state.seenAt;
    assert.equal(await run({ ...options, app: "http://127.0.0.1:9" }), "app-down");
    assert.equal(there.state.seenAt, seen);
  } finally {
    here.close();
    there.close();
  }
});

test("the team address uses the standby when the computer is off or not yet in charge again", async () => {
  const source = fs.readFileSync(path.join(__dirname, "../../../deploy/team-gateway/connector/worker.js"), "utf8");
  const load = async (n: number) => (await import(`data:text/javascript;base64,${Buffer.from(`${source}\n//${n}`).toString("base64")}`)).default as { fetch: (r: Request, env: object) => Promise<Response> };
  const real = globalThis.fetch;
  let main = "computer";
  globalThis.fetch = (async (input: Request | string) => {
    const url = typeof input === "string" ? input : input.url;
    if (url.endsWith("/__standby")) return Response.json({ main });
    return new Response(`standby ${typeof input === "string" ? "" : await input.text()}`);
  }) as typeof fetch;
  try {
    const on = { fetch: async () => new Response("computer") };
    const off = { fetch: async () => { throw new Error("refused"); } };
    const STANDBY_ADDRESS = "https://standby.example";
    const post = () => new Request("https://northwind-geo.pages.dev/api/tasks", { method: "POST", body: "{}" });
    assert.equal(await (await (await load(1)).fetch(post(), { PRISMGEO: on, STANDBY_ADDRESS })).text(), "computer");
    assert.equal(await (await (await load(2)).fetch(post(), { PRISMGEO: off, STANDBY_ADDRESS })).text(), "standby {}");
    assert.equal((await (await load(3)).fetch(post(), { PRISMGEO: off })).status, 503);
    main = "cloud";
    assert.equal(await (await (await load(4)).fetch(post(), { PRISMGEO: on, STANDBY_ADDRESS })).text(), "standby {}");
  } finally {
    globalThis.fetch = real;
  }
});
