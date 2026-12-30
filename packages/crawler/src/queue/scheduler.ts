import { onRestart } from "../restart";
import { engineSettingsHere } from "../engines/engine-settings";
import { inCharge } from "./in-charge";
import { runSlack } from "../slack";
import { ENGINE_IDS } from "@prismgeo/core";
import { getActiveBrand, getRawDb, getSettings, setSettings } from "@prismgeo/db";
import { runPendingCalibration } from "./calibrate";
import { browserOnlyLeft, engineRoomVia, runAutopilot } from "./autopilot";
import { runTeamQueue, yieldTeamAudit } from "./team-queue";
import { CrawlerOrchestrator, BatchRunningError, NotInChargeError, recoverInterruptedBatches, type EngineName } from "./crawler-orchestrator";

/**
 * Rolling daily audits. Instead of asking every prompt at once (which trips per-IP rate limits
 * on Google and anonymous Perplexity), each day every engine is asked the N prompts IT measured
 * longest ago (ties broken at random). Over a cycle every prompt is refreshed on every engine,
 * including engines that were blocked on earlier days, and each engine only ever sees a small,
 * human-paced number of queries per day.
 */

export interface ScheduleSettings {
  scheduleEnabled?: boolean;
  schedulePromptsPerDay?: number;
  scheduleHour?: number;
  /** IANA time zone the hour is in (e.g. "Europe/Paris"). Defaults to the server's zone, stored on first use. */
  scheduleTimeZone?: string;
  sampleSize?: number;
}

const STATE_KEY = "schedule_state";
const ALL_ENGINES: EngineName[] = [...ENGINE_IDS];

/** The server's own IANA zone (UTC in most containers). */
export const serverTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

/** True when `tz` is a valid IANA zone name. */
export function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Local calendar date and hour of `now` in `timeZone`. */
export function zonedDateHour(now: Date, timeZone: string): { date: string; hour: number } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" })
      .formatToParts(now)
      .map((p) => [p.type, p.value])
  );
  return { date: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) % 24 };
}

/**
 * Active prompts of a brand, least recently captured first (never-captured prompts lead), random
 * among ties. With `engine`, staleness is measured on that engine's answers only.
 */
export function stalestPromptIds(brandId: string, limit: number, engine?: string): string[] {
  const rows = getRawDb()
    .prepare(
      `SELECT p.id FROM prompts p LEFT JOIN prompt_runs r ON r.prompt_id = p.id ${engine ? "AND r.engine = ?" : ""}
       WHERE p.brand_id = ? AND p.active = 1
       GROUP BY p.id ORDER BY MAX(r.created_at) IS NOT NULL, MAX(r.created_at), RANDOM() LIMIT ?`
    )
    .all(...(engine ? [engine, brandId, limit] : [brandId, limit])) as Array<{ id: string }>;
  return rows.map((r) => r.id);
}

/**
 * Each engine's active prompts it has never answered, at most `limit` per engine: what a "fill the
 * gaps" audit asks so every engine covers every question. "No AI Overview" is a real outcome, so a
 * prompt Google showed none for in the last 30 days counts as covered. Prompts whose last attempt
 * failed go to the back, so a few unanswerable questions cannot block the rest.
 */
export function unansweredPromptIdsByEngine(brandId: string, engines: readonly string[], limit?: number, now = Date.now()): Record<string, string[]> {
  const since = new Date(now - 30 * 24 * 3_600_000).toISOString();
  const stmt = getRawDb().prepare(
    `WITH outcomes AS (
       SELECT json_extract(f.value, '$.promptId') AS prompt_id, json_extract(f.value, '$.kind') AS kind,
              COALESCE(json_extract(f.value, '$.at'), b.created_at) AS at
       FROM crawl_batches b, json_each(b.errors_json) f
       WHERE b.brand_id = ? AND b.created_at >= ? AND json_extract(f.value, '$.engine') = ?
     )
     SELECT p.id FROM prompts p
     WHERE p.brand_id = ? AND p.active = 1
       AND NOT EXISTS (SELECT 1 FROM prompt_runs r WHERE r.prompt_id = p.id AND r.engine = ?)
       AND NOT EXISTS (SELECT 1 FROM outcomes o WHERE o.prompt_id = p.id AND o.kind = 'no_ai_overview')
     ORDER BY (SELECT MAX(o.at) FROM outcomes o WHERE o.prompt_id = p.id AND o.kind IN ('blocked', 'no_answer', 'error', 'not_accepted')) IS NOT NULL,
              (SELECT MAX(o.at) FROM outcomes o WHERE o.prompt_id = p.id AND o.kind IN ('blocked', 'no_answer', 'error', 'not_accepted')),
              p.created_at, p.id
     LIMIT ?`
  );
  return Object.fromEntries(engines.map((e) => [e, (stmt.all(brandId, since, e, brandId, e, limit ?? -1) as Array<{ id: string }>).map((r) => r.id)]));
}

