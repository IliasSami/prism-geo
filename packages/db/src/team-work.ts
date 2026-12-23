import crypto from "node:crypto";
import { nowIso } from "./client";
import { getTeamDb, teamDbExists } from "./team";

/**
 * What the team works on together, in team.db: requests (audits, questions, competitors),
 * comments, tasks and frozen reports. Reading never creates the file; see team.ts.
 */
type Row = Record<string, string | number | null>;
const newId = (prefix: string) => `${prefix}-${crypto.randomBytes(8).toString("hex")}`;
const text = (v: string | number | null) => (v === null ? null : String(v));
function parse<T>(json: string | number | null, fallback: T): T {
  try {
    return JSON.parse(String(json)) as T;
  } catch {
    return fallback;
  }
}

// ------------------------------------------------------------------ requests

export const REQUEST_KINDS = ["audit", "questions", "competitor"] as const;
export type RequestKind = (typeof REQUEST_KINDS)[number];
/** open: waits for a decision; queued: approved, waits for its turn; the rest is as it says. */
export type RequestStatus = "open" | "queued" | "running" | "done" | "declined" | "cancelled" | "failed";
export const LIVE_REQUEST: readonly RequestStatus[] = ["open", "queued", "running"];

/** An audit someone asked for. `plan` holds the questions still to ask, per engine; it shrinks as they are asked. */
export interface AuditPayload {
  plan: Record<string, string[]>;
  /** Questions when it was asked for (engine × question pairs). */
  total: number;
  /** Answers stored so far. */
  answered: number;
  /** Also ask questions that were answered in the last 24 hours. */
  repeat: boolean;
  /** Why it is not running yet. */
  waiting?: string;
  /** Not tried again before this time (ISO): the last try got no answer. */
  notBefore?: string;
  /** When an answer last came in (ISO). */
  progressAt?: string;
  /** It was stopped to let the daily audit go first, so it goes on afterwards. */
  yielded?: boolean;
}
export interface QuestionsPayload {
  prompts: string[];
  intent?: string;
}
export interface CompetitorPayload {
  name: string;
  domain: string;
}
export type RequestPayload = AuditPayload | QuestionsPayload | CompetitorPayload;

export interface TeamRequest<P = RequestPayload> {
  id: string;
  brandId: string;
  kind: RequestKind;
  payload: P;
  reason: string | null;
  status: RequestStatus;
  createdBy: string;
  createdName: string;
  createdAt: string;
  updatedAt: string;
  decidedBy: string | null;
  decidedAt: string | null;
  note: string | null;
  batchId: string | null;
  /** Names of others who asked for the same thing. */
  supporters: string[];
}

const toRequest = (r: Row): TeamRequest => ({
  id: String(r.id),
  brandId: String(r.brand_id),
  kind: String(r.kind) as RequestKind,
  payload: parse<RequestPayload>(r.payload_json, { prompts: [] }),
  reason: text(r.reason),
  status: String(r.status) as RequestStatus,
  createdBy: String(r.created_by),
  createdName: String(r.created_name),
  createdAt: String(r.created_at),
  updatedAt: String(r.updated_at),
  decidedBy: text(r.decided_by),
  decidedAt: text(r.decided_at),
  note: text(r.note),
  batchId: text(r.batch_id),
  supporters: parse<string[]>(r.supporters_json, []),
});

