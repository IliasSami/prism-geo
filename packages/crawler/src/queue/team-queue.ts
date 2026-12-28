import { onRestart } from "../restart";
import { engineSettingsHere } from "../engines/engine-settings";
import { ENGINES, ENGINE_IDS } from "@prismgeo/core";
import { getRawDb, getRequest, getSettings, listRequests, moveRequest, type AuditPayload, type TeamRequest } from "@prismgeo/db";
import { autopilotBusy, engineRoomVia } from "./autopilot";
import { getCalibration } from "./calibrate";
import { BatchRunningError, CrawlerOrchestrator, closeStaleBatches, type CrawlBatchOptions, type EngineName } from "./crawler-orchestrator";
import { apiRouteFor, type ApiKeys } from "../engines/api-engines";
import { browserUseOf } from "../engines/budgets";
import { dailyAuditNeed, dailyAuditState, pendingFollowUps, rollingAuditRunning, scheduledSince } from "./scheduler";

/**
 * Audits the team asked for. They never start by themselves next to anything else: one waits here
 * until no audit runs, the daily audit is through, and the engines have room to spare beyond what
 * the next daily audit needs. If the daily audit becomes due meanwhile, the team's audit stops and
 * goes on afterwards, so what is measured every day stays exactly the same.
 */

/** An answer this recent is not asked for again, unless the request says so. */
export const FRESH_HOURS = 24;
/** A request that got no answer for this long is closed, with the reason. */
export const GIVE_UP_DAYS = 7;
/** Reasons a question was not really asked; it stays in the plan. */
const NOT_ASKED = new Set(["stopped", "budget_reached", "api_budget_reached", "cooling_down", "skipped_after_blocks", "skipped_setup", "skipped_after_network", "skipped_after_not_accepted", "waiting_for_person", "api_key_rejected", "network", "setup"]);
/** After a slice without a single answer, how long before the next try. */
const EMPTY_PAUSE_MS = 60 * 60_000;
/** Free questions kept unused beyond the daily audit's own, so small shifts in time never cost it one. */
const BUFFER = 5;

type Plan = Record<string, string[]>;
type AuditRequest = TeamRequest<AuditPayload>;
export const planSize = (plan: Plan): number => Object.values(plan).reduce((n, ids) => n + ids.length, 0);

/** Removes questions that are paused or deleted, and those answered since `since` on that engine. */
export function dropAnswered(brandId: string, plan: Plan, since: string | null): { plan: Plan; dropped: number } {
  const db = getRawDb();
  const active = new Set((db.prepare("SELECT id FROM prompts WHERE brand_id = ? AND active = 1").all(brandId) as Array<{ id: string }>).map((r) => r.id));
  let dropped = 0;
  const next: Plan = {};
  for (const [engine, ids] of Object.entries(plan)) {
    const answered = new Set(
      since ? (db.prepare("SELECT DISTINCT prompt_id AS id FROM prompt_runs WHERE brand_id = ? AND engine = ? AND created_at >= ?").all(brandId, engine, since) as Array<{ id: string }>).map((r) => r.id) : []
    );
    const kept = ids.filter((id) => active.has(id) && !answered.has(id));
    dropped += ids.length - kept.length;
    if (kept.length) next[engine] = kept;
  }
  return { plan: next, dropped };
}

/** Removes questions another request already has in its plan. Returns the requests that had them. */
export function dropRequested(brandId: string, plan: Plan): { plan: Plan; others: TeamRequest<AuditPayload>[] } {
  const others: TeamRequest<AuditPayload>[] = [];
  let next = plan;
  for (const r of listRequests({ brandId, kind: "audit", statuses: ["open", "queued", "running"] }) as TeamRequest<AuditPayload>[]) {
    let overlaps = false;
    next = Object.fromEntries(
      Object.entries(next)
        .map(([engine, ids]) => {
          const theirs = new Set(r.payload.plan[engine] ?? []);
          const kept = ids.filter((id) => !theirs.has(id));
          if (kept.length < ids.length) overlaps = true;
          return [engine, kept] as const;
        })
        .filter(([, ids]) => ids.length)
    );
    if (overlaps) others.push(r);
  }
  return { plan: next, others };
}

const freshSince = (now: number) => new Date(now - FRESH_HOURS * 3_600_000).toISOString();

