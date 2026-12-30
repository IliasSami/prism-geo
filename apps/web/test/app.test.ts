import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { ROLES, ROLE_IDS } from "@prismgeo/core";
import { appAddress, tabsFor } from "../src/lib/app";

/** The menu's pages with the permission each needs, read from the source: the component itself needs a browser. */
const NAV = [...fs.readFileSync(path.join(__dirname, "../src/components/Navigation.tsx"), "utf8").matchAll(/\{ label: "[^"]+", href: "([^"]+)", icon: \w+, needs: "([^"]+)"/g)].map((m) => [m[1], m[2]] as const);
const PUBLIC = path.join(__dirname, "..", "public");
const read = (name: string) => fs.readFileSync(path.join(PUBLIC, name));
const manifest = JSON.parse(read("manifest.webmanifest").toString()) as { icons: Array<{ src: string; sizes: string; purpose: string }>; shortcuts: Array<{ url: string }>; display: string; start_url: string };

test("the app can be installed: its own window, icons in the sizes they claim, shortcuts to real pages", () => {
  assert.equal(manifest.display, "standalone");
  for (const icon of manifest.icons) {
    const png = read(icon.src.slice(1));
    assert.equal(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`, icon.sizes, icon.src);
  }
  for (const [size, purpose] of [["192x192", "any"], ["512x512", "any"], ["512x512", "maskable"]]) assert.ok(manifest.icons.some((i) => i.sizes === size && i.purpose === purpose));
  const pages: string[] = NAV.map(([href]) => href);
  for (const s of manifest.shortcuts) assert.ok(pages.includes(s.url), s.url);
});

test("on Cloudflare the app's files are served without waking PrismGEO", () => {
  const worker = fs.readFileSync(path.join(PUBLIC, "../../../deploy/cloudflare/src/index.js"), "utf8");
  const listed = JSON.parse(`[${/APP_FILES = new Set\(\[(.*?)\]\)/.exec(worker)![1]}]`) as string[];
  assert.deepEqual(listed.map((f) => f.slice(1)).sort(), fs.readdirSync(PUBLIC).filter((f) => !f.startsWith(".")).sort());
});

test("offline: only opened pages get the offline page, and nothing but that page is kept", async () => {
  const handlers: Record<string, (event: unknown) => void> = {};
  const kept: string[] = [];
  let online = true;
  const page = { from: "network" };
  const offline = { from: "offline page" };
  vm.runInNewContext(read("sw.js").toString(), {
    URL,
    Request: class { constructor(public url: string) {} },
    Response: { error: () => ({ from: "error" }) },
    fetch: async () => { if (!online) throw new TypeError("offline"); return page; },
    caches: { open: async () => ({ add: async (r: { url: string }) => void kept.push(r.url) }), match: async () => offline, keys: async () => [], delete: async () => true },
    self: { addEventListener: (name: string, fn: (event: unknown) => void) => (handlers[name] = fn), skipWaiting: async () => {}, clients: { claim: async () => {} } },
  });
  let installed: Promise<unknown> = Promise.resolve();
  handlers.install({ waitUntil: (p: Promise<unknown>) => (installed = p) });
  await installed;
  const open = async (url: string, mode = "navigate") => {
    let answer: Promise<unknown> | null = null;
    handlers.fetch({ request: { url: `https://team.example${url}`, mode, method: "GET" }, respondWith: (p: Promise<unknown>) => (answer = p) });
    return answer && (await answer);
  };
  assert.equal(await open("/visibility"), page);
  online = false;
  assert.equal(await open("/visibility"), offline);
  // Signing in or out, downloads and data are never touched
  for (const [url, mode] of [["/api/backup", "navigate"], ["/cdn-cgi/access/logout", "navigate"], ["/api/pulse", "cors"], ["/visibility", "cors"]]) assert.equal(await open(url, mode), null, url);
  assert.deepEqual(kept, ["/offline.html"]);
});

test("the tabs on a phone: up to four, only pages the role may open", () => {
  const needs = new Map<string, string>(NAV);
  for (const role of ROLE_IDS)
    for (const team of [true, false]) {
      const tabs = tabsFor(ROLES[role].permissions, team);
      assert.ok(tabs.length >= 2 && tabs.length <= 4 && tabs.includes("/"), role);
      for (const href of tabs) assert.ok(ROLES[role].permissions.some((p) => p === needs.get(href)), `${role} ${href}`);
    }
  assert.equal(tabsFor(ROLES.admin.permissions, true)[0], "/today");
});

test("phones get an address only when it is secure", () => {
  assert.equal(appAddress("https://team.example/x"), "https://team.example");
  assert.equal(appAddress("http://localhost:3333"), null);
  assert.equal(appAddress(""), null);
});