/** Each engine's own stalest prompts (per-engine staleness, random tie-break). */
export function stalestPromptIdsByEngine(brandId: string, engines: readonly string[], limit: number): Record<string, string[]> {
  return Object.fromEntries(engines.map((e) => [e, stalestPromptIds(brandId, limit, e)]));
}

interface FollowUp {
  /** Local date the follow-ups belong to. */
  date: string;
  /** Engines that were rate-limited in today's slice. */
  engines: string[];
  /** ISO time of the next attempt. */
  next: string;
  count: number;
  /** When the day's audit started, and the questions each engine was to answer in it. */
  since?: string;
  targets?: Record<string, string[]>;
}

interface ScheduleState {
  lastRunDate?: string;
  /** Brand id -> local date its slice started. */
  brands?: Record<string, string>;
  /** Brand id -> today's follow-up slices for rate-limited engines. */
  followUps?: Record<string, FollowUp>;
  /** The audits this schedule started in the last two days: what they asked is told apart from everything else. */
  batches?: Array<{ id: string; at: string; followUp?: boolean }>;
}

/**
 * IP-limited engines (anonymous Google AIO and Perplexity accept a couple of queries per hour)
 * are not hammered in one burst: an engine that was blocked in the day's slice gets up to
 * FOLLOW_UPS_PER_DAY more small slices, FOLLOW_UP_GAP_MS apart, each asking only the day's questions
 * it has not answered yet, as many as it has room for. This spreads the engine's daily budget over
 * the day. (Asking a whole new slice each time used up the budget the next day's audit needs.)
 */
export const FOLLOW_UP_GAP_MS = 2 * 60 * 60_000;
export const FOLLOW_UPS_PER_DAY = 4;

/** Engines whose runs in a batch were refused, skipped because of blocks, or held back by their limits. */
function blockedEnginesOf(batchId: string): string[] {
  const row = getRawDb().prepare("SELECT errors_json FROM crawl_batches WHERE id = ?").get(batchId) as { errors_json: string } | undefined;
  let errors: Array<{ engine: string; kind: string }> = [];
  try {
    errors = JSON.parse(row?.errors_json || "[]");
  } catch {
    errors = [];
  }
  // Also engines held back by their limits: the day's slice often starts while yesterday's uses still
  // fill the rolling 24-hour free budget (and the key routes are spent), so the engine got nothing;
  // a later follow-up asks again as that window frees up
  const retry = new Set(["blocked", "skipped_after_blocks", "cooling_down", "budget_reached", "api_budget_reached", "no_answer", "error", "network", "skipped_after_network"]);
  return [...new Set(errors.filter((e) => retry.has(e.kind)).map((e) => e.engine))];
}

/** Of `targets`, the questions each engine still has no result for since `since` ("no AI Overview" is a result). */
export function missedPromptIds(brandId: string, targets: Record<string, string[]>, since: string): Record<string, string[]> {
  const db = getRawDb();
  const done = new Set((db.prepare("SELECT DISTINCT engine, prompt_id FROM prompt_runs WHERE brand_id = ? AND created_at >= ?").all(brandId, since) as Array<{ engine: string; prompt_id: string }>).map((r) => `${r.engine} ${r.prompt_id}`));
  for (const b of db.prepare("SELECT errors_json FROM crawl_batches WHERE brand_id = ? AND created_at >= ?").all(brandId, since) as Array<{ errors_json: string | null }>) {
    try {
      for (const f of JSON.parse(b.errors_json || "[]") as Array<{ engine: string; promptId?: string | null; kind: string }>) if (f.promptId && f.kind === "no_ai_overview") done.add(`${f.engine} ${f.promptId}`);
    } catch {
      // unreadable row: its questions count as missed
    }
  }
  const active = new Set((db.prepare("SELECT id FROM prompts WHERE brand_id = ? AND active = 1").all(brandId) as Array<{ id: string }>).map((p) => p.id));
  return Object.fromEntries(Object.entries(targets).map(([engine, ids]) => [engine, ids.filter((id) => active.has(id) && !done.has(`${engine} ${id}`))] as const).filter(([, ids]) => ids.length));
}