/** What each engine may be asked for the team right now, after keeping back what the daily audit needs. */
export function spareRoom(engine: EngineName, brandId: string, now = Date.now()): { room: number; waiting: string | null } {
  const label = ENGINES[engine].label;
  const followUps = pendingFollowUps(new Date(now)).engines;
  if (followUps.includes(engine)) return { room: 0, waiting: `${label}: the daily audit still needs it today` };
  const r = engineRoomVia(engine, brandId, now);
  const need = dailyAuditNeed();
  if (r.room === 0 || need === 0 || r.from === "unlimited") return { room: r.room, waiting: r.waiting };
  let keep: number;
  if (r.from === "budget") {
    // The free budget counts the last 24 hours. The daily audit's own questions leave it at the pace
    // the next one asks, so only what it has not used in those 24 hours has to be kept back
    keep = Math.max(0, need - browserUseOf(engine, scheduledSince(freshSince(now)))) + BUFFER;
  } else {
    // Allowances of keys start again at midnight UTC and are shared by all engines that use one:
    // until the daily audit has run in this UTC day its whole need stays, then only its follow-ups'
    const keys = getSettings<ApiKeys>("byok_api_keys", {});
    const settings = engineSettingsHere<Record<string, unknown>>();
    const browserOnly = Array.isArray(settings.browserOnly) ? settings.browserOnly : [];
    const ran = scheduledSince(`${new Date(now).toISOString().slice(0, 10)}T00:00:00.000Z`, false).length > 0;
    keep = need * ENGINE_IDS.filter((e) => settings[e] !== false && !browserOnly.includes(e) && apiRouteFor(e, keys) && (!ran || followUps.includes(e))).length;
  }
  const room = Math.min(r.room, Math.max(0, (r.left ?? r.room) - keep));
  return room ? { room, waiting: null } : { room: 0, waiting: `${label}: what is left is kept for the daily audit` };
}

/** The questions of `plan` that can be asked now, or why none can. */
function slice(r: TeamRequest<AuditPayload>, plan: Plan, now: number): { now: Plan; waiting: string[] } {
  const settings = engineSettingsHere<Record<string, unknown>>();
  const out: Plan = {};
  const waiting: string[] = [];
  for (const engine of ENGINE_IDS) {
    if (!plan[engine]?.length) continue;
    const room = settings[engine] === false ? { room: 0, waiting: `${ENGINES[engine].label} is switched off` } : spareRoom(engine, r.brandId, now);
    if (room.room > 0) out[engine] = plan[engine].slice(0, room.room);
    else if (room.waiting) waiting.push(room.waiting);
  }
  return { now: out, waiting };
}

/** After a slice: which questions were really asked, and how many answers came back. */
function settle(r: TeamRequest<AuditPayload>, asked: Plan, batchId: string, now: number, yielded = false): void {
  const db = getRawDb();
  const batch = db.prepare("SELECT status, errors_json, current_prompt FROM crawl_batches WHERE id = ?").get(batchId) as { status: string; errors_json: string; current_prompt: string | null } | undefined;
  let errors: Array<{ engine: string; promptId?: string | null; kind: string }> = [];
  try {
    errors = JSON.parse(batch?.errors_json || "[]");
  } catch {
    // unreadable: every question without an answer counts as asked
  }
  const answered = new Set((db.prepare("SELECT engine, prompt_id FROM prompt_runs WHERE batch_id = ?").all(batchId) as Array<{ engine: string; prompt_id: string }>).map((x) => `${x.engine} ${x.prompt_id}`));
  const notAsked = new Set(errors.filter((e) => NOT_ASKED.has(e.kind) && e.promptId).map((e) => `${e.engine} ${e.promptId}`));
  const recorded = new Set(errors.filter((e) => e.promptId).map((e) => `${e.engine} ${e.promptId}`));
  const plan: Plan = {};
  let got = 0;
  for (const [engine, ids] of Object.entries(r.payload.plan)) {
    const sent = new Set(asked[engine] ?? []);
    const kept = ids.filter((id) => {
      const key = `${engine} ${id}`;
      if (!sent.has(id)) return true;
      if (answered.has(key)) return got++, false;
      // No answer and no reason recorded: the audit was cut off before it got there
      return notAsked.has(key) || !recorded.has(key);
    });
    if (kept.length) plan[engine] = kept;
  }
  const payload: AuditPayload = { ...r.payload, plan, answered: r.payload.answered + got, waiting: undefined, yielded: undefined, progressAt: got ? new Date(now).toISOString() : r.payload.progressAt, notBefore: got ? undefined : new Date(now + EMPTY_PAUSE_MS).toISOString() };
  const stoppedByHand = !yielded && !r.payload.yielded && errors.some((e) => e.kind === "stopped");
  moveRequest(r.id, ["running"], { payload, status: stoppedByHand ? "cancelled" : planSize(plan) ? "queued" : "done", ...(stoppedByHand ? { note: "Stopped before it was finished." } : {}) });
}

/** The audit this process is running for the team, if any. */
let current: { requestId: string; batchId: string | null; yielded: boolean } | null = null;
onRestart(() => (current = null));
export const teamAuditActive = (): boolean => current !== null;

