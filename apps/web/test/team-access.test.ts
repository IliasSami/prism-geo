import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type CryptoKey } from "jose";
import { PERMISSION_IDS, ROLE_IDS, ROLES, roleCan, type Permission, type Role } from "@prismgeo/core";

// Throwaway databases and a fictional login service; nothing here reaches the network
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "prismgeo-access-"));
process.env.PRISMGEO_DB_PATH = path.join(tmp, "data", "test.db");
process.env.PRISMGEO_LOG_FILE = "off";
process.env.PRISMGEO_ACCESS_TEAM_DOMAIN = "northwind.cloudflareaccess.com";
process.env.PRISMGEO_ACCESS_AUD = "aud-prismgeo";
process.env.PRISMGEO_ADMIN_EMAILS = "root@northwind.test";
delete process.env.PRISMGEO_HOST;
const ISSUER = "https://northwind.cloudflareaccess.com";
const TEAM_HOST = "geo.northwind.test";
const APP = path.join(__dirname, "..", "src", "app");

let db: typeof import("@prismgeo/db");
let access: typeof import("../src/lib/team/access");
let actors: typeof import("../src/lib/team/actor");
let policy: typeof import("../src/lib/team/policy");
let http: typeof import("../src/app/api/_lib/http");
let mcp: typeof import("@prismgeo/mcp");
let key: CryptoKey;
let strangerKey: CryptoKey;
let alpha: string;
let beta: string;

type Handler = (request: Request) => Promise<Response>;
const load = async (file: string) => (await import(`../src/app/api/${file}/route`)) as Record<string, Handler>;
const emailOf = (role: Role) => `${role}@northwind.test`;

async function pass(email: string | null, over: { key?: CryptoKey; aud?: string; iss?: string; exp?: string | number } = {}): Promise<string> {
  return new SignJWT(email ? { email } : {})
    .setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setIssuedAt()
    .setIssuer(over.iss ?? ISSUER)
    .setAudience(over.aud ?? "aud-prismgeo")
    .setExpirationTime(over.exp ?? "5m")
    .sign(over.key ?? key);
}

/** A request as it arrives through the tunnel. */
async function remote(method: string, url: string, who: string | null, body?: unknown, extra: Record<string, string> = {}): Promise<Request> {
  const headers: Record<string, string> = { host: TEAM_HOST, "cf-ray": "1", "cf-connecting-ip": "203.0.113.9", "content-type": "application/json", ...extra };
  if (who) headers["cf-access-jwt-assertion"] = await pass(who);
  return new Request(`http://${TEAM_HOST}${url}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
}
const local = (method: string, url: string, body?: unknown, extra: Record<string, string> = {}) =>
  new Request(`http://localhost:3333${url}`, { method, headers: { host: "localhost:3333", "content-type": "application/json", ...extra }, body: body === undefined ? undefined : JSON.stringify(body) });

before(async () => {
  db = await import("@prismgeo/db");
  access = await import("../src/lib/team/access");
  actors = await import("../src/lib/team/actor");
  policy = await import("../src/lib/team/policy");
  http = await import("../src/app/api/_lib/http");
  mcp = await import("@prismgeo/mcp");
  const pair = await generateKeyPair("RS256");
  key = pair.privateKey;
  strangerKey = (await generateKeyPair("RS256")).privateKey;
  access.setAccessKeys(ISSUER, createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "RS256" }] }));
  alpha = db.createBrand({ name: "Alpha Shoes", domain: "alpha.example" } as Parameters<typeof db.createBrand>[0]).id;
  beta = db.createBrand({ name: "Beta Bikes", domain: "beta.example" } as Parameters<typeof db.createBrand>[0]).id;
  db.setActiveBrand(beta);
  for (const role of ROLE_IDS) db.addMember({ email: emailOf(role), name: ROLES[role].label, role, brandIds: role === "client_guest" ? [alpha] : null });
});
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const files = (dir: string, name: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name), name) : e.name === name ? [path.join(dir, e.name)] : []));

