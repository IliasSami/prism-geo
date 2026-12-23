import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type CryptoKey } from "jose";
import { ROLE_IDS, ROLES, roleCan, type Role } from "@prismgeo/core";

// The team's shared work through the real API routes: fictional clients, no engine is ever reached
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "prismgeo-teamwork-"));
process.env.PRISMGEO_DB_PATH = path.join(tmp, "data", "test.db");
process.env.PRISMGEO_LOG_FILE = "off";
process.env.PRISMGEO_ACCESS_TEAM_DOMAIN = "northwind.cloudflareaccess.com";
process.env.PRISMGEO_ACCESS_AUD = "aud-prismgeo";
process.env.PRISMGEO_ADMIN_EMAILS = "root@northwind.test";
delete process.env.PRISMGEO_HOST;
const HOST = "geo.northwind.test";

let db: typeof import("@prismgeo/db");
let actors: typeof import("../src/lib/team/actor");
let key: CryptoKey;
let alpha: string;
let beta: string;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;
type Handler = (request: Request) => Promise<Response>;

const emailOf = (role: Role) => `${role}@northwind.test`;
async function api(method: string, url: string, who: Role | "root" | "owner", body?: unknown): Promise<{ status: number; data: Json; res: Response }> {
  const file = url.split("?")[0].replace(/^\/api\//, "");
  const mod = (await import(`../src/app/api/${file}/route`)) as Record<string, Handler>;
  const host = who === "owner" ? "localhost:3333" : HOST;
  const headers: Record<string, string> = { host, "content-type": "application/json" };
  if (who !== "owner") {
    headers["cf-ray"] = "1";
    headers["cf-access-jwt-assertion"] = await new SignJWT({ email: `${who}@northwind.test` })
      .setProtectedHeader({ alg: "RS256", kid: "k1" })
      .setIssuedAt()
      .setIssuer("https://northwind.cloudflareaccess.com")
      .setAudience("aud-prismgeo")
      .setExpirationTime("5m")
      .sign(key);
  }
  const res = await mod[method](new Request(`http://${host}${url}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }));
  const data = res.headers.get("content-type")?.includes("json") ? await res.json() : null;
  return { status: res.status, data, res };
}

let n = 0;
const answer = (id: string, prompt: string, brand: string, engine = "gemini", at = new Date()) =>
  db.getRawDb().prepare("INSERT INTO prompt_runs (id, batch_id, prompt_id, brand_id, engine, run_index, response_text, created_at) VALUES (?, ?, ?, ?, ?, 0, 'Alpha Shoes is a good choice.', ?)").run(id, `old-${brand}`, prompt, brand, engine, at.toISOString());

before(async () => {
  db = await import("@prismgeo/db");
  actors = await import("../src/lib/team/actor");
  const access = await import("../src/lib/team/access");
  const pair = await generateKeyPair("RS256");
  key = pair.privateKey;
  access.setAccessKeys("https://northwind.cloudflareaccess.com", createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "RS256" }] }));
  alpha = db.createBrand({ name: "Alpha Shoes", domain: "alpha.example" } as Parameters<typeof db.createBrand>[0]).id;
  beta = db.createBrand({ name: "Beta Bikes", domain: "beta.example" } as Parameters<typeof db.createBrand>[0]).id;
  for (const role of ROLE_IDS) db.addMember({ email: emailOf(role), name: ROLES[role].label, role, brandIds: role === "client_guest" || role === "analyst" ? [alpha] : null });
  const raw = db.getRawDb();
  for (const [brand, p] of [[alpha, "a"], [beta, "b"]]) {
    raw.prepare("INSERT INTO crawl_batches (id, brand_id, status, created_at, finished_at) VALUES (?, ?, 'completed', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')").run(`old-${brand}`, brand);
    for (let i = 0; i < 4; i++) raw.prepare("INSERT INTO prompts (id, brand_id, query_text, intent_type, active) VALUES (?, ?, ?, 'category', 1)").run(`${p}${i}`, brand, `Which ${p} shop is best number ${i}?`);
  }
  db.setSettings("engine_settings", { chatgpt: true, gemini: true, perplexity: false, google_aio: false, google_ai_mode: false, copilot: false });
  db.setSettings("crawler_settings", { scheduleEnabled: false, autopilotEnabled: false, paidDailyLimitUsd: 0 });
});
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
beforeEach(() => {
  for (const t of ["requests", "comments", "tasks", "frozen_reports"]) db.getTeamDb().exec(`DELETE FROM ${t}`);
  for (const t of ["citations", "entity_mentions", "prompt_runs"]) db.getRawDb().exec(`DELETE FROM ${t}`);
});
const runningBatches = () => (db.getRawDb().prepare("SELECT COUNT(*) AS n FROM crawl_batches WHERE status = 'running'").get() as { n: number }).n;
const audit = (over: object = {}) => ({ kind: "audit", brandId: alpha, engines: ["gemini"], ...over });

test("an analyst's and a lead's audit wait for an admin, an admin's goes to the queue, neither starts anything itself", async () => {
  const asked = await api("POST", "/api/requests", "analyst", audit({ promptLimit: 2 }));
  assert.equal(asked.status, 200, JSON.stringify(asked.data));
  assert.deepEqual([asked.data.queued, asked.data.merged, asked.data.request.status, asked.data.request.payload.total], [false, false, "open", 2]);
  const lead = await api("POST", "/api/requests", "seo_lead", audit());
  // The two questions the analyst asked for are not asked twice
  assert.deepEqual([lead.data.queued, lead.data.request.status, lead.data.request.payload.total, lead.data.leftOut.requested], [false, "open", 2, 2]);
  const admin = await api("POST", "/api/requests", "admin", audit({ engines: ["chatgpt"], promptLimit: 1 }));
  assert.deepEqual([admin.data.queued, admin.data.request.status], [true, "queued"]);
  assert.equal(runningBatches(), 0);
});

test("the same audit asked twice becomes one request with two names", async () => {
  const first = await api("POST", "/api/requests", "analyst", audit());
  const second = await api("POST", "/api/requests", "seo_lead", audit());
  assert.deepEqual([second.data.merged, second.data.request.id], [true, first.data.request.id]);
  assert.deepEqual(second.data.request.supporters, [ROLES.seo_lead.label]);
  assert.equal(db.listRequests({ brandId: alpha }).length, 1);
});

test("questions answered in the last day are left out, unless there is a reason", async () => {
  for (const p of ["a0", "a1", "a2"]) answer(`r${n++}`, p, alpha);
  const some = await api("POST", "/api/requests", "admin", audit());
  assert.deepEqual([some.data.request.payload.plan, some.data.leftOut.answered], [{ gemini: ["a3"] }, 3]);
  answer(`r${n++}`, "a3", alpha);
  db.getTeamDb().exec("DELETE FROM requests");
  const none = await api("POST", "/api/requests", "admin", audit());
  assert.deepEqual([none.status, none.data.answeredRecently], [409, 4]);
  assert.equal((await api("POST", "/api/requests", "admin", audit({ repeat: true }))).status, 400);
  const again = await api("POST", "/api/requests", "admin", audit({ repeat: true, reason: "The page was rewritten" }));
  assert.deepEqual([again.status, again.data.request.payload.total], [200, 4]);
});

test("a team member's Run audit goes to the queue too, from the app and from Claude", async () => {
  const res = await api("POST", "/api/crawl/start", "admin", { brandId: alpha, engines: ["gemini"] });
  assert.deepEqual([res.status, res.data.queued], [202, true]);
  assert.equal(runningBatches(), 0);
  assert.equal((await api("POST", "/api/crawl/start", "analyst", { brandId: alpha })).status, 403);
});

test("engines that are switched off, unknown or missing are refused with a reason", async () => {
  assert.equal((await api("POST", "/api/requests", "admin", audit({ engines: ["perplexity"] }))).status, 400);
  assert.equal((await api("POST", "/api/requests", "admin", audit({ engines: ["nope"] }))).status, 400);
  assert.equal((await api("POST", "/api/requests", "admin", { kind: "everything", brandId: alpha })).status, 400);
});

test("only the right roles ask, decide and see", async () => {
  for (const role of ROLE_IDS) {
    const res = await api("POST", "/api/requests", role, audit({ promptLimit: 1 }));
    assert.equal(res.status === 200, roleCan(role, "crawl.request") || roleCan(role, "crawl.run"), `${role} asks for an audit: ${res.status}`);
  }
  db.getTeamDb().exec("DELETE FROM requests");
  const { id } = (await api("POST", "/api/requests", "analyst", audit())).data.request;
  for (const role of ROLE_IDS.filter((r) => !roleCan(r, "crawl.run"))) assert.equal((await api("PATCH", "/api/requests", role, { id, action: "approve" })).status, 403, role);
  const ok = await api("PATCH", "/api/requests", "admin", { id, action: "approve" });
  assert.deepEqual([ok.status, ok.data.request.status, ok.data.request.decidedBy], [200, "queued", ROLES.admin.label]);
  assert.equal((await api("PATCH", "/api/requests", "admin", { id, action: "decline" })).status, 409, "decided once");
  assert.equal((await api("PATCH", "/api/requests", "analyst", { id, action: "cancel" })).data.request.status, "cancelled");
});

test("nobody reaches a client they were not given", async () => {
  assert.notEqual((await api("POST", "/api/requests", "analyst", audit({ brandId: beta }))).status, 200);
  const other = (await api("POST", "/api/requests", "admin", audit({ brandId: beta }))).data.request.id;
  assert.equal((await api("PATCH", "/api/requests", "analyst", { id: other, action: "support" })).status, 404);
  const task = (await api("POST", "/api/tasks", "admin", { brandId: beta, title: "Fix the page" })).data.task;
  assert.equal((await api("PATCH", "/api/tasks", "analyst", { id: task.id, version: 1, status: "done" })).status, 404);
  assert.equal((await api("DELETE", "/api/tasks", "analyst", { id: task.id })).status, 404);
  assert.equal((await api("GET", `/api/comments?brandId=${beta}&kind=question&id=b0`, "analyst")).status, 404);
  assert.equal((await api("GET", `/api/pulse?brandId=${beta}`, "analyst")).status, 404);
  // An id of one client under the name of another
  assert.equal((await api("POST", "/api/comments", "admin", { brandId: alpha, target: { kind: "question", id: "b0" }, body: "Hello" })).status, 404);
});

test("a suggested question is added once, by whoever may, and never twice", async () => {
  const text = "Which running shoes last longest?";
  const s = await api("POST", "/api/requests", "content", { kind: "questions", brandId: alpha, prompts: [text, "which  a shop is best number 0?", text] });
  assert.deepEqual([s.data.request.payload.prompts, s.data.leftOut.answered], [[text], 1]);
  const same = await api("POST", "/api/requests", "decision_maker", { kind: "questions", brandId: alpha, prompts: [text.toUpperCase()] });
  assert.equal(same.data.merged, true);
  const { id } = s.data.request;
  assert.equal((await api("PATCH", "/api/requests", "content", { id, action: "approve" })).status, 403);
  const both = await Promise.all([api("PATCH", "/api/requests", "root", { id, action: "approve" }), api("PATCH", "/api/requests", "admin", { id, action: "approve" })]);
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
  const count = db.getRawDb().prepare("SELECT COUNT(*) AS n FROM prompts WHERE query_text = ?").get(text) as { n: number };
  assert.equal(count.n, 1);
  assert.equal((await api("POST", "/api/requests", "content", { kind: "questions", brandId: alpha, prompts: [text] })).status, 409);
  db.getRawDb().prepare("DELETE FROM prompts WHERE query_text = ?").run(text);
});

test("a suggested competitor tracked in the meantime is not added again and stays open", async () => {
  const c = { kind: "competitor", brandId: alpha, name: "Contoso", domain: "https://www.contoso.example/shop" };
  const { id } = (await api("POST", "/api/requests", "content", c)).data.request;
  assert.equal((await api("POST", "/api/requests", "analyst", c)).data.merged, true);
  assert.equal((await api("POST", "/api/competitors", "root", { brandId: alpha, name: "Contoso", domain: "contoso.example" })).status, 200);
  assert.equal((await api("PATCH", "/api/requests", "admin", { id, action: "approve" })).status, 409);
  assert.equal(db.getRequest(id)!.status, "open");
  assert.equal((await api("PATCH", "/api/requests", "admin", { id, action: "decline", note: "Tracked already" })).data.request.note, "Tracked already");
  assert.equal((await api("POST", "/api/requests", "content", { ...c, domain: "alpha.example" })).status, 400);
  db.getRawDb().prepare("DELETE FROM competitors WHERE name = 'Contoso'").run();
});

test("a task exists once, and two people changing it at the same time are told", async () => {
  const t = { brandId: alpha, target: { kind: "question", id: "a0" }, title: "Write a comparison page", ownerEmail: emailOf("content"), due: "2026-12-31" };
  const first = await api("POST", "/api/tasks", "seo_lead", t);
  assert.equal(first.status, 200, JSON.stringify(first.data));
  const twin = await api("POST", "/api/tasks", "analyst", { ...t, title: " write a  COMPARISON page " });
  assert.equal(twin.status, 409);
  assert.match(twin.data.error, new RegExp(ROLES.content.label));
  const { id } = first.data.task;
  assert.equal((await api("PATCH", "/api/tasks", "content", { id, version: 1, status: "doing" })).status, 200);
  assert.equal((await api("PATCH", "/api/tasks", "analyst", { id, version: 1, status: "done" })).status, 409);
  assert.equal((await api("PATCH", "/api/tasks", "content", { id, version: 2, status: "done" })).status, 200);
  // Done: the same work may come up again, but then the old one cannot be reopened next to it
  assert.equal((await api("POST", "/api/tasks", "analyst", t)).status, 200);
  assert.equal((await api("PATCH", "/api/tasks", "content", { id, version: 3, status: "open" })).status, 409);
  for (const bad of [{ ownerEmail: "nobody@northwind.test" }, { ownerEmail: emailOf("viewer") }, { due: "2026-02-30" }, { title: "x" }]) assert.equal((await api("POST", "/api/tasks", "admin", { ...t, title: "Another", ...bad })).status, 400, JSON.stringify(bad));
  assert.equal((await api("DELETE", "/api/tasks", "content", { id })).status, 403);
  assert.equal((await api("DELETE", "/api/tasks", "admin", { id })).status, 200);
});

test("comments: written by those who may, deleted by their author or an admin", async () => {
  answer("run-1", "a0", alpha);
  const on = (kind: string, id: string) => ({ brandId: alpha, target: { kind, id }, body: "<b>Look</b> at this" });
  const c = await api("POST", "/api/comments", "content", on("question", "a0"));
  assert.equal(c.status, 200, JSON.stringify(c.data));
  assert.equal((await api("POST", "/api/comments", "viewer", on("question", "a0"))).status, 403);
  assert.equal((await api("POST", "/api/comments", "analyst", on("answer", "run-1"))).status, 200);
  for (const role of ROLE_IDS.filter((r) => roleCan(r, "collab") && !roleCan(r, "view.answers"))) assert.equal((await api("GET", `/api/comments?brandId=${alpha}&kind=answer&id=run-1`, role)).status, 404, role);
  const seen = await api("GET", `/api/comments?brandId=${alpha}&kind=question&id=a0`, "analyst");
  assert.deepEqual(seen.data.comments.map((x: Json) => [x.body, x.author, x.canDelete]), [["<b>Look</b> at this", ROLES.content.label, false]]);
  assert.equal((await api("DELETE", "/api/comments", "analyst", { id: c.data.id })).status, 403);
  assert.equal((await api("DELETE", "/api/comments", "content", { id: c.data.id })).status, 200);
});

test("the small live answer changes with the team's work and with audits, not on its own", async () => {
  const v = async (who: Role = "admin") => (await api("GET", `/api/pulse?brandId=${alpha}`, who)).data;
  const start = await v();
  assert.deepEqual(await v(), start);
  await api("POST", "/api/requests", "analyst", audit());
  const asked = await v();
  assert.notEqual(asked.v, start.v);
  assert.equal(asked.decisions, 1);
  assert.equal((await v("analyst")).decisions, 0);
  await api("POST", "/api/tasks", "seo_lead", { brandId: alpha, title: "Check the sources", ownerEmail: emailOf("analyst") });
  assert.equal((await v("analyst")).tasks, 1);
  const before = await v();
  answer("run-2", "a1", alpha);
  assert.deepEqual(await v(), before, "one answer of a running audit does not reload everyone's page");
  db.getRawDb().prepare("INSERT INTO crawl_batches (id, brand_id, status) VALUES ('new', ?, 'completed')").run(alpha);
  assert.notEqual((await v()).v, before.v);
  db.getRawDb().exec("DELETE FROM crawl_batches WHERE id = 'new'");
  // People who see only the summary are told nothing about the team's work
  const viewer = await v("viewer");
  assert.deepEqual([viewer.decisions, viewer.tasks], [0, 0]);
  await api("POST", "/api/tasks", "seo_lead", { brandId: alpha, title: "Something else" });
  assert.equal((await v("viewer")).v, viewer.v);
});

test("a kept report never changes, and only the right people keep or delete one", async () => {
  assert.equal((await api("POST", "/api/reports", "admin", { brandId: alpha, title: "December" })).status, 409, "nothing to report on");
  answer("run-3", "a0", alpha);
  assert.equal((await api("POST", "/api/reports", "viewer", { brandId: alpha, title: "December" })).status, 403);
  const kept = await api("POST", "/api/reports", "admin", { brandId: alpha, title: 'Dec "2026" / review' });
  assert.equal(kept.status, 200, JSON.stringify(kept.data));
  const { id } = kept.data.report;
  const read = async () => {
    const { res } = await api("GET", `/api/reports?id=${id}`, "viewer");
    assert.match(res.headers.get("content-disposition")!, /^attachment; filename="dec-2026-review-\d{4}-\d\d-\d\d\.md"$/);
    return res.text();
  };
  const text = await read();
  assert.match(text, /Alpha Shoes/);
  answer("run-4", "a1", alpha);
  assert.equal(await read(), text);
  const foreign = db.freezeReport({ brandId: beta, title: "Beta", markdown: "x", answers: 1, createdBy: "a", createdName: "A" });
  assert.equal((await api("GET", `/api/reports?id=${foreign.id}`, "client_guest")).status, 404);
  assert.equal((await api("DELETE", "/api/reports", "seo_lead", { id })).status, 403);
  assert.equal((await api("DELETE", "/api/reports", "admin", { id })).status, 200);
});

test("a change based on an outdated page is refused instead of undoing someone's work", async () => {
  assert.equal((await api("PATCH", "/api/prompts", "root", { brandId: alpha, id: "a3", active: false, expected: { active: true } })).status, 200);
  assert.equal((await api("PATCH", "/api/prompts", "admin", { brandId: alpha, id: "a3", active: false, expected: { active: true } })).status, 409);
  assert.equal((await api("PATCH", "/api/prompts", "admin", { brandId: alpha, id: "a3", active: true })).status, 200, "scripts without the check work as before");
});

test("the computer itself: tasks go under the listed admin, the team backup is a real database", async () => {
  await api("POST", "/api/tasks", "seo_lead", { brandId: alpha, title: "For the owner", ownerEmail: "root@northwind.test" });
  assert.equal((await api("GET", `/api/pulse?brandId=${alpha}`, "owner")).data.tasks, 1);
  assert.equal((await api("GET", "/api/backup?part=team", "seo_lead")).status, 403);
  const { res } = await api("GET", "/api/backup?part=team", "owner");
  assert.match(res.headers.get("content-disposition")!, /prismgeo-team-backup-/);
  const bytes = Buffer.from(await res.arrayBuffer());
  assert.equal(bytes.subarray(0, 15).toString(), "SQLite format 3");
});

test("deleting a client removes the team's work on it and nothing else", async () => {
  const gone = db.createBrand({ name: "Gamma Gear", domain: "gamma.example" } as Parameters<typeof db.createBrand>[0]).id;
  db.setActiveBrand(alpha);
  await api("POST", "/api/tasks", "admin", { brandId: gone, title: "Leaves with the client" });
  await api("POST", "/api/tasks", "admin", { brandId: alpha, title: "Stays" });
  assert.equal((await api("DELETE", "/api/brands", "owner", { id: gone })).status, 200);
  assert.deepEqual([db.listTasks(gone).length, db.listTasks(alpha).length], [0, 1]);
});

test("the report is calculated once per state of the data and again after any change", async () => {
  const { buildReport } = await import("../src/lib/report");
  const brand = db.getAllBrands().find((b) => b.id === alpha)!;
  answer("run-5", "a0", alpha);
  const first = buildReport(brand);
  assert.equal(buildReport(brand), first);
  answer("run-6", "a1", alpha);
  assert.equal(buildReport(brand).allAnswers, first.allAnswers + 1);
  db.getRawDb().prepare("UPDATE prompt_runs SET response_text = 'Nobody' WHERE id = 'run-6'").run();
  assert.ok(buildReport(brand));
  assert.equal(actors.can(null, "view.summary"), false);
});

test("how engines work and what is being asked stays with people who see the engines", async () => {
  const raw = db.getRawDb();
  raw
    .prepare("INSERT INTO crawl_batches (id, brand_id, status, created_at, finished_at, current_prompt, errors_json) VALUES ('shown', ?, 'completed', '2027-01-01T00:00:00Z', '2027-01-01T00:00:00Z', 'Which secret question', ?)")
    .run(alpha, JSON.stringify([{ engine: "gemini", promptId: "a0", kind: "error", message: "raw reason" }]));
  try {
    for (const role of ["viewer", "client_guest", "content"] as const) {
      const r = await api("GET", `/api/crawl/status?brandId=${alpha}`, role);
      assert.equal(r.status, 200);
      assert.doesNotMatch(JSON.stringify(r.data), /secret question|raw reason/);
    }
    assert.match(JSON.stringify((await api("GET", `/api/crawl/status?brandId=${alpha}`, "analyst")).data), /secret question.*|raw reason/);
  } finally {
    raw.exec("DELETE FROM crawl_batches WHERE id = 'shown'");
  }
});

test("an admin known only by address is never shown by that address", async () => {
  answer("r-admin", "a0", alpha);
  const r = await api("POST", "/api/reports", "root", { brandId: alpha, title: "January" });
  assert.ok(r.status < 300, JSON.stringify(r.data));
  const kept = db.getTeamDb().prepare("SELECT created_name FROM frozen_reports").get() as { created_name: string };
  assert.equal(kept.created_name, "Admin");
});

test("one person cannot fill the list of open requests", async () => {
  for (let i = 0; i < 30; i++) assert.ok((await api("POST", "/api/requests", "content", { brandId: alpha, kind: "questions", prompts: [`Where to buy shoes in town ${i}?`] })).status < 300);
  assert.equal((await api("POST", "/api/requests", "content", { brandId: alpha, kind: "questions", prompts: ["Where to buy one more pair?"] })).status, 429);
  assert.ok((await api("POST", "/api/requests", "analyst", { brandId: alpha, kind: "questions", prompts: ["Where to buy one more pair?"] })).status < 300);
});

test("open pages notice changed questions, also for a client without audits", async () => {
  const v = async () => (await api("GET", `/api/pulse?brandId=${gamma.id}`, "root")).data.v;
  const gamma = db.createBrand({ name: "Gamma Tea", domain: "gamma.example" } as Parameters<typeof db.createBrand>[0]);
  const raw = db.getRawDb();
  raw.prepare("INSERT INTO prompts (id, brand_id, query_text, intent_type, active) VALUES ('g0', ?, 'Which tea?', 'category', 1)").run(gamma.id);
  const first = await v();
  raw.prepare("UPDATE prompts SET query_text = 'Which green tea?' WHERE id = 'g0'").run();
  assert.notEqual(await v(), first);
});
