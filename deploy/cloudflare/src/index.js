import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";
import app from "../../../apps/web/.open-next/worker.js";
import { ask, check, TAKE_OVER_MS } from "./standby.js";

/**
 * PrismGEO on Cloudflare's free plan. A Worker may compute for 10 ms per request there, too little
 * to draw a page; a Durable Object may compute for 30 s. So the Worker only checks and passes on,
 * and one Durable Object runs all of PrismGEO: pages, API, MCP and the daily audits, on its own
 * SQLite database. Its alarm replaces the once-a-minute check of the version on a computer.
 */
const CHECK_MS = 5 * 60_000;
/** While the computer is in charge there is only its silence to watch. */
const WATCH_MS = 15 * 60_000;
const BUSY_MS = 15_000;
const DATA_PATH = "/__data/";

/** What makes PrismGEO installable as an app. Nothing private is in these files. */
const APP_FILES = new Set(["/manifest.webmanifest", "/sw.js", "/offline.html", "/icon-192.png", "/icon-512.png", "/icon-maskable-512.png"]);

const directFetch = globalThis.fetch;

/**
 * Asks other sites on behalf of the Durable Object. A free request may ask 50 other sites but call
 * Cloudflare's own services 1,000 times; through here, every outside request counts as the latter.
 */
export class Outbound extends WorkerEntrypoint {
  fetch(request) {
    return directFetch(request);
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const local = url.hostname === "localhost"; // `wrangler dev`; Cloudflare never routes this name
    if (url.pathname.startsWith("/_next/static/") || APP_FILES.has(url.pathname)) return env.ASSETS.fetch(request);
    if (url.pathname.startsWith(DATA_PATH)) {
      if (!(await sameKey(request.headers.get("authorization"), env.DATA_KEY))) return refuse(404, "Not found");
    } else if (!local && !request.headers.get("cf-access-jwt-assertion") && !(url.pathname === "/api/mcp" && request.headers.get("authorization"))) {
      return refuse(403, "Sign-in is required. Use your team's PrismGEO address.");
    }
    try {
      return await hub(env).fetch(request);
    } catch (error) {
      if (!allowanceUsed(error)) throw error;
      return refuse(503, "Cloudflare's free daily allowance is used up. PrismGEO is back soon after midnight UTC. No data is lost.", { "x-prismgeo-allowance": "used" });
    }
  },
  /** Wakes the Durable Object in case its alarm was lost. With the checks off there is nothing to wake it for. */
  async scheduled(_event, env) {
    if (!awakeFor(env)) return;
    try {
      await hub(env).wake();
    } catch (error) {
      if (!allowanceUsed(error)) throw error;
      console.warn("Free daily allowance used up: the next wake-up tries again");
    }
  },
};

/** Once the account's free daily allowance is used, every call to the object fails until it is lifted. */
const allowanceUsed = (error) => /free tier/i.test(String(error?.message ?? error));

/** CHECKS: "off" = only shows the data, "on" = asks the questions, "standby" = asks them while the computer is silent. */
const awakeFor = (env) => env.CHECKS === "on" || env.CHECKS === "standby";

const hub = (env) => env.HUB.getByName("main");

async function sameKey(header, key) {
  if (!key || key.length < 32 || !header) return false;
  const digest = (s) => crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  const [a, b] = await Promise.all([digest(header), digest(`Bearer ${key}`)]);
  return crypto.subtle.timingSafeEqual(a, b);
}

/** Cloudflare's clock is UTC. Times shown and "today" follow PRISMGEO_TIME_ZONE instead, as on a computer there. */
function followTimeZone(timeZone) {
  if (!timeZone || globalThis.__prismZone) return;
  globalThis.__prismZone = timeZone;
  const withZone = (options) => (options?.timeZone ? options : { ...options, timeZone });
  Intl.DateTimeFormat = new Proxy(Intl.DateTimeFormat, {
    construct: (Format, [locales, options]) => new Format(locales, withZone(options)),
    apply: (Format, _self, [locales, options]) => new Format(locales, withZone(options)),
  });
  for (const name of ["toLocaleString", "toLocaleDateString", "toLocaleTimeString"]) {
    const original = Date.prototype[name];
    Date.prototype[name] = function (locales, options) {
      return original.call(this, locales, withZone(options));
    };
  }
}

