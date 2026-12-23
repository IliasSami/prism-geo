import { execFile } from "node:child_process";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "prismgeo-team-"));
process.env.PRISMGEO_DB_PATH = path.join(tmp, "data", "test.db");
process.env.PRISMGEO_LOG_FILE = "off";
const team = await import("../src/team");
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test("looking for people does not create the team file", () => {
  assert.deepEqual(team.listMembers(), []);
  assert.equal(team.getMemberByEmail("ada@example.com"), undefined);
  assert.equal(fs.existsSync(team.getTeamDbPath()), false);
});

test("people are found by address in any case, changed, and removed", () => {
  const m = team.addMember({ email: " Ada@Example.com ", name: "Ada", role: "analyst", brandIds: ["b1"] });
  assert.equal(m.email, "ada@example.com");
  assert.equal(team.getMemberByEmail("ADA@example.com")?.id, m.id);
  assert.throws(() => team.addMember({ email: "ada@example.com", name: "Twin", role: "viewer", brandIds: null }));
  assert.deepEqual(team.updateMember(m.id, { role: "seo_lead" })?.brandIds, ["b1"], "a field that is not sent stays");
  assert.equal(team.updateMember(m.id, { brandIds: null, active: false })?.brandIds, null);
  assert.equal(team.getMember(m.id)?.active, false);
  assert.equal(team.removeMember(m.id), true);
  assert.equal(team.getMember(m.id), undefined);
});

test("an unreadable client list means no clients, never all of them", () => {
  const m = team.addMember({ email: "bo@example.com", name: "Bo", role: "viewer", brandIds: ["b1"] });
  team.getTeamDb().prepare("UPDATE members SET brand_ids_json = ? WHERE id = ?").run("{oops", m.id);
  assert.deepEqual(team.getMember(m.id)?.brandIds, []);
});

test("activity is listed newest first", () => {
  for (const action of ["one", "two"]) team.recordActivity({ actorEmail: "bo@example.com", actorRole: "viewer", action, brandId: null, detail: null, status: 200 });
  assert.deepEqual(team.listActivity(5).map((a) => a.action), ["two", "one"]);
});

test("a team file from a newer version is refused, not changed", () => {
  const file = path.join(tmp, "newer.db");
  const db = new DatabaseSync(file);
  db.exec("PRAGMA user_version = 99");
  db.close();
  assert.throws(() => team.openTeamDatabase(file), /newer PrismGEO/);
});

test("a team file from the first version gets the newer tables and keeps its people", () => {
  const file = path.join(tmp, "first.db");
  const db = new DatabaseSync(file);
  db.exec("CREATE TABLE members (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL, role TEXT NOT NULL, brand_ids_json TEXT, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, last_seen_at TEXT); INSERT INTO members (id, email, name, role, created_at) VALUES ('m1', 'bo@example.com', 'Bo', 'viewer', 'x'); PRAGMA user_version = 1");
  db.close();
  const opened = team.openTeamDatabase(file);
  assert.equal((opened.prepare("SELECT COUNT(*) AS n FROM requests").get() as { n: number }).n, 0);
  assert.equal((opened.prepare("SELECT COUNT(*) AS n FROM members").get() as { n: number }).n, 1);
  opened.close();
});

test("several processes can create the team file at the same moment", async () => {
  const file = path.join(tmp, "race", "team.db");
  fs.mkdirSync(path.dirname(file));
  const code = `import(${JSON.stringify(new URL("../src/team.ts", import.meta.url).href)}).then((t) => t.openTeamDatabase(${JSON.stringify(file)}).close()).catch((e) => { console.error(e.message); process.exit(1); })`;
  const runs = await Promise.all(
    Array.from({ length: 6 }, () => new Promise<string>((done) => execFile(process.execPath, [...process.execArgv.filter((a) => !a.startsWith("--test")), "-e", code], (err, _out, stderr) => done(err ? stderr || err.message : ""))))
  );
  assert.deepEqual(runs, Array(6).fill(""));
});