function updateState(fn: (s: ScheduleState) => ScheduleState): void {
  setSettings(STATE_KEY, fn(getSettings<ScheduleState>(STATE_KEY, {})));
}

/** Remembers an audit the schedule started (see scheduledSince). */
function noteBatch(id: string, followUp = false): void {
  const keep = new Date(Date.now() - 48 * 3_600_000).toISOString();
  updateState((s) => ({ ...s, batches: [...(s.batches ?? []).filter((b) => b.at >= keep), { id, at: new Date().toISOString(), ...(followUp && { followUp }) }] }));
}

/** Audits the schedule started since `since` (ISO), with or without its follow-ups. */
export const scheduledSince = (since: string, followUps = true): string[] =>
  (getSettings<ScheduleState>(STATE_KEY, {}).batches ?? []).filter((b) => b.at >= since && (followUps || !b.followUp)).map((b) => b.id);

let running = false;
onRestart(() => {
  running = false;
  recoverInterruptedBatches();
});

/**
 * Runs today's slice for every brand if it is due, then any due follow-up slices for engines that
 * were rate-limited. Safe to call repeatedly. A brand is marked done for the day only once its
 * batch has actually started; a brand that is already being crawled (by the web app, the CLI or
 * another server) is retried on the next check.
 */
export async function runScheduledAuditsIfDue(now = new Date()): Promise<void> {
  const settings = getSettings<ScheduleSettings>("crawler_settings", {});
  if (!settings.scheduleEnabled || running) return;
  let timeZone = settings.scheduleTimeZone && isValidTimeZone(settings.scheduleTimeZone) ? settings.scheduleTimeZone : "";
  if (!timeZone) {
    timeZone = serverTimeZone();
    setSettings("crawler_settings", { ...settings, scheduleTimeZone: timeZone });
  }
  const hour = Math.min(23, Math.max(0, Number(settings.scheduleHour ?? 9)));
  const local = zonedDateHour(now, timeZone);
  if (local.hour < hour) return;
  const state = getSettings<ScheduleState>(STATE_KEY, {});
  const dueFollowUps = Object.entries(state.followUps || {}).filter(
    ([, f]) => f.date === local.date && f.count < FOLLOW_UPS_PER_DAY && Date.parse(f.next) <= now.getTime()
  );
  if (state.lastRunDate === local.date && dueFollowUps.length === 0) return;
  // Never next to an audit the team asked for: it stops after its current question, this starts then
  if (yieldTeamAudit()) return;

  running = true;
  try {
    const sqlite = getRawDb();
    const engineSettings = engineSettingsHere<Record<string, unknown>>();
    const engines = ALL_ENGINES.filter((e) => engineSettings[e] !== false);
    const perDay = Math.min(200, Math.max(1, Number(settings.schedulePromptsPerDay ?? 15)));
    const sampleSize = Math.min(5, Math.max(1, Number(settings.sampleSize ?? 1)));
    const scheduleFollowUp = (brandId: string, batchId: string | null, count: number, waiting: string[] = [], day: Pick<FollowUp, "since" | "targets"> = {}) => {
      const missed = missedPromptIds(brandId, day.targets ?? {}, day.since ?? now.toISOString());
      const blocked = [...new Set([...waiting, ...(batchId ? blockedEnginesOf(batchId).filter((e) => (engines as string[]).includes(e)) : [])])].filter((e) => missed[e]);
      updateState((s) => {
        const followUps = { ...(s.followUps || {}) };
        if (blocked.length === 0 || count >= FOLLOW_UPS_PER_DAY) delete followUps[brandId];
        else followUps[brandId] = { date: local.date, engines: blocked, next: new Date(now.getTime() + FOLLOW_UP_GAP_MS).toISOString(), count, ...day };
        return { ...s, followUps };
      });
    };

    /**
     * Notes at the start of a slice what it is to ask, due at once. When the slice ends this is
     * replaced; when the process stops in the middle (computer restarted, user logged out) it is what
     * is left, so the next start of PrismGEO asks the day's open questions instead of dropping them.
     * `count` goes up with every slice that starts, so a slice that keeps crashing PrismGEO ends too.
     */
    const noteOpen = (brandId: string, count: number, day: Pick<FollowUp, "since" | "targets">) =>
      updateState((s) => ({ ...s, followUps: { ...(s.followUps || {}), [brandId]: { date: local.date, engines: Object.keys(day.targets ?? {}), next: now.toISOString(), count, ...day } } }));

    /** Looks again after the usual gap; counts as one of the day's follow-ups, so it ends as before. */
    const postpone = (brandId: string, f: FollowUp, waiting: string[]) => scheduleFollowUp(brandId, null, f.count + 1, waiting, { since: f.since, targets: f.targets });

    // Follow-up slices for engines that were rate-limited earlier today
    for (const [brandId, f] of dueFollowUps) {
      const missed = missedPromptIds(brandId, f.targets ?? {}, f.since ?? now.toISOString());
      const followEngines = engines.filter((e) => f.engines.includes(e) && missed[e]);
      if (followEngines.length === 0) {
        scheduleFollowUp(brandId, null, FOLLOW_UPS_PER_DAY);
        continue;
      }
      // Allowances still used up: an audit now would ask nothing and be listed as failed
      const promptIdsByEngine: Record<string, string[]> = {};
      for (const e of followEngines) {
        const ids = missed[e].slice(0, Math.floor(engineRoomVia(e, brandId, now.getTime()).room / sampleSize));
        if (ids.length) promptIdsByEngine[e] = ids;
      }
      const ready = followEngines.filter((e) => promptIdsByEngine[e]);
      if (ready.length === 0) {
        postpone(brandId, f, followEngines);
        continue;
      }
      try {
        const batchId = await CrawlerOrchestrator.executeBatch({
          brandId,
          promptIdsByEngine,
          engines: ready,
          sampleSize,
          onStarted: (id) => {
            noteBatch(id, true);
            noteOpen(brandId, f.count + 1, { since: f.since, targets: f.targets });
          },
        });
        // Engines left out this time, or with room for only some of their questions, stay on the list
        scheduleFollowUp(brandId, batchId, f.count + 1, followEngines.filter((e) => (promptIdsByEngine[e]?.length ?? 0) < missed[e].length), { since: f.since, targets: f.targets });
      } catch (err) {
        if (err instanceof BatchRunningError || err instanceof NotInChargeError) continue; // retried on the next check
        console.error("[Scheduler] Follow-up slice failed:", (err as Error).message);
        scheduleFollowUp(brandId, null, FOLLOW_UPS_PER_DAY);
      }
    }
    if (state.lastRunDate === local.date) return;

    const brands = sqlite.prepare("SELECT id, name FROM brands ORDER BY created_at").all() as Array<{ id: string; name: string }>;
    const doneToday = (id: string) => getSettings<ScheduleState>(STATE_KEY, {}).brands?.[id] === local.date;
    const markStarted = (id: string) => updateState((s) => ({ ...s, brands: { ...(s.brands || {}), [id]: local.date } }));
    let pending = 0;
    for (const brand of brands) {
      if (doneToday(brand.id)) continue;
      const targets = stalestPromptIdsByEngine(brand.id, engines, perDay);
      // An engine with only its free browser is asked what that allows: at most its daily budget, and
      // now only what the last 24 hours left of it. The rest follows later today, as room frees up
      const promptIdsByEngine: Record<string, string[]> = {};
      const later: string[] = [];
      for (const e of engines) {
        const free = browserOnlyLeft(e, now.getTime());
        if (free) targets[e] = targets[e].slice(0, Math.max(1, Math.floor(free.perDay / sampleSize)));
        const ids = free ? targets[e].slice(0, Math.floor(free.left / sampleSize)) : targets[e];
        if (ids.length) promptIdsByEngine[e] = ids;
        if (ids.length < targets[e].length) later.push(e);
      }
      const day = { since: now.toISOString(), targets };
      if (Object.values(targets).every((ids) => ids.length === 0)) {
        markStarted(brand.id);
        continue;
      }
      const askNow = engines.filter((e) => promptIdsByEngine[e]);
      if (askNow.length === 0) {
        markStarted(brand.id);
        scheduleFollowUp(brand.id, null, 0, later, day);
        continue;
      }
      console.log(`[Scheduler] Daily rolling audit for ${brand.name}: ${perDay} stalest prompts per engine`);
      try {
        const batchId = await CrawlerOrchestrator.executeBatch({
          brandId: brand.id,
          promptIdsByEngine,
          engines: askNow,
          sampleSize,
          onStarted: (id) => {
            markStarted(brand.id);
            noteBatch(id);
            noteOpen(brand.id, 0, day);
          },
        });
        scheduleFollowUp(brand.id, batchId, 0, later, day);
      } catch (err) {
        if (err instanceof BatchRunningError || err instanceof NotInChargeError) {
          pending++;
          console.log(`[Scheduler] ${brand.name}: a batch is already running; will retry later today`);
        } else {
          console.error(`[Scheduler] ${brand.name} audit failed:`, (err as Error).message);
          if (!doneToday(brand.id)) pending++;
          // Started, then failed: its open questions are asked after the usual gap, not at once
          else scheduleFollowUp(brand.id, null, 0, engines.filter((e) => targets[e].length), day);
        }
      }
    }
    if (pending === 0) updateState((s) => ({ ...s, lastRunDate: local.date }));
  } finally {
    running = false;
  }
}