export class PrismGeo extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    globalThis.__prismStorage = ctx.storage;
    followTimeZone(env.PRISMGEO_TIME_ZONE);
    // This process may have run an earlier life of the object: forget what it was doing
    globalThis.__prismNextCheck = 0;
    globalThis.__prismForget?.();
    for (const forget of globalThis.__prismOnRestart ?? []) forget();
    globalThis.__prismInCharge = () => env.CHECKS !== "standby" || this.standby().main === "cloud";
    globalThis.fetch = (input, init) => {
      const request = new Request(input, init);
      return ctx.exports.Outbound.fetch(request);
    };
  }

  /** Who is in charge (standby.js). Kept with the data, so it outlives restarts and new versions. */
  standby(next) {
    if (next) this.ctx.storage.kv.put("standby", next);
    return next ?? this.ctx.storage.kv.get("standby") ?? { main: "computer" };
  }

  /** An audit is running here, or about to start. */
  busy() {
    return Boolean(globalThis.__prismActiveBatches?.size);
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname.startsWith(DATA_PATH)) return this.data(request, url);
    if (this.env.CHECKS === "standby") {
      const { main } = this.standby();
      // The team address asks where to send people
      if (url.pathname === "/__standby") return Response.json({ main: main === "cloud" ? "cloud" : "computer" }, { headers: { "cache-control": "no-store" } });
      // A change made in this copy would be overwritten by the computer's data
      if (main !== "cloud" && !["GET", "HEAD"].includes(request.method)) return Response.json({ error: "This is the standby copy: it can be read, but not changed, until the main PrismGEO answers again or this copy takes over." }, { status: 503, headers: { "cache-control": "no-store", "retry-after": "600" } });
    }
    await this.wake();
    const headers = new Headers(request.headers);
    // Marks a client could have sent are replaced, never kept
    for (const name of [...headers.keys()]) if (name.startsWith("x-forwarded-") || name === "forwarded" || name === "x-real-ip") headers.delete(name);
    headers.delete("x-prismgeo-gateway");
    const ip = request.headers.get("cf-connecting-ip");
    let target = request.url;
    if (url.hostname !== "localhost") {
      headers.set("x-prismgeo-gateway", "1");
      headers.set("x-forwarded-host", this.env.TEAM_HOST);
      headers.set("x-forwarded-proto", "https");
      headers.set("host", this.env.TEAM_HOST);
      if (ip) headers.set("x-forwarded-for", ip);
      target = `https://${this.env.TEAM_HOST}${url.pathname}${url.search}`;
    }
    const response = await app.fetch(new Request(target, { method: request.method, headers, body: request.body, redirect: "manual" }), this.env, this.ctx);
    // A person may just have started an audit
    if (request.method === "POST" && globalThis.__prismActiveBatches?.size) await this.ctx.storage.setAlarm(Date.now() + BUSY_MS);
    return response;
  }

  /** Checks soon after every start, so what a restart cut off goes on at once; otherwise keeps the alarm. */
  async wake() {
    if (this.awake && (!awakeFor(this.env) || (await this.ctx.storage.getAlarm()) !== null)) return;
    this.awake = true;
    if (awakeFor(this.env)) await this.ctx.storage.setAlarm(Date.now() + 3_000);
  }

  /**
   * Makes the check and returns; audits go on in the background. While one runs the alarm comes back
   * every few seconds: that keeps the object awake and gives it fresh computing time.
   */
  async alarm() {
    this.awake = true;
    const before = globalThis.__prismRowsRead ?? 0;
    // Set first, so a check that fails or is cut off is followed by another
    if (awakeFor(this.env)) await this.ctx.storage.setAlarm(Date.now() + CHECK_MS);
    if (this.env.CHECKS === "standby") {
      const was = this.standby();
      const now = this.standby(check(was, Date.now(), Number(this.env.TAKE_OVER_MIN) * 60_000 || TAKE_OVER_MS));
      if (now.main === "cloud" && was.main !== "cloud") {
        console.warn("The computer is silent: the standby takes over");
        globalThis.__prismForget?.();
      }
      if (now.main !== "cloud") return void (await this.ctx.storage.setAlarm(Date.now() + Math.min(WATCH_MS, Number(this.env.TAKE_OVER_MIN) * 30_000 || WATCH_MS)));
    }
    if (awakeFor(this.env) && (globalThis.__prismNextCheck ?? 0) <= Date.now()) {
      globalThis.__prismNextCheck = Date.now() + CHECK_MS - 5_000;
      // The app's start-up (its first request) hands over the check
      if (typeof globalThis.__prismScheduler !== "function") await (await this.app("/api/health")).arrayBuffer();
      if (typeof globalThis.__prismScheduler !== "function") console.error("The daily check could not start");
      else this.ctx.waitUntil(globalThis.__prismScheduler());
      await new Promise((done) => setTimeout(done, 1_000));
      console.log(`Check: ${(globalThis.__prismRowsRead ?? 0) - before} rows read, ${globalThis.__prismActiveBatches?.size ?? 0} audit(s) running`);
    }
    if (globalThis.__prismActiveBatches?.size) await this.ctx.storage.setAlarm(Date.now() + BUSY_MS);
  }

  /** Asks the app itself, as its own server would. */
  app(path) {
    const headers = { host: this.env.TEAM_HOST };
    return app.fetch(new Request(`https://${this.env.TEAM_HOST}${path}`, { headers }), this.env, this.ctx);
  }

  /** Copies tables in and out, for the move to Cloudflare, back-ups and reports. Needs DATA_KEY. */
  async data(request, url) {
    const { sql } = this.ctx.storage;
    const tables = sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name NOT LIKE '\\_\\_%' ESCAPE '\\'").toArray().map((r) => r.name);
    const quote = (name) => `"${String(name).replace(/"/g, '""')}"`;
    const action = url.pathname.slice(DATA_PATH.length);
    if (action === "tables") return Response.json({
        schema: sql.exec("SELECT type, tbl_name AS 'table', sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE '_cf_%' AND tbl_name <> '_schema_version'").toArray().filter((s) => tables.includes(s.table)),
        versions: tables.includes("_schema_version") ? Object.fromEntries(sql.exec("SELECT name, version FROM _schema_version").toArray().map((v) => [v.name, v.version])) : {},
        rowsRead: globalThis.__prismRowsRead ?? 0, rowsWritten: globalThis.__prismRowsWritten ?? 0, bytes: sql.databaseSize, tables: Object.fromEntries(tables.map((t) => [t, sql.exec(`SELECT COUNT(*) AS n FROM ${quote(t)}`).one().n])) });
    if (action === "standby" && request.method === "POST") {
      if (this.env.CHECKS !== "standby") return Response.json({ error: "CHECKS is not \"standby\"" }, { status: 409 });
      const answer = ask(this.standby(), (await request.json()).action, Date.now(), this.busy());
      if (answer.ok) this.standby(answer.state);
      await this.wake();
      return Response.json({ ok: answer.ok, main: answer.state.main ?? "computer", busy: this.busy(), synced: Boolean(answer.state.syncedAt) });
    }
    if (action === "restart" && request.method === "POST") {
      // Starts the newest version at once; an audit that is running is cut off and resumed
      setTimeout(() => this.ctx.abort("Restart asked for"), 200);
      return Response.json({ restarting: true });
    }
    const table = url.searchParams.get("table");
    if (!tables.includes(table)) return Response.json({ error: "No such table" }, { status: 404 });
    if (action === "export") {
      const after = Number(url.searchParams.get("after") ?? 0);
      const limit = Math.min(1000, Number(url.searchParams.get("limit") ?? 500));
      const rows = sql.exec(`SELECT rowid AS _rowid, * FROM ${quote(table)} WHERE rowid > ? ORDER BY rowid LIMIT ?`, after, limit).toArray();
      return Response.json({ rows, next: rows.length === limit ? rows.at(-1)._rowid : null });
    }
    if (action === "import" && request.method === "POST") {
      // Its own answers, given while the computer was silent, must be collected first
      if (this.env.CHECKS === "standby" && (this.standby().main ?? "computer") !== "computer") return Response.json({ error: "The standby is in charge" }, { status: 409 });
      const { rows = [], remove = [], pk } = await request.json();
      const columns = new Set(sql.exec(`PRAGMA table_info(${quote(table)})`).toArray().map((c) => c.name));
      const known = (names) => names.every((n) => columns.has(n));
      if (!Array.isArray(pk) || !pk.length || !known(pk) || !rows.every((r) => known(Object.keys(r)))) return Response.json({ error: "Unknown column" }, { status: 400 });
      let written = 0;
      this.ctx.storage.transactionSync(() => {
        sql.exec("PRAGMA defer_foreign_keys = ON");
        for (const id of remove) written += sql.exec(`DELETE FROM ${quote(table)} WHERE ${pk.map((c) => `${quote(c)} = ?`).join(" AND ")}`, ...id).rowsWritten;
        for (const row of rows) {
          const names = Object.keys(row);
          const update = names.filter((n) => !pk.includes(n)).map((n) => `${quote(n)} = excluded.${quote(n)}`);
          const change = update.length ? `UPDATE SET ${update.join(", ")}` : "NOTHING";
          written += sql.exec(`INSERT INTO ${quote(table)} (${names.map(quote).join(", ")}) VALUES (${names.map(() => "?").join(", ")}) ON CONFLICT (${pk.map(quote).join(", ")}) DO ${change}`, ...names.map((n) => row[n])).rowsWritten;
        }
      });
      globalThis.__prismForget?.();
      globalThis.__prismRowsWritten = (globalThis.__prismRowsWritten ?? 0) + written;
      return Response.json({ written });
    }
    return refuse(404, "Not found");
  }
}

const refuse = (status, text, more) => new Response(text, { status, headers: { ...more, "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex" } });
