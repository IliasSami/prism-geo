import { test } from "node:test";
import assert from "node:assert/strict";
import { TOOL_PERMISSIONS } from "@prismgeo/mcp";
import { CLAUDE_ABILITIES, CLAUDE_CHANGES, claudeAddress, whoCan } from "../src/lib/claude";

test("the Claude page lists every tool once, with the permission the server asks for", () => {
  const listed = CLAUDE_ABILITIES.flatMap((a) => a.tools.map((t) => [t, a.needs] as const));
  assert.equal(new Set(listed.map(([t]) => t)).size, listed.length);
  assert.deepEqual(Object.fromEntries(listed), TOOL_PERMISSIONS);
  for (const tool of CLAUDE_CHANGES) assert.equal(whoCan(TOOL_PERMISSIONS[tool]), "Admin");
  assert.equal(whoCan("view.summary"), "Everyone");
});

test("the address for Claude exists only with a team login and https", () => {
  assert.equal(claudeAddress(true, "https://team.example/"), "https://team.example/api/mcp");
  assert.equal(claudeAddress(false, "https://team.example"), null);
  assert.equal(claudeAddress(true, "http://localhost:3333"), null);
  assert.equal(claudeAddress(true, "nonsense"), null);
  assert.equal(claudeAddress(true, ""), null);
});