/** True while the rolling daily audit is starting or running its slices (the autopilot waits for it). */
export const rollingAuditRunning = () => running;

/**
 * Whether today's rolling audit still has to run: "due" from its hour until every client was
 * started, "soon" in the hour before. Audits the team asked for keep out of its way.
 */
export function dailyAuditState(now = new Date()): "off" | "later" | "soon" | "due" | "done" {
  const settings = getSettings<ScheduleSettings>("crawler_settings", {});
  if (!settings.scheduleEnabled) return "off";
  const tz = settings.scheduleTimeZone && isValidTimeZone(settings.scheduleTimeZone) ? settings.scheduleTimeZone : serverTimeZone();
  const hour = Math.min(23, Math.max(0, Number(settings.scheduleHour ?? 9)));
  const local = zonedDateHour(now, tz);
  if (getSettings<ScheduleState>(STATE_KEY, {}).lastRunDate === local.date) {
    // Already done today, but tomorrow's may be an hour away (a schedule at or just after midnight)
    return hour === 0 && local.hour === 23 ? "soon" : "done";
  }
  if (local.hour >= hour) return "due";
  return local.hour === hour - 1 ? "soon" : "later";
}

/**
 * Follow-ups still to come today, over all clients (they share the engines' limits): the engines
 * they ask, and whether one starts within the hour.
 */
