import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { ROLE_IDS, roleCan } from "@prismgeo/core";
import { FIRST_STEPS, PAGE_GUIDES, guideFor } from "../src/lib/guide";

const APP = path.join(__dirname, "..", "src", "app");
const source = (href: string) => fs.readFileSync(path.join(APP, href, "page.tsx"), "utf8");
const nav = fs.readFileSync(path.join(__dirname, "..", "src", "components", "Navigation.tsx"), "utf8");

test("every page in the menu has help, under the menu's name and with the page's own permission", () => {
  const items = [...nav.matchAll(/\{ label: "([^"]+)", href: "([^"]+)", icon: \w+, needs: "([^"]+)"/g)];
  assert.ok(items.length >= 13);
  for (const [, label, href, needs] of items) {
    const guide = guideFor(href);
    assert.ok(guide, `${label} has no entry in lib/guide.ts`);
    assert.deepEqual([guide.title, guide.href, guide.needs], [label, href, needs]);
  }
  assert.equal(PAGE_GUIDES.length, items.length, "no help for a page that is gone");
});

test("the first steps of a role only lead to pages it can open", () => {
  for (const role of ROLE_IDS)
    for (const step of FIRST_STEPS[role]) {
      const guide = guideFor(step.href);
      assert.ok(guide && roleCan(role, guide.needs), `${role}: ${step.href}`);
      assert.match(source(step.href), /requirePage\("/);
    }
});

test("help belongs to one page", () => {
  assert.equal(guideFor("/setup"), undefined);
  assert.equal(guideFor("/guide"), undefined);
  assert.equal(guideFor("/tasksomething"), undefined);
  assert.equal(guideFor("/")?.title, "Overview");
});
