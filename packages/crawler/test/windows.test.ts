import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";

// Throwaway data directory; never the repo's data/ (profiles live next to the database)
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "prismgeo-windows-"));
process.env.PRISMGEO_DB_PATH = path.join(tmp, "data", "test.db");

const { chromium } = await import("playwright");
const { openCheckWindow, checkWindowState, closeCheckWindow } = await import("../src/engines/check-window");
const { openSignInWindow, closeSignInWindow, getProfileStatuses, visitorProfileDir, usableVisitorProfile, withProfileLock } = await import("../src/engines/profiles");

let browserAvailable = true;
try {
  await (await chromium.launch()).close();
} catch {
  browserAvailable = false;
}
const skip = !browserAvailable && "no Chromium installed";

// The same windows without a screen, and never the real sites: every page answers from here
let page = "<h1>Results</h1>";
let launches = 0;
let signIn: (() => Promise<void>) | null = null;
const launch = chromium.launchPersistentContext.bind(chromium);
(chromium as { launchPersistentContext: unknown }).launchPersistentContext = async (dir: string, opts: object) => {
  launches++;
  const context = await launch(dir, { ...opts, headless: true });
  await context.route(/^https:/, (r) => r.fulfill({ contentType: "text/html", body: "<h1>Sign in</h1>" }));
  signIn = () =>
    context.addCookies([{ name: "__Secure-1PSID", value: "test", domain: ".google.com", path: "/", secure: true, sameSite: "None", expires: Date.now() / 1000 + 86_400 }]);
  return context;
};
const server = http.createServer((_, res) => res.setHeader("content-type", "text/html").end(page));
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
after(() => server.close());

const until = async (what: () => boolean) => {
  for (let i = 0; i < 400 && !what(); i++) await new Promise((r) => setTimeout(r, 25));
  assert.ok(what(), "waited 10 s");
};

test("a check that is already gone closes the window by itself (seen live from a phone)", { skip }, async () => {
  page = "<h1>Results</h1>";
  assert.deepEqual(await openCheckWindow("google_aio", url, { pollMs: 50 }), { cleared: true });
  assert.deepEqual(checkWindowState("google_aio"), { open: false, cleared: false, shown: false });
  assert.equal(usableVisitorProfile("google_aio"), null, "nobody completed a check, so nothing is remembered");
});

test("a check still shown keeps the window open; it closes by itself once the check is completed", { skip }, async () => {
  page = "<h1>Our systems have detected unusual traffic</h1><script>setTimeout(() => (document.body.innerHTML = 'Results'), 1500)</script>";
  const window = openCheckWindow("google_aio", url, { pollMs: 50 });
  await until(() => checkWindowState("google_aio").shown);
  assert.equal(checkWindowState("google_aio").cleared, false);
  assert.deepEqual(await window, { cleared: true });
  assert.ok(usableVisitorProfile("google_aio"), "a completed check is remembered");
});

test("a window nobody uses closes after its time limit, and can be closed from elsewhere", { skip }, async () => {
  page = "<h1>Our systems have detected unusual traffic</h1>";
  assert.deepEqual(await openCheckWindow("google_aio", url, { pollMs: 50, maxMs: 1500 }), { cleared: false });
  const window = openCheckWindow("google_aio", url, { pollMs: 50 });
  await until(() => checkWindowState("google_aio").shown);
  await closeCheckWindow("google_aio");
  assert.deepEqual(await window, { cleared: false });
  // The profile is free again for the next audit
  assert.equal(await withProfileLock(visitorProfileDir("google_aio"), async () => "free", { waitMs: 1000 }), "free");
});

test("a window closed while an audit still uses the profile never opens", { skip }, async () => {
  const before = launches;
  let release = () => {};
  const audit = withProfileLock(visitorProfileDir("google_aio"), () => new Promise<void>((r) => (release = r)));
  const window = openCheckWindow("google_aio", url);
  assert.equal(checkWindowState("google_aio").open, true);
  await closeCheckWindow("google_aio");
  release();
  await audit;
  assert.deepEqual(await window, { cleared: false });
  assert.equal(launches, before);
});

test("a sign-in window closes by itself once signed in; one opened to switch accounts stays open", { skip }, async () => {
  const status = () => getProfileStatuses().find((s) => s.engine === "gemini" && s.account === "default")!;
  signIn = null;
  const window = openSignInWindow("gemini", "default", undefined, { pollMs: 50 });
  await until(() => status().connecting && signIn !== null);
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(status().connecting, true, "signed out: it waits");
  await signIn!();
  assert.deepEqual(await window, { signedIn: true });

  let closed = false;
  const again = openSignInWindow("gemini", "default", undefined, { pollMs: 50 }).finally(() => (closed = true));
  await until(() => status().signedInDetected);
  await new Promise((r) => setTimeout(r, 1000));
  assert.equal(closed, false, "already signed in when it opened: the person may be switching accounts");
  await closeSignInWindow("gemini");
  assert.deepEqual(await again, { signedIn: true });

  assert.deepEqual(await openSignInWindow("gemini", "default", undefined, { pollMs: 50, closeWhenSignedIn: true }), { signedIn: true });
});