/** Asks the team's audit to make way for the daily one; it goes on afterwards. False when none runs. */
export function yieldTeamAudit(): boolean {
  if (!current) return false;
  if (!current.yielded) {
    current.yielded = true;
    // Written down too: after a restart it must not look like someone stopped it
    const r = getRequest(current.requestId) as AuditRequest | undefined;
    if (r) moveRequest(r.id, ["running"], { payload: { ...r.payload, yielded: true } });
  }
  if (current.batchId) CrawlerOrchestrator.requestStop(current.batchId);
  return true;
}

/** One check, once a minute. `execute` is replaced in tests, which must not reach an engine. */
export async function runTeamQueue(now = Date.now(), execute: (o: CrawlBatchOptions) => Promise<string> = (o) => CrawlerOrchestrator.executeBatch(o)): Promise<void> {
  const daily = dailyAuditState(new Date(now));
  const dailyFirst = daily === "due" || daily === "soon" || pendingFollowUps(new Date(now)).soon;
  if (current) {
    if (dailyFirst) yieldTeamAudit();
    return;
  }
  // Left "running" by a process that stopped: take up what was not asked yet
  for (const r of listRequests({ kind: "audit", statuses: ["running"] }) as TeamRequest<AuditPayload>[]) {
    if (r.batchId) settle(r, r.payload.plan, r.batchId, now);
    else moveRequest(r.id, ["running"], { status: "queued" });
  }
  const queued = (listRequests({ kind: "audit", statuses: ["queued"], limit: 200 }) as TeamRequest<AuditPayload>[]).sort((a, b) => (a.decidedAt ?? a.createdAt).localeCompare(b.decidedAt ?? b.createdAt));
  if (!queued.length) return;

  const wait = (r: TeamRequest<AuditPayload>, waiting: string) => {
    if (r.payload.waiting !== waiting) moveRequest(r.id, ["queued"], { payload: { ...r.payload, waiting } });
  };
  closeStaleBatches();
  const busy = getRawDb().prepare("SELECT 1 FROM crawl_batches WHERE status = 'running' LIMIT 1").get() || rollingAuditRunning() || autopilotBusy() || getCalibration()?.status === "running";
  if (busy || dailyFirst) {
    for (const r of queued) wait(r, busy ? "Another audit is running" : "The daily audit goes first");
    return;
  }

  for (const r of queued) {
    const { plan } = r.payload.repeat ? dropAnswered(r.brandId, r.payload.plan, null) : dropAnswered(r.brandId, r.payload.plan, freshSince(now));
    if (!planSize(plan)) {
      moveRequest(r.id, ["queued"], { status: "done", payload: { ...r.payload, plan: {}, waiting: undefined }, note: r.note ?? "The rest was answered meanwhile or is no longer tracked." });
      continue;
    }
    const paused = r.payload.notBefore && Date.parse(r.payload.notBefore) > now;
    const s = paused ? { now: {}, waiting: ["The last try got no answer; the next one is within the hour"] } : slice(r, plan, now);
    const tooOld = now - Date.parse(r.payload.progressAt ?? r.decidedAt ?? r.createdAt) > GIVE_UP_DAYS * 86_400_000;
    if (tooOld || !planSize(s.now)) {
      const why = s.waiting.join("; ") || "No engine has room to spare";
      if (tooOld) moveRequest(r.id, ["queued"], { status: "failed", note: `No answer for ${GIVE_UP_DAYS} days.${s.waiting.length ? ` ${why}` : ""}` });
      else wait(r, why);
      continue;
    }
    const claimed = moveRequest(r.id, ["queued"], { status: "running", batchId: null, payload: { ...r.payload, plan, waiting: undefined, yielded: undefined } }) as TeamRequest<AuditPayload> | undefined;
    if (!claimed) continue; // cancelled a moment ago
    const run = (current = { requestId: r.id, batchId: null as string | null, yielded: false });
    try {
      const batchId = await execute({
        brandId: r.brandId,
        engines: Object.keys(s.now) as EngineName[],
        promptIdsByEngine: s.now,
        sampleSize: 1,
        onStarted: (id) => {
          run.batchId = id;
          // Cancelled while it was starting: stop before the first question (also when the daily audit became due)
          if (!moveRequest(r.id, ["running"], { batchId: id }) || run.yielded) CrawlerOrchestrator.requestStop(id);
        },
      });
      settle(claimed, s.now, batchId, now, run.yielded);
    } catch (err) {
      if (err instanceof BatchRunningError) moveRequest(r.id, ["running"], { status: "queued" });
      else {
        console.error("[Team queue]", err);
        moveRequest(r.id, ["running"], { status: "failed", note: "The audit could not run. An admin finds the reason in the log." });
      }
    } finally {
      current = null;
    }
    return; // one at a time; the next is looked at in a minute
  }
}

/** Stops the audit of a request that was cancelled while it ran. */
export function stopTeamAudit(batchId: string | null): void {
  if (batchId) CrawlerOrchestrator.requestStop(batchId);
}
