import { DatabaseSync } from "node:sqlite";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ensurePrivateDir, getDbPath, nowIso, restrictFile } from "./client";

/**
 * People and their activity, in team.db next to the main database. A separate file on purpose:
 * an older build refuses a main database with a newer schema, so keeping this out of it means the
 * previous build can always be put back. The SQL tool and exports only read the main database,
 * so they never reach it.
 */
const TEAM_SCHEMA_VERSION = 1;

export interface TeamMember {
  id: string;
  /** Lower case; the address the person signs in with. */
  email: string;
  name: string;
  role: string;
  /** Clients the person may see; null = all of them. */
  brandIds: string[] | null;
  active: boolean;
  createdAt: string;
  lastSeenAt: string | null;
}

export interface ActivityEntry {
  id: number;
  at: string;
  actorEmail: string;
  actorRole: string;
  action: string;
  brandId: string | null;
  detail: string | null;
  /** HTTP status of the request: 2xx done, 403 refused. */
  status: number;
}

export function getTeamDbPath(): string {
  return path.join(path.dirname(getDbPath()), "team.db");
}

export function openTeamDatabase(file: string): DatabaseSync {
  ensurePrivateDir(path.dirname(file));
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;");
  const version = () => Number((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version);
  if (version() > TEAM_SCHEMA_VERSION) {
    const found = version();
    db.close();
    throw new Error(`team.db was written by a newer PrismGEO (schema v${found}; this build knows v${TEAM_SCHEMA_VERSION}). Upgrade PrismGEO before opening it.`);
  }
  if (version() < 1) {
    db.exec("BEGIN IMMEDIATE");
    try {
      // IF NOT EXISTS: two processes may create the file at the same moment
      db.exec(`
        CREATE TABLE IF NOT EXISTS members (
          id TEXT PRIMARY KEY,
          email TEXT NOT NULL UNIQUE,
          name TEXT NOT NULL,
          role TEXT NOT NULL,
          brand_ids_json TEXT,
          active INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL,
          last_seen_at TEXT
        );
        CREATE TABLE IF NOT EXISTS activity (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          at TEXT NOT NULL,
          actor_email TEXT NOT NULL,
          actor_role TEXT NOT NULL,
          action TEXT NOT NULL,
          brand_id TEXT,
          detail TEXT,
          status INTEGER NOT NULL
        );
        PRAGMA user_version = 1;
      `);
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  }
  for (const f of [file, `${file}-wal`, `${file}-shm`]) restrictFile(f);
  return db;
}

// On globalThis for the same reason as the main connection: one per process, not per route bundle
const g = globalThis as typeof globalThis & { __prismTeamDb?: DatabaseSync };
export function getTeamDb(): DatabaseSync {
  return (g.__prismTeamDb ??= openTeamDatabase(getTeamDbPath()));
}

/** The team file exists. Pages that only look must not create it on installs that never use it. */
export function teamDbExists(): boolean {
  return Boolean(g.__prismTeamDb) || fs.existsSync(getTeamDbPath());
}

type Row = Record<string, string | number | null>;

function toMember(r: Row): TeamMember {
  let brandIds: string[] | null = null;
  if (r.brand_ids_json !== null) {
    try {
      const parsed: unknown = JSON.parse(String(r.brand_ids_json));
      brandIds = Array.isArray(parsed) ? parsed.map(String) : [];
    } catch {
      brandIds = []; // unreadable limits mean no clients, never all of them
    }
  }
  return {
    id: String(r.id),
    email: String(r.email),
    name: String(r.name),
    role: String(r.role),
    brandIds,
    active: r.active === 1,
    createdAt: String(r.created_at),
    lastSeenAt: r.last_seen_at === null ? null : String(r.last_seen_at),
  };
}

export const normalizeEmail = (email: string) => email.trim().toLowerCase();

export function listMembers(): TeamMember[] {
  if (!teamDbExists()) return [];
  return (getTeamDb().prepare("SELECT * FROM members ORDER BY active DESC, name COLLATE NOCASE").all() as Row[]).map(toMember);
}

export function getMember(id: string): TeamMember | undefined {
  const row = getTeamDb().prepare("SELECT * FROM members WHERE id = ?").get(id) as Row | undefined;
  return row && toMember(row);
}

export function getMemberByEmail(email: string): TeamMember | undefined {
  if (!teamDbExists()) return undefined;
  const row = getTeamDb().prepare("SELECT * FROM members WHERE email = ?").get(normalizeEmail(email)) as Row | undefined;
  return row && toMember(row);
}

export function addMember(input: { email: string; name: string; role: string; brandIds: string[] | null }): TeamMember {
  const id = `mem-${crypto.randomBytes(8).toString("hex")}`;
  getTeamDb()
    .prepare("INSERT INTO members (id, email, name, role, brand_ids_json, active, created_at) VALUES (?, ?, ?, ?, ?, 1, ?)")
    .run(id, normalizeEmail(input.email), input.name, input.role, input.brandIds && JSON.stringify(input.brandIds), nowIso());
  return getMember(id)!;
}

export function updateMember(id: string, patch: { name?: string; role?: string; brandIds?: string[] | null; active?: boolean }): TeamMember | undefined {
  const m = getMember(id);
  if (!m) return undefined;
  const next = { ...m, ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) } as TeamMember;
  getTeamDb()
    .prepare("UPDATE members SET name = ?, role = ?, brand_ids_json = ?, active = ? WHERE id = ?")
    .run(next.name, next.role, next.brandIds && JSON.stringify(next.brandIds), next.active ? 1 : 0, id);
  return getMember(id);
}

export function removeMember(id: string): boolean {
  return Number(getTeamDb().prepare("DELETE FROM members WHERE id = ?").run(id).changes) > 0;
}

/** Records that a person used the app, at most once every five minutes. */
export function touchMember(m: TeamMember): void {
  if (m.lastSeenAt && Date.now() - Date.parse(m.lastSeenAt) < 5 * 60_000) return;
  getTeamDb().prepare("UPDATE members SET last_seen_at = ? WHERE id = ?").run(nowIso(), m.id);
}

export function recordActivity(e: Omit<ActivityEntry, "id" | "at">): void {
  getTeamDb()
    .prepare("INSERT INTO activity (at, actor_email, actor_role, action, brand_id, detail, status) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(nowIso(), e.actorEmail, e.actorRole, e.action, e.brandId, e.detail, e.status);
}

export function listActivity(limit = 100): ActivityEntry[] {
  if (!teamDbExists()) return [];
  return (getTeamDb().prepare("SELECT * FROM activity ORDER BY id DESC LIMIT ?").all(limit) as Row[]).map((r) => ({
    id: Number(r.id),
    at: String(r.at),
    actorEmail: String(r.actor_email),
    actorRole: String(r.actor_role),
    action: String(r.action),
    brandId: r.brand_id === null ? null : String(r.brand_id),
    detail: r.detail === null ? null : String(r.detail),
    status: Number(r.status),
  }));
}