export function createRequest(input: {
  brandId: string;
  kind: RequestKind;
  payload: RequestPayload;
  reason?: string | null;
  createdBy: string;
  createdName: string;
  /** Approved from the start (the person may decide this themselves). */
  approved?: boolean;
}): TeamRequest {
  const id = newId("req");
  const now = nowIso();
  getTeamDb()
    .prepare(
      `INSERT INTO requests (id, brand_id, kind, payload_json, reason, status, created_by, created_name, created_at, updated_at, decided_by, decided_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(id, input.brandId, input.kind, JSON.stringify(input.payload), input.reason ?? null, input.approved ? "queued" : "open", input.createdBy, input.createdName, now, now, input.approved ? input.createdName : null, input.approved ? now : null);
  return getRequest(id)!;
}

export function getRequest(id: string): TeamRequest | undefined {
  if (!teamDbExists()) return undefined;
  const row = getTeamDb().prepare("SELECT * FROM requests WHERE id = ?").get(id) as Row | undefined;
  return row && toRequest(row);
}

/** Requests, those still going first, then newest first. */
export function listRequests(filter: { brandId?: string; kind?: RequestKind; statuses?: readonly RequestStatus[]; limit?: number } = {}): TeamRequest[] {
  if (!teamDbExists()) return [];
  const where: string[] = [];
  const args: string[] = [];
  if (filter.brandId) where.push("brand_id = ?"), args.push(filter.brandId);
  if (filter.kind) where.push("kind = ?"), args.push(filter.kind);
  if (filter.statuses) where.push(`status IN (${filter.statuses.map(() => "?").join(", ")})`), args.push(...filter.statuses);
  const rows = getTeamDb()
    .prepare(`SELECT * FROM requests ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY status IN ('open', 'queued', 'running') DESC, created_at DESC, id LIMIT ?`)
    .all(...args, filter.limit ?? 100) as Row[];
  return rows.map(toRequest);
}

/**
 * Moves a request on, but only from the state the caller saw: two people deciding at the same
 * moment cannot both win. Undefined when it was no longer in `from`.
 */
export function moveRequest(
  id: string,
  from: readonly RequestStatus[],
  patch: { status?: RequestStatus; payload?: RequestPayload; decidedBy?: string; note?: string | null; batchId?: string | null }
): TeamRequest | undefined {
  const sets = ["updated_at = ?"];
  const args: Array<string | null> = [nowIso()];
  if (patch.status !== undefined) sets.push("status = ?"), args.push(patch.status);
  if (patch.payload !== undefined) sets.push("payload_json = ?"), args.push(JSON.stringify(patch.payload));
  if (patch.decidedBy !== undefined) sets.push("decided_by = ?", "decided_at = ?"), args.push(patch.decidedBy, nowIso());
  if (patch.note !== undefined) sets.push("note = ?"), args.push(patch.note);
  if (patch.batchId !== undefined) sets.push("batch_id = ?"), args.push(patch.batchId);
  const { changes } = getTeamDb()
    .prepare(`UPDATE requests SET ${sets.join(", ")} WHERE id = ? AND status IN (${from.map(() => "?").join(", ")})`)
    .run(...args, id, ...from);
  return Number(changes) ? getRequest(id) : undefined;
}

/** Notes that someone else wants the same thing, instead of storing it twice. */
export function supportRequest(id: string, name: string): TeamRequest | undefined {
  const r = getRequest(id);
  if (!r) return undefined;
  if (name !== r.createdName && !r.supporters.includes(name)) {
    getTeamDb().prepare("UPDATE requests SET supporters_json = ?, updated_at = ? WHERE id = ?").run(JSON.stringify([...r.supporters, name]), nowIso(), id);
  }
  return getRequest(id);
}

// ------------------------------------------------------------------ comments and tasks

export const TARGET_KINDS = ["client", "question", "answer", "source"] as const;
export type TargetKind = (typeof TARGET_KINDS)[number];
/** What a comment or task is about. */
export interface Target {
  kind: TargetKind;
  /** Question or answer id, a source's domain, or the client id. */
  id: string;
  /** Its text at the time, so it can still be read if the thing itself is deleted. */
  label: string;
}

export interface TeamComment {
  id: string;
  brandId: string;
  target: Target;
  body: string;
  authorEmail: string;
  authorName: string;
  createdAt: string;
}

const toTarget = (r: Row): Target => ({ kind: String(r.target_kind) as TargetKind, id: String(r.target_id), label: String(r.target_label) });
const toComment = (r: Row): TeamComment => ({
  id: String(r.id),
  brandId: String(r.brand_id),
  target: toTarget(r),
  body: String(r.body),
  authorEmail: String(r.author_email),
  authorName: String(r.author_name),
  createdAt: String(r.created_at),
});

export function addComment(c: { brandId: string; target: Target; body: string; authorEmail: string; authorName: string }): TeamComment {
  const id = newId("com");
  getTeamDb()
    .prepare("INSERT INTO comments (id, brand_id, target_kind, target_id, target_label, body, author_email, author_name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .run(id, c.brandId, c.target.kind, c.target.id, c.target.label, c.body, c.authorEmail, c.authorName, nowIso());
  return getComment(id)!;
}

export function getComment(id: string): TeamComment | undefined {
  if (!teamDbExists()) return undefined;
  const row = getTeamDb().prepare("SELECT * FROM comments WHERE id = ?").get(id) as Row | undefined;
  return row && toComment(row);
}

/** One thing's discussion oldest first, or a client's latest comments newest first. */
export function listComments(brandId: string, target?: Pick<Target, "kind" | "id">, limit = 200): TeamComment[] {
  if (!teamDbExists()) return [];
  const db = getTeamDb();
  const rows = target
    ? db.prepare("SELECT * FROM comments WHERE brand_id = ? AND target_kind = ? AND target_id = ? ORDER BY created_at, rowid LIMIT ?").all(brandId, target.kind, target.id, limit)
    : db.prepare("SELECT * FROM comments WHERE brand_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?").all(brandId, limit);
  return (rows as Row[]).map(toComment);
}

export function deleteComment(id: string): boolean {
  return Number(getTeamDb().prepare("DELETE FROM comments WHERE id = ?").run(id).changes) > 0;
}

export const TASK_STATUSES = ["open", "doing", "done"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];
export interface TeamTask {
  id: string;
  brandId: string;
  target: Target;
  title: string;
  status: TaskStatus;
  ownerEmail: string | null;
  /** YYYY-MM-DD */
  due: string | null;
  createdBy: string;
  createdAt: string;
  updatedBy: string;
  updatedAt: string;
  /** Goes up with every change; a change made against an older version is refused. */
  version: number;
}

const toTask = (r: Row): TeamTask => ({
  id: String(r.id),
  brandId: String(r.brand_id),
  target: toTarget(r),
  title: String(r.title),
  status: String(r.status) as TaskStatus,
  ownerEmail: text(r.owner_email),
  due: text(r.due),
  createdBy: String(r.created_by),
  createdAt: String(r.created_at),
  updatedBy: String(r.updated_by),
  updatedAt: String(r.updated_at),
  version: Number(r.version),
});

export function getTask(id: string): TeamTask | undefined {
  if (!teamDbExists()) return undefined;
  const row = getTeamDb().prepare("SELECT * FROM tasks WHERE id = ?").get(id) as Row | undefined;
  return row && toTask(row);
}

/** The unfinished task with this title on the same thing, if someone already made it. */
export function findTwinTask(brandId: string, target: Pick<Target, "kind" | "id">, title: string, exceptId = ""): TeamTask | undefined {
  if (!teamDbExists()) return undefined;
  const row = getTeamDb()
    .prepare("SELECT * FROM tasks WHERE brand_id = ? AND target_kind = ? AND target_id = ? AND title = ? COLLATE NOCASE AND status <> 'done' AND id <> ?")
    .get(brandId, target.kind, target.id, title, exceptId) as Row | undefined;
  return row && toTask(row);
}

export function addTask(t: { brandId: string; target: Target; title: string; ownerEmail: string | null; due: string | null; createdBy: string }): TeamTask {
  const id = newId("tsk");
  const now = nowIso();
  getTeamDb()
    .prepare(
      `INSERT INTO tasks (id, brand_id, target_kind, target_id, target_label, title, status, owner_email, due, created_by, created_at, updated_by, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, ?)`
    )
    .run(id, t.brandId, t.target.kind, t.target.id, t.target.label, t.title, t.ownerEmail, t.due, t.createdBy, now, t.createdBy, now);
  return getTask(id)!;
}

/** Unfinished tasks first, by due date; finished ones newest first. */
export function listTasks(brandId: string, target?: Pick<Target, "kind" | "id">, limit = 300): TeamTask[] {
  if (!teamDbExists()) return [];
  const rows = getTeamDb()
    .prepare(
      `SELECT * FROM tasks WHERE brand_id = ? ${target ? "AND target_kind = ? AND target_id = ?" : ""}
       ORDER BY status = 'done', CASE WHEN status = 'done' THEN NULL ELSE COALESCE(due, '9999') END, CASE WHEN status = 'done' THEN updated_at END DESC, created_at LIMIT ?`
    )
    .all(brandId, ...(target ? [target.kind, target.id] : []), limit) as Row[];
  return rows.map(toTask);
}

/** Saves a change made against `version`; undefined when someone else changed the task first. */
export function updateTask(id: string, version: number, patch: Partial<Pick<TeamTask, "title" | "status" | "ownerEmail" | "due">>, by: string): TeamTask | undefined {
  const t = getTask(id);
  if (!t) return undefined;
  const next = { ...t, ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) } as TeamTask;
  const { changes } = getTeamDb()
    .prepare("UPDATE tasks SET title = ?, status = ?, owner_email = ?, due = ?, updated_by = ?, updated_at = ?, version = version + 1 WHERE id = ? AND version = ?")
    .run(next.title, next.status, next.ownerEmail, next.due, by, nowIso(), id, version);
  return Number(changes) ? getTask(id) : undefined;
}

export function deleteTask(id: string): boolean {
  return Number(getTeamDb().prepare("DELETE FROM tasks WHERE id = ?").run(id).changes) > 0;
}

/** Comments plus unfinished tasks per thing of one kind, for the small counts next to it. */
export function discussionCounts(brandId: string, kind: TargetKind): Record<string, number> {
  if (!teamDbExists()) return {};
  const rows = getTeamDb()
    .prepare(
      `SELECT target_id AS id, COUNT(*) AS n FROM (
         SELECT target_id FROM comments WHERE brand_id = ? AND target_kind = ?
         UNION ALL SELECT target_id FROM tasks WHERE brand_id = ? AND target_kind = ? AND status <> 'done'
       ) GROUP BY target_id`
    )
    .all(brandId, kind, brandId, kind) as Array<{ id: string; n: number }>;
  return Object.fromEntries(rows.map((r) => [r.id, Number(r.n)]));
}

// ------------------------------------------------------------------ frozen reports

/** A report as it was at one moment: its text never changes, whatever is measured later. */
export interface FrozenReport {
  id: string;
  brandId: string;
  title: string;
  answers: number;
  createdBy: string;
  createdName: string;
  createdAt: string;
}
const toFrozen = (r: Row): FrozenReport => ({
  id: String(r.id),
  brandId: String(r.brand_id),
  title: String(r.title),
  answers: Number(r.answers),
  createdBy: String(r.created_by),
  createdName: String(r.created_name),
  createdAt: String(r.created_at),
});

export function freezeReport(r: { brandId: string; title: string; markdown: string; answers: number; createdBy: string; createdName: string }): FrozenReport {
  const id = newId("rep");
  getTeamDb()
    .prepare("INSERT INTO frozen_reports (id, brand_id, title, markdown, answers, created_by, created_name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .run(id, r.brandId, r.title, r.markdown, r.answers, r.createdBy, r.createdName, nowIso());
  return getFrozenReport(id)!;
}
export function getFrozenReport(id: string): (FrozenReport & { markdown: string }) | undefined {
  if (!teamDbExists()) return undefined;
  const row = getTeamDb().prepare("SELECT * FROM frozen_reports WHERE id = ?").get(id) as Row | undefined;
  return row && { ...toFrozen(row), markdown: String(row.markdown) };
}
export function listFrozenReports(brandId: string, limit = 100): FrozenReport[] {
  if (!teamDbExists()) return [];
  return (getTeamDb().prepare("SELECT id, brand_id, title, answers, created_by, created_name, created_at FROM frozen_reports WHERE brand_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?").all(brandId, limit) as Row[]).map(toFrozen);
}
export function deleteFrozenReport(id: string): boolean {
  return Number(getTeamDb().prepare("DELETE FROM frozen_reports WHERE id = ?").run(id).changes) > 0;
}

/** Everything the team stored about a client, removed together with the client. */
export function deleteTeamWork(brandId: string): void {
  if (!teamDbExists()) return;
  for (const table of ["requests", "comments", "tasks", "frozen_reports"]) getTeamDb().prepare(`DELETE FROM ${table} WHERE brand_id = ?`).run(brandId);
}

/** Changes whenever the team's shared work for a client changes (for live updates). */
export function teamWorkVersion(brandId: string): string {
  if (!teamDbExists()) return "0";
  const row = getTeamDb()
    .prepare(
      `SELECT (SELECT COUNT(*) || ':' || COALESCE(MAX(updated_at), '') FROM requests WHERE brand_id = ?) || '|' ||
              (SELECT COUNT(*) || ':' || COALESCE(MAX(rowid), '') FROM comments WHERE brand_id = ?) || '|' ||
              (SELECT COUNT(*) || ':' || COALESCE(SUM(version), '') || ':' || COALESCE(MAX(updated_at), '') FROM tasks WHERE brand_id = ?) || '|' ||
              (SELECT COUNT(*) FROM frozen_reports WHERE brand_id = ?) AS v`
    )
    .get(brandId, brandId, brandId, brandId) as { v: string };
  return row.v;
}
