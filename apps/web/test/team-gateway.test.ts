import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { isLocalRequest } from "../src/lib/team/access";

// The two Cloudflare parts of the team address, run here with a fake tunnel
type Fetcher = { fetch: (request: Request, env: Record<string, unknown>) => Promise<Response> };
const load = async (file: string): Promise<Fetcher> => {
  const source = fs.readFileSync(path.join(__dirname, "../../../deploy/team-gateway", file), "utf8");
  return ((await import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`)) as { default: Fetcher }).default;
};
const HOST = "northwind-geo.pages.dev";
const ask = (url = "/", init: RequestInit = {}) => new Request(`https://${HOST}${url}`, init);

test("the address refuses anything without a sign-in pass, on another host, or half set up", async () => {
  const pages = await load("pages/_worker.js");
  let passed = 0;
  const env = { TEAM_HOST: HOST, CONNECTOR: { fetch: async () => (passed++, new Response("ok")) } };
  assert.equal((await pages.fetch(ask(), env)).status, 403);
  assert.equal((await pages.fetch(new Request("https://abc123.northwind-geo.pages.dev/", { headers: { "cf-access-jwt-assertion": "x" } }), env)).status, 403);
  assert.equal((await pages.fetch(ask("/", { headers: { "cf-access-jwt-assertion": "x" } }), { TEAM_HOST: HOST })).status, 500);
  assert.equal(passed, 0);
  assert.equal((await pages.fetch(ask("/", { headers: { "cf-access-jwt-assertion": "x" } }), env)).status, 200);
  assert.equal(passed, 1);
});

test("what comes out of the tunnel never counts as the computer itself, whatever the client sent", async () => {
  const connector = await load("connector/worker.js");
  let got: Request | undefined;
  const env = { PRISMGEO: { fetch: async (r: Request) => ((got = r), new Response("ok")) } };
  const headers = { "cf-access-jwt-assertion": "pass", "cf-connecting-ip": "203.0.113.9", "x-forwarded-host": "localhost", "x-forwarded-for": "127.0.0.1", "x-forwarded-proto": "http", "x-prismgeo-gateway": "", "x-real-ip": "127.0.0.1", forwarded: "for=127.0.0.1", cookie: "a=b" };
  await connector.fetch(ask("/api/tasks?x=1&y=%2F", { method: "POST", headers, body: '{"a":1}' }), env);
  assert.equal(got!.url, "http://localhost/api/tasks?x=1&y=%2F");
  assert.equal(await got!.text(), '{"a":1}');
  const h = got!.headers;
  assert.deepEqual([h.get("x-prismgeo-gateway"), h.get("x-forwarded-host"), h.get("x-forwarded-proto"), h.get("x-forwarded-for"), h.get("x-real-ip"), h.get("forwarded"), h.get("cf-access-jwt-assertion"), h.get("cookie")], ["1", HOST, "https", "203.0.113.9", null, null, "pass", "a=b"]);
  // As the app sees it, also if Cloudflare dropped its own headers on the way
  const seen = new Headers({ host: "localhost:3333", "x-prismgeo-gateway": "1" });
  assert.equal(isLocalRequest(seen), false);
  assert.equal(isLocalRequest(new Headers({ host: "localhost:3333" })), true);
});

test("redirects stay on the team address, and a computer that is off gives a clear message", async () => {
  const connector = await load("connector/worker.js");
  const to = async (location: string) => (await connector.fetch(ask("/x"), { PRISMGEO: { fetch: async () => new Response(null, { status: 307, headers: { location } }) } })).headers.get("location");
  assert.equal(await to("http://localhost:3333/no-access?a=1"), `https://${HOST}/no-access?a=1`);
  assert.equal(await to("/no-access"), "/no-access");
  assert.equal(await to("https://example.com/"), "https://example.com/");
  const off = { PRISMGEO: { fetch: async () => { throw new Error("connection refused"); } } };
  const page = await connector.fetch(ask("/"), off);
  assert.equal(page.status, 503);
  assert.match(await page.text(), /not reachable/);
  const api = await connector.fetch(ask("/api/pulse"), off);
  assert.match(((await api.json()) as { error: string }).error, /not reachable/);
  assert.equal((await connector.fetch(ask("/"), { PRISMGEO: { fetch: async () => new Response("x", { status: 502 }) } })).status, 503);
});