test("every API route has an access rule and goes through the guard, and no rule is left over", () => {
  const seen = new Set<string>();
  for (const file of files(path.join(APP, "api"), "route.ts")) {
    const url = `/api/${path.relative(path.join(APP, "api"), path.dirname(file))}`;
    if (policy.SELF_GUARDED.includes(url)) continue;
    const source = fs.readFileSync(file, "utf8");
    for (const [, method] of source.matchAll(/export (?:const|async function|function) (GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b/g)) {
      assert.match(source, new RegExp(`export const ${method} = route\\(`), `${method} ${url} must use route()`);
      assert.ok(policy.ruleFor(method, url), `${method} ${url} has no rule in lib/team/policy.ts`);
      seen.add(`${method} ${url}`);
    }
  }
  assert.deepEqual(Object.keys(policy.API_RULES).filter((k) => !seen.has(k)), []);
});

test("every page checks who is asking before it reads anything", () => {
  for (const file of files(APP, "page.tsx")) {
    if (file.includes("no-access")) continue;
    const source = fs.readFileSync(file, "utf8");
    assert.match(source, /export default async function \w+\((?:[^{]|\{[^)]*\})*\) \{\n\s*(?:const actor = )?await requirePage\("/, path.relative(APP, file));
  }
});

test("every role against every API route: exactly what the role table says", async () => {
  let checked = 0;
  for (const [rule, { needs }] of Object.entries(policy.API_RULES)) {
    const [method, url] = rule.split(" ");
    let ran = 0;
    const guarded = http.route("probe", async (_request: Request) => (ran++, Response.json({ ok: true })));
    for (const role of ROLE_IDS) {
      const expected = roleCan(role, needs);
      const before = ran;
      const res = await guarded(await remote(method, url, emailOf(role)));
      assert.equal(res.status, expected ? 200 : 403, `${role}: ${rule}`);
      assert.equal(ran - before, expected ? 1 : 0, `${role}: ${rule} must ${expected ? "" : "not "}run`);
      checked++;
    }
    assert.equal((await guarded(await remote(method, url, null))).status, 401, `nobody: ${rule}`);
    assert.equal((await guarded(await remote(method, url, "stranger@northwind.test"))).status, 401, `stranger: ${rule}`);
  }
  assert.equal(checked, Object.keys(policy.API_RULES).length * ROLE_IDS.length);
});

test("a route without a rule is refused, also on this computer", async () => {
  const guarded = http.route("probe", (_request: Request) => Response.json({ ok: true }));
  assert.equal((await guarded(local("GET", "/api/new-thing"))).status, 403);
  assert.equal((await guarded(local("GET", "/api/constructor"))).status, 403);
  assert.equal((await (guarded as unknown as () => Promise<Response>)()).status, 403);
});

test("only a genuine, current pass for this app is accepted", async () => {
  const who = async (token: string | null, extra: Record<string, string> = {}) =>
    actors.resolveActor(new Headers({ host: TEAM_HOST, "cf-ray": "1", ...(token ? { "cf-access-jwt-assertion": token } : {}), ...extra }));
  const admin = emailOf("admin");
  assert.equal((await who(await pass(admin)))?.role, "admin");
  assert.equal((await who(await pass(admin.toUpperCase())))?.role, "admin");
  assert.equal(await who(null), null);
  assert.equal(await who("not.a.token"), null);
  assert.equal(await who(await pass(admin, { key: strangerKey })), null, "signed by someone else");
  assert.equal(await who(await pass(admin, { aud: "another-app" })), null, "for another app");
  assert.equal(await who(await pass(admin, { iss: "https://evil.cloudflareaccess.com" })), null, "from another team");
  assert.equal(await who(await pass(admin, { exp: Math.floor(Date.now() / 1000) - 60 })), null, "expired");
  assert.equal(await who(await pass(null)), null, "without an address");
  assert.equal(await who(null, { "cf-access-authenticated-user-email": admin }), null, "the plain header proves nothing");
  const unsigned = `${Buffer.from('{"alg":"none"}').toString("base64url")}.${Buffer.from(JSON.stringify({ email: admin, aud: "aud-prismgeo", iss: ISSUER, exp: 9999999999 })).toString("base64url")}.`;
  assert.equal(await who(unsigned), null, "unsigned");
  assert.equal((await who(await pass("root@northwind.test")))?.role, "admin", "listed in PRISMGEO_ADMIN_EMAILS");
});

test("only addresses that end in the company domain can sign in", async () => {
  const domains = (named: string | undefined, admins?: string) => access.companyDomains({ PRISMGEO_TEAM_DOMAINS: named, PRISMGEO_ADMIN_EMAILS: admins });
  assert.deepEqual(domains("Northwind.test, @partner.test"), ["northwind.test", "partner.test"]);
  assert.deepEqual(domains(undefined, "a@northwind.test,b@northwind.test"), ["northwind.test"], "from the admins when nothing is named");
  assert.deepEqual(domains("partner.test", "a@northwind.test"), ["partner.test"], "a named list replaces the admins' domains");
  assert.deepEqual(domains("gmail.com", "me@outlook.com"), [], "public mail services are never a company");
  assert.deepEqual(domains(undefined, "me@gmail.com"), []);
  assert.deepEqual(domains("*,com,.test,@"), [], "nothing that would match everyone");
  assert.deepEqual(access.adminEmails({ PRISMGEO_TEAM_DOMAINS: "northwind.test", PRISMGEO_ADMIN_EMAILS: "a@northwind.test,me@home.example" }), ["a@northwind.test"]);

  // On the list, with a genuine pass, and still refused
  const outside = ["x@gmail.com", "x@northwind.test.evil.example", "x@evilnorthwind.test", "x@mail.northwind.test", "x@northwind.test@evil.example", "northwind.test"];
  for (const email of outside) {
    if (email.includes("@")) db.addMember({ email, name: "Outside", role: "admin", brandIds: null });
    const headers = new Headers({ host: TEAM_HOST, "cf-ray": "1", "cf-access-jwt-assertion": await pass(email) });
    assert.equal(await actors.resolveActor(headers), null, email);
  }
  for (const m of db.listMembers().filter((x) => x.name === "Outside")) db.removeMember(m.id);

  const members = await load("team/members");
  const add = (email: string) => members.POST(local("POST", "/api/team/members", { name: "Eve", email, role: "viewer" }));
  const refused = await add("eve@gmail.com");
  assert.equal(refused.status, 400);
  assert.match(((await refused.json()) as { error: string }).error, /@northwind\.test/);
  assert.equal((await add("eve@northwind.test")).status, 200);
  db.removeMember(db.getMemberByEmail("eve@northwind.test")!.id);

  // Without any company domain the team address is closed, not open
  const admins = process.env.PRISMGEO_ADMIN_EMAILS;
  delete process.env.PRISMGEO_ADMIN_EMAILS;
  try {
    assert.equal(await actors.resolveActor((await remote("GET", "/api/brands", emailOf("admin"))).headers), null);
    assert.equal((await add("eve@northwind.test")).status, 400);
  } finally {
    process.env.PRISMGEO_ADMIN_EMAILS = admins;
  }
});

test("an admin on another device can check, close and dismiss a request without a window in sight", async () => {
  const { raiseActionRequest, getActionRequest } = await import("@prismgeo/crawler");
  const actions = await load("actions");
  const act = async (id: string, action: string) => actions.POST(await remote("POST", "/api/actions", emailOf("admin"), { id, action }));
  const check = raiseActionRequest({ brandId: null, batchId: null, engine: "google_aio", kind: "human_check", promptIds: ["p-1"] });
  assert.doesNotMatch(check.message, /close the window/i, "the text no longer sends people to a window they cannot see");
  assert.equal((await act(check.id, "verify")).status, 400, "a human check can only be seen in a window");
  assert.equal((await act(check.id, "close")).status, 200);
  assert.equal(getActionRequest(check.id)!.status, "open", "closing the window does not claim the check is done");
  const signIn = raiseActionRequest({ brandId: null, batchId: null, engine: "copilot", kind: "sign_in" });
  assert.equal((await act(signIn.id, "verify")).status, 409, "nothing saved: still open");
  assert.equal(getActionRequest(signIn.id)!.status, "open");
  for (const r of [check, signIn]) assert.equal((await act(r.id, "dismiss")).status, 200);
  assert.equal(getActionRequest(check.id)!.status, "dismissed");
  const sessions = await load("engines/sessions");
  assert.equal((await sessions.POST(await remote("POST", "/api/engines/sessions", emailOf("admin"), { engine: "gemini", action: "close" }))).status, 409, "no window open");
});

test("the Claude setup never offers the shared token through the team address", async () => {
  const connector = await load("connector");
  const text = await (await connector.GET(await remote("GET", "/api/connector", emailOf("admin")))).text();
  const info = JSON.parse(text) as { teamLogin: boolean; computer: unknown };
  assert.deepEqual([info.teamLogin, info.computer], [true, null]);
  assert.ok(!text.includes(mcp.getConnectorToken()));
  // On the computer itself the token is there, for the local address only
  const own = (await (await connector.GET(local("GET", "/api/connector"))).json()) as { computer: { claudeCode: string; httpUrl: string } };
  assert.ok(own.computer.httpUrl.startsWith("http://localhost:") && own.computer.claudeCode.includes(mcp.getConnectorToken()) && !own.computer.claudeCode.includes(TEAM_HOST));
});

test("this computer keeps working without a login; anything that came through a tunnel does not count as it", () => {
  const is = (headers: Record<string, string>, env: Record<string, string> = {}) => access.isLocalRequest(new Headers(headers), env);
  assert.equal(is({ host: "localhost:3333" }), true);
  assert.equal(is({ host: "127.0.0.1:3333", "x-forwarded-host": "127.0.0.1:3333", "x-forwarded-for": "::ffff:127.0.0.1" }), true);
  assert.equal(is({ host: "[::1]:3333" }), true);
  assert.equal(is({}), false);
  assert.equal(is({ host: TEAM_HOST }), false);
  assert.equal(is({ host: "localhost:3333", "x-forwarded-host": TEAM_HOST }), false);
  assert.equal(is({ host: "localhost:3333", "x-forwarded-for": "203.0.113.9" }), false);
  for (const h of ["cf-ray", "cf-connecting-ip", "cf-visitor", "cdn-loop", "cf-access-jwt-assertion"]) assert.equal(is({ host: "localhost:3333", [h]: "x" }), false, h);
  assert.equal(is({ host: "localhost:3333" }, { PRISMGEO_HOST: "0.0.0.0" }), false, "open to the network: Host proves nothing");
});

test("half a login setup locks the remote side instead of opening it", async () => {
  const aud = process.env.PRISMGEO_ACCESS_AUD;
  delete process.env.PRISMGEO_ACCESS_AUD;
  try {
    const headers = new Headers({ host: TEAM_HOST, "cf-ray": "1", "cf-access-jwt-assertion": await pass(emailOf("admin")) });
    assert.equal(await actors.resolveActor(headers), null);
    assert.equal((await actors.resolveActor(new Headers({ host: "localhost" })))?.kind, "owner");
  } finally {
    process.env.PRISMGEO_ACCESS_AUD = aud;
  }
});

test("without a login setup every request is the single user, as before", async () => {
  const { PRISMGEO_ACCESS_AUD: aud, PRISMGEO_ACCESS_TEAM_DOMAIN: domain } = process.env;
  delete process.env.PRISMGEO_ACCESS_AUD;
  delete process.env.PRISMGEO_ACCESS_TEAM_DOMAIN;
  try {
    const actor = await actors.resolveActor(new Headers({ host: "geo.lan" }));
    assert.deepEqual([actor?.kind, actor?.role, actor?.brandIds], ["owner", "admin", null]);
    // Through the team address it stays closed: a forgotten login setup must not open it to everyone
    assert.equal(await actors.resolveActor(new Headers({ host: "geo.lan", "x-prismgeo-gateway": "1" })), null);
  } finally {
    process.env.PRISMGEO_ACCESS_AUD = aud;
    process.env.PRISMGEO_ACCESS_TEAM_DOMAIN = domain;
  }
});

test("switching off, removing or changing a person counts from their next request", async () => {
  const m = db.addMember({ email: "temp@northwind.test", name: "Temp", role: "analyst", brandIds: null });
  const role = async () => (await actors.resolveActor((await remote("GET", "/api/brands", m.email)).headers))?.role;
  assert.equal(await role(), "analyst");
  db.updateMember(m.id, { role: "viewer" });
  assert.equal(await role(), "viewer");
  db.updateMember(m.id, { active: false });
  assert.equal(await role(), undefined);
  db.updateMember(m.id, { active: true, role: "superuser" });
  assert.equal(await role(), undefined, "an unknown role opens nothing");
  db.removeMember(m.id);
  assert.equal(await role(), undefined);
});

test("a person limited to some clients cannot see or reach another one", async () => {
  const guest = emailOf("client_guest");
  const brands = await load("brands");
  const list = (await (await brands.GET(await remote("GET", "/api/brands", guest))).json()) as { brands: Array<{ id: string }> };
  assert.deepEqual(list.brands.map((b) => b.id), [alpha]);
  assert.ok(!JSON.stringify(list).includes(beta), "the other client is not named anywhere in the answer");

  const competitors = await load("competitors");
  assert.equal((await competitors.GET(await remote("GET", `/api/competitors?brandId=${beta}`, guest))).status, 404);
  const own = await (await competitors.GET(await remote("GET", "/api/competitors", guest, undefined, { cookie: `prism_active_brand=${beta}` }))).json();
  assert.equal((own as { brandId: string }).brandId, alpha, "a cookie or server default for another client is ignored");

  const exporter = await load("export");
  assert.equal((await exporter.GET(await remote("GET", `/api/export?type=report&format=md&brandId=${beta}`, guest))).status, 404);
  const active = await load("brands/active");
  assert.equal((await active.POST(await remote("POST", "/api/brands/active", guest, { brandId: beta }))).status, 404);

  db.getRawDb().prepare("INSERT INTO crawl_batches (id, brand_id, status) VALUES ('batch-beta', ?, 'completed')").run(beta);
  const status = await load("crawl/status");
  assert.equal((await status.GET(await remote("GET", "/api/crawl/status?batchId=batch-beta", guest))).status, 404);
  assert.notEqual((await status.GET(await remote("GET", "/api/crawl/status?batchId=batch-beta", emailOf("viewer")))).status, 404);

  const lead = db.addMember({ email: "lead2@northwind.test", name: "Lead", role: "seo_lead", brandIds: [alpha] });
  const requests = await load("requests");
  assert.equal((await requests.POST(await remote("POST", "/api/requests", lead.email, { kind: "audit", brandId: beta }))).status, 404);
});

test("a guest without a client list sees no client", async () => {
  const m = db.addMember({ email: "guest2@northwind.test", name: "Guest", role: "client_guest", brandIds: null });
  assert.deepEqual((await actors.resolveActor((await remote("GET", "/api/brands", m.email)).headers))?.brandIds, []);
});

test("a teammate's choice of client does not change the server-wide one", async () => {
  const active = await load("brands/active");
  assert.equal((await active.POST(await remote("POST", "/api/brands/active", emailOf("viewer"), { brandId: alpha }))).status, 200);
  assert.equal(db.getActiveBrand()?.id, beta);
  assert.equal((await active.POST(local("POST", "/api/brands/active", { brandId: alpha }))).status, 200);
  assert.equal(db.getActiveBrand()?.id, alpha);
  db.setActiveBrand(beta);
});

test("the summary report is open to viewers; raw data needs the export permission", async () => {
  const exporter = await load("export");
  const get = async (role: Role, type: string) => (await exporter.GET(await remote("GET", `/api/export?type=${type}&format=${type === "report" ? "md" : "json"}`, emailOf(role)))).status;
  assert.equal(await get("viewer", "report"), 200);
  assert.equal(await get("viewer", "citations"), 403);
  assert.equal(await get("content", "full"), 403);
  assert.equal(await get("analyst", "citations"), 200);
});

test("role preview only takes rights away and only for admins", async () => {
  const role = async (who: string, preview: string) => (await actors.resolveActor((await remote("GET", "/api/brands", who, undefined, { cookie: `prism_preview_role=${preview}` })).headers))?.role;
  assert.equal(await role(emailOf("admin"), "viewer"), "viewer");
  assert.equal(await role(emailOf("admin"), "nonsense"), "admin");
  assert.equal(await role(emailOf("viewer"), "admin"), "viewer");
  const preview = await load("team/preview");
  const end = await preview.POST(local("POST", "/api/team/preview", { role: null }, { cookie: "prism_preview_role=viewer" }));
  assert.equal(end.status, 200, "a preview can always be ended");
  assert.equal((await preview.POST(await remote("POST", "/api/team/preview", emailOf("founder"), { role: "viewer" }))).status, 403);
  const settings = await load("settings");
  assert.equal((await settings.GET(local("GET", "/api/settings", undefined, { cookie: "prism_preview_role=viewer" }))).status, 403, "the preview is enforced, not only drawn");
});

test("people: add, refuse nonsense, protect yourself", async () => {
  const members = await load("team/members");
  const admin = emailOf("admin");
  const post = async (body: unknown) => members.POST(await remote("POST", "/api/team/members", admin, body));
  const ok = await post({ name: "Cy", email: "CY@northwind.test", role: "analyst" });
  assert.equal(ok.status, 200);
  const cy = ((await ok.json()) as { member: { id: string; email: string } }).member;
  assert.equal(cy.email, "cy@northwind.test");
  assert.equal((await post({ name: "Cy", email: "cy@northwind.test", role: "viewer" })).status, 409);
  assert.equal((await post({ name: "Di", email: "not-an-address", role: "viewer" })).status, 400);
  assert.equal((await post({ name: "Di", email: "di@northwind.test", role: "owner" })).status, 400);
  assert.equal((await post({ name: "Di", email: "di@northwind.test", role: "client_guest" })).status, 400);
  assert.equal((await post({ name: "Di", email: "di@northwind.test", role: "viewer", brandIds: ["gone"] })).status, 400);
  const patch = async (body: unknown) => (await members.PATCH(await remote("PATCH", "/api/team/members", admin, body))).status;
  assert.equal(await patch({ id: cy.id, role: "client_guest" }), 400);
  assert.equal(await patch({ id: cy.id, role: "client_guest", brandIds: [alpha] }), 200);
  const self = db.getMemberByEmail(admin)!;
  assert.equal(await patch({ id: self.id, role: "viewer" }), 409);
  assert.equal((await members.DELETE(await remote("DELETE", "/api/team/members", admin, { id: self.id }))).status, 409);
  assert.equal((await members.DELETE(await remote("DELETE", "/api/team/members", admin, { id: cy.id }))).status, 200);
  assert.equal(db.listActivity(1)[0].detail, "cy@northwind.test", "the log says who was removed");
});

test("the activity log records who did what, refusals included, and never what was sent", async () => {
  const competitors = await load("competitors");
  const lead = emailOf("seo_lead");
  const admin = emailOf("admin");
  await competitors.POST(await remote("POST", "/api/competitors", admin, { brandId: alpha, name: "Gamma", domain: "gamma-secret.example" }));
  const settings = await load("settings");
  await settings.POST(await remote("POST", "/api/settings", lead, { apiKeys: { openai: "sk-secret" } }));
  const [refused, added] = db.listActivity(2);
  assert.deepEqual([added.actorEmail, added.action, added.brandId, added.status], [admin, "Added a competitor", alpha, 200]);
  assert.deepEqual([refused.actorEmail, refused.action, refused.status], [lead, "Changed settings", 403]);
  assert.ok(!JSON.stringify(db.listActivity(100)).includes("secret"));
});

const rpc = (method: string, params: object = {}) => ({ jsonrpc: "2.0", id: 1, method, params });
const mcpHeaders = { accept: "application/json, text/event-stream" };

test("Claude gets exactly the tools the person's role allows", async () => {
  const route = await load("mcp");
  for (const role of ROLE_IDS) {
    const res = await route.POST(await remote("POST", "/api/mcp", emailOf(role), rpc("tools/list"), mcpHeaders));
    assert.equal(res.status, 200, role);
    const names = ((await res.json()) as { result?: { tools: Array<{ name: string }> } }).result?.tools.map((t) => t.name).sort() ?? [];
    const expected = Object.entries(mcp.TOOL_PERMISSIONS).filter(([, p]) => roleCan(role, p as Permission)).map(([n]) => n).sort();
    assert.deepEqual(names, expected, role);
  }
  const limited = await route.POST(await remote("POST", "/api/mcp", "lead2@northwind.test", rpc("tools/list"), mcpHeaders));
  const names = ((await limited.json()) as { result: { tools: Array<{ name: string }> } }).result.tools.map((t) => t.name);
  assert.ok(names.includes("list_runs") && !names.includes("query_database"), "no free SQL for people limited to some clients");
});

test("Claude cannot call a tool the role lacks, or read another client", async () => {
  const route = await load("mcp");
  const call = async (who: string, name: string, args: object) => {
    const res = await route.POST(await remote("POST", "/api/mcp", who, rpc("tools/call", { name, arguments: args }), mcpHeaders));
    return JSON.stringify(await res.json());
  };
  assert.match(await call(emailOf("viewer"), "start_crawl", {}), /not found|disabled/i);
  assert.match(await call(emailOf("viewer"), "query_database", { sql: "SELECT 1" }), /not found|disabled/i);
  assert.match(await call("lead2@northwind.test", "list_prompts", { brand_id: beta }), /No brand with id/);
  const overview = await call(emailOf("client_guest"), "get_workspace_overview", {});
  assert.ok(overview.includes("Alpha Shoes") && !overview.includes("Beta Bikes") && !overview.includes("apiKeysSaved"));
});

test("through the team address the shared connector token is not enough; on this computer it still is", async () => {
  const route = await load("mcp");
  const { getConnectorToken } = mcp;
  const bearer = { ...mcpHeaders, authorization: `Bearer ${getConnectorToken()}` };
  assert.equal((await route.POST(await remote("POST", "/api/mcp", null, rpc("tools/list"), bearer))).status, 401);
  assert.equal((await route.POST(await remote("POST", "/api/mcp", emailOf("admin"), rpc("tools/list"), { ...mcpHeaders, "sec-fetch-site": "cross-site" }))).status, 403);
  assert.equal((await route.POST(await remote("POST", "/api/mcp", emailOf("admin"), rpc("tools/list"), { ...mcpHeaders, origin: "https://evil.example" }))).status, 403);
  const res = await route.POST(local("POST", "/api/mcp", rpc("tools/list"), bearer));
  assert.equal(((await res.json()) as { result: { tools: unknown[] } }).result.tools.length, Object.keys(mcp.TOOL_PERMISSIONS).length);
  assert.equal((await route.POST(local("POST", "/api/mcp", rpc("tools/list"), mcpHeaders))).status, 401);
});

test("only admins control crawling and what is measured: every route and Claude tool that could", async () => {
  for (const role of ROLE_IDS.filter((r) => r !== "admin")) for (const p of ["crawl.run", "tracking.manage"] as const) assert.equal(roleCan(role, p), false, `${role} ${p}`);
  const closed = Object.keys(policy.API_RULES).filter((k) => /^(POST|PATCH|DELETE) \/api\/(crawl|autopilot|engines|prompts|competitors|capture|settings|actions|reanalyze|setup|brands$)/.test(k));
  assert.ok(closed.length >= 15, closed.join());
  for (const k of closed) for (const role of ROLE_IDS.filter((r) => r !== "admin")) assert.equal(roleCan(role, policy.API_RULES[k].needs), false, `${role}: ${k}`);
  // The same routes for real, with a valid sign-in
  for (const [url, body] of [["crawl/start", { brandId: alpha }], ["crawl/stop", { batchId: "x" }], ["capture", {}], ["prompts", { brandId: alpha, prompts: ["Where to buy shoes?"] }]] as const)
    for (const role of ["founder", "seo_lead", "analyst"] as const) assert.equal((await (await load(url)).POST(await remote("POST", `/api/${url}`, emailOf(role), body))).status, 403, `${role} ${url}`);
  for (const tool of ["start_crawl", "add_prompts", "set_prompt_active", "add_competitor", "calibrate_location"]) for (const role of ROLE_IDS.filter((r) => r !== "admin")) assert.equal(roleCan(role, mcp.TOOL_PERMISSIONS[tool]), false, `${role} ${tool}`);
});

test("admins can do everything and nobody else can manage people, settings or clients", () => {
  for (const p of PERMISSION_IDS) assert.ok(roleCan("admin", p), p);
  for (const role of ROLE_IDS.filter((r) => r !== "admin")) for (const p of ["team.manage", "settings.manage", "clients.manage"] as const) assert.equal(roleCan(role, p), false, `${role} ${p}`);
});