export function pendingFollowUps(now = new Date()): { engines: string[]; soon: boolean } {
  const settings = getSettings<ScheduleSettings>("crawler_settings", {});
  if (!settings.scheduleEnabled) return { engines: [], soon: false };
  const tz = settings.scheduleTimeZone && isValidTimeZone(settings.scheduleTimeZone) ? settings.scheduleTimeZone : serverTimeZone();
  const today = zonedDateHour(now, tz).date;
  const left = Object.values(getSettings<ScheduleState>(STATE_KEY, {}).followUps ?? {}).filter((f) => f.date === today && f.count < FOLLOW_UPS_PER_DAY);
  return { engines: [...new Set(left.flatMap((f) => f.engines))], soon: left.some((f) => Date.parse(f.next) <= now.getTime() + 3_600_000) };
}

/** Questions per engine the daily audit needs each day, over all clients. */
export function dailyAuditNeed(): number {
  const settings = getSettings<ScheduleSettings>("crawler_settings", {});
  if (!settings.scheduleEnabled) return 0;
  const perDay = Math.min(200, Math.max(1, Number(settings.schedulePromptsPerDay ?? 15)));
  const sampleSize = Math.min(5, Math.max(1, Number(settings.sampleSize ?? 1)));
  const rows = getRawDb().prepare("SELECT COUNT(*) AS n FROM prompts WHERE active = 1 GROUP BY brand_id").all() as Array<{ n: number }>;
  return rows.reduce((sum, r) => sum + Math.min(perDay, Number(r.n)), 0) * sampleSize;
}

/** Starts the once-a-minute schedule check (idempotent across dev hot reloads). */
export function startScheduler(): void {
  const g = globalThis as any;
  if (g.__prismScheduler) return;
  // Batches left "running" by a previous process must not block audits or brand deletion
  recoverInterruptedBatches();
  const check = async () => {
    // The other place (computer or standby) asks the questions now
    if (!inCharge()) return;
    await Promise.all([
      runScheduledAuditsIfDue().catch((err) => console.error("[Scheduler]", err)),
      // A queued calibration of Google's location signal starts by itself once nothing blocks it
      runPendingCalibration(getActiveBrand()?.id ?? null).catch((err) => console.error("[Calibration]", err)),
      // Autopilot: keeps covering unanswered questions by itself until every engine has answered them all
      runAutopilot()
        .catch((err) => console.error("[Autopilot]", err))
        // Last, so audits the team asked for only use what the others leave
        .then(() => runTeamQueue())
        .catch((err) => console.error("[Team queue]", err)),
      runSlack().catch((err) => console.error("[Slack]", (err as Error).message)),
    ]);
  };
  // On Cloudflare nothing runs between requests: its alarm makes the check (deploy/cloudflare)
  g.__prismScheduler = g.__prismStorage ? check : setInterval(check, 60_000);
  console.log("[Scheduler] Rolling audit scheduler started");
}
