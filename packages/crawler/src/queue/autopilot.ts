import { onRestart } from "../restart";
import { engineSettingsHere, noBrowserHere } from "../engines/engine-settings";
import { ENGINE_IDS, ENGINES } from "@prismgeo/core";
import { getRawDb, getSettings, setSettings, nowIso } from "@prismgeo/db";
import { CrawlerOrchestrator, BatchRunningError, closeStaleBatches, type EngineName } from "./crawler-orchestrator";
import { rollingAuditRunning, unansweredPromptIdsByEngine } from "./scheduler";
import { teamAuditActive } from "./team-queue";
import { getCalibration } from "./calibrate";
import { openActionFor } from "./action-requests";
import { browserCoolingDown } from "../engines/block-memory";
import { budgetExhausted, budgetLeftToday, enginePolicy } from "../engines/budgets";
import { isProfileConnected } from "../engines/profiles";
import { apiRouteFor, apiRoutesFor, type ApiKeys } from "../engines/api-engines";
import { paidAnswersLeftToday, paidRouteEmpty, refusedLastTime } from "../engines/cost-ladder";
import { refreshSerpApiQuota, serpApiBudgetState } from "../engines/serpapi-quota";
import { chatGptSignedInUsable } from "../engines/chatgpt";
import { notifyDesktop } from "../engines/notify";

/**
 * Autopilot: keeps auditing a client by itself, for days or weeks, until every engine has answered
 * every active question. Every few minutes, when nothing else is crawling, it asks each engine only
 * what it has never answered, sized to what that engine may still be asked today (free engines'
 * daily budgets, the SerpApi plan's daily share). Engines that rest after a block, wait for a person
 * (the bell) or keep refusing the automated browser are skipped and retried later. The plan lives in
 * the database, so a restart picks up where it stopped. When coverage is complete it says so; the
 * rolling daily schedule then keeps answers fresh.
 */

export interface AutopilotSettings {
  enabled?: boolean;
  /** Clients to cover (default: every client). */
  brandIds?: string[];
}

export interface AutopilotEngineState {
  engine: string;
  /** Questions this engine has never answered. */
  gaps: number;
  /** What it may still be asked today. */
  room: number;
  /** Why it is not asked now, or null when it is. */
  waiting: string | null;
}

export interface AutopilotState {
  status: "off" | "working" | "waiting" | "complete";
  checkedAt: string | null;
  brandId: string | null;
  lastBatchId: string | null;
  engines: AutopilotEngineState[];
  detail: string;
}

const STATE = "autopilot_state";
const CHECK_EVERY_MS = 5 * 60_000;
/** Paid routes without a monthly cap (DataForSEO, OpenAI…): questions per autopilot audit. */
const PAID_SLICE = 50;
/** An engine whose page refused questions is tried again after this long. */
const NOT_ACCEPTED_PAUSE_MS = 12 * 3_600_000;
/** An engine that got no answer in an autopilot step is left alone this long (no empty audits in a loop). */
const EMPTY_STEP_PAUSE_MS = 60 * 60_000;
const PAUSES = "autopilot_engine_pauses";
const pausedUntil = (engine: string) => getSettings<Record<string, string>>(PAUSES, {})[engine] ?? null;

/** Reasons that only a setup change can lift (see engineRoom). */
const SETUP_BLOCKER = /needs a signed-in Microsoft account|needs a SerpApi key/;

export const getAutopilotState = (): AutopilotState =>
  getSettings<AutopilotState>(STATE, { status: "off", checkedAt: null, brandId: null, lastBatchId: null, engines: [], detail: "" });

/** True when the engine stored an answer after `at` (ms): a later success lifts a "not accepted" pause. */
function answeredSince(engine: string, at: number): boolean {
  return Boolean(getRawDb().prepare("SELECT 1 FROM prompt_runs WHERE engine = ? AND created_at > ? LIMIT 1").get(engine, new Date(at).toISOString()));
}

/** The time of the engine's latest "page did not accept the question" failure, or null. */
function lastNotAccepted(engine: string): number | null {
  const rows = getRawDb()
    .prepare("SELECT errors_json, COALESCE(finished_at, created_at) AS at FROM crawl_batches WHERE errors_json LIKE ? ORDER BY created_at DESC LIMIT 5")
    .all(`%"${engine}"%not_accepted%`) as Array<{ errors_json: string; at: string }>;
  for (const r of rows) {
    try {
      if ((JSON.parse(r.errors_json) as Array<{ engine: string; kind: string }>).some((f) => f.engine === engine && f.kind === "not_accepted")) return Date.parse(r.at);
    } catch {
      // ignore unreadable rows
    }
  }
  return null;
}

/** What one engine may be asked now, and why not when it may not. */
export function engineRoom(engine: EngineName, brandId: string, now = Date.now()): { room: number; waiting: string | null } {
  const { room, waiting } = engineRoomVia(engine, brandId, now);
  return { room, waiting };
}

/**
 * engineRoom, with what the room comes from: the free browser's daily budget, a browser without one
 * (fast pacing), or keys, whose allowance today (`left`, before the cap per audit) engines share.
 */
export function engineRoomVia(engine: EngineName, brandId: string, now = Date.now()): { room: number; waiting: string | null; from?: "budget" | "unlimited" | "keys"; left?: number } {
  const settings = engineSettingsHere<{ mode?: string; keysFirst?: string[]; browserOnly?: string[] }>();
  const hybrid = settings.mode !== "byok" && settings.mode !== "stealth";
  const keysFirst = hybrid && Array.isArray(settings.keysFirst) && settings.keysFirst.includes(engine);
  const noKeys = hybrid && engine !== "google_ai_mode" && Array.isArray(settings.browserOnly) && settings.browserOnly.includes(engine);
  const keys = getSettings<ApiKeys>("byok_api_keys", {});
  const route = settings.mode === "stealth" || noKeys ? null : apiRouteFor(engine, keys);
  const browserOnly = !route;
  const label = ENGINES[engine].label;
  if (engine === "copilot" && !isProfileConnected("copilot")) return { room: 0, waiting: `${label} needs a signed-in Microsoft account` };
  if (engine === "google_ai_mode" && !route) return { room: 0, waiting: `${label} needs a SerpApi key, an Apify token or the DataForSEO data provider` };
  if (noBrowserHere() && !route) return { room: 0, waiting: `${label} needs a key or a data provider: this server has no browser` };
  // Only a human check holds the engine (as in the audit itself): an expired sign-in notice does not,
  // since the engine still answers logged out
  if (openActionFor(engine, brandId)?.kind === "human_check") return { room: 0, waiting: `${label} waits for you (see the bell)` };
  const pause = pausedUntil(engine);
  if (pause && Date.parse(pause) > now) return { room: 0, waiting: `${label} got no answer in the last step; will try again after ${pause.slice(11, 16)} UTC` };
  const refused = lastNotAccepted(engine);
  if (refused && now - refused < NOT_ACCEPTED_PAUSE_MS && !answeredSince(engine, refused)) return { room: 0, waiting: `${label}'s page did not accept questions recently; will try again after ${new Date(refused + NOT_ACCEPTED_PAUSE_MS).toISOString().slice(11, 16)} UTC` };

  // Cost ladder (cost-ladder.ts): the free browser first, within its safe daily budget; then the key
  // routes, cheapest first: SerpApi's free daily share, then paid answers within today's paid cap.
  // Key routes size the slice for AI Mode (no browser route), in "keys only" mode, while the browser
  // rests after a block, and once the browser's free daily budget is used. Sizing these by the
  // browser budget started empty audits every few minutes.
  const keyRoom = (): { room: number; waiting: string | null; from?: "keys"; left?: number } => {
    const kinds = apiRoutesFor(engine, keys).map((r) => r.kind);
    let quota = 0;
    if (kinds.includes("serpapi")) {
      const b = serpApiBudgetState(new Date(now));
      quota = Math.max(0, b.allowanceToday - b.usedToday);
    }
    // Not while every saved Gemini key is refused for lack of quota (free keys have no web search)
    if (kinds.includes("gemini") && !refusedLastTime("gemini")) quota = Math.max(quota, PAID_SLICE); // the free tier has its own per-minute limits
    const hasPaid = kinds.some((k) => k !== "serpapi" && k !== "gemini");
    const left = quota + paidAnswersLeftToday(kinds, new Date(now));
    const room = Math.min(PAID_SLICE, left);
    if (room > 0) return { room, waiting: null, from: "keys", left };
    const free = kinds.includes("serpapi") ? "today's SerpApi share" : "today's free allowance";
    const empty = kinds.includes("dataforseo") ? paidRouteEmpty("dataforseo", new Date(now)) : null;
    if (empty) return { room: 0, waiting: `${label}: ${free} is used and the DataForSEO balance is empty (top it up at app.dataforseo.com); continues tomorrow or after a top-up` };
    return { room: 0, waiting: `${label}: ${free}${hasPaid ? " and today's paid limit are" : " is"} used; continues tomorrow` };
  };
  const resting = browserCoolingDown(engine, now);
  if (route && (engine === "google_ai_mode" || settings.mode === "byok" || resting)) return keyRoom();
  if (resting && browserOnly) return { room: 0, waiting: `${label} rests after a block until ${resting.until.slice(11, 16)} UTC` };
  const signedIn = engine === "chatgpt" ? chatGptSignedInUsable(now) : isProfileConnected(engine);
  const day = budgetExhausted(engine, signedIn, now);
  if (keysFirst && route) {
    // As in the audit itself: once the keys are spent, the free browser carries on while it has room
    const viaKeys = keyRoom();
    if (viaKeys.room > 0 || day?.window === "day") return viaKeys;
  }
  if (day?.window === "day") return route ? keyRoom() : { room: 0, waiting: `${label} reached its safe daily limit; continues tomorrow` };
  // The hourly cap is handled inside the audit (it waits); what is left of the day decides the slice
  const left = budgetLeftToday(engine, signedIn, now);
  return { room: Number.isFinite(left) ? left : PAID_SLICE, waiting: null, from: Number.isFinite(left) ? "budget" : "unlimited" };
}

/** Questions left in 24 hours for an engine that only has its free browser; null when keys can answer it or there is no cap. */
export function browserOnlyLeft(engine: EngineName, now = Date.now()): { left: number; perDay: number } | null {
  const settings = engineSettingsHere<{ mode?: string; browserOnly?: string[] }>();
  const noKeys = settings.mode === "stealth" || (settings.mode !== "byok" && settings.browserOnly?.includes(engine)) || !apiRouteFor(engine, getSettings<ApiKeys>("byok_api_keys", {}));
  if (!noKeys || engine === "google_ai_mode") return null;
  const signedIn = engine === "chatgpt" ? chatGptSignedInUsable(now) : isProfileConnected(engine);
  const { perDay } = enginePolicy(engine, signedIn);
  return Number.isFinite(perDay) ? { left: budgetLeftToday(engine, signedIn, now), perDay } : null;
}

/** Turns the autopilot on or off; its status says so at once (the next step follows within minutes). */
export function setAutopilotEnabled(enabled: boolean): AutopilotState {
  setSettings("autopilot", { ...getSettings<AutopilotSettings>("autopilot", {}), enabled });
  const state: AutopilotState = enabled
    ? { ...getAutopilotState(), status: "waiting", detail: "Starting: the first step follows within a few minutes." }
    : { ...getAutopilotState(), status: "off", detail: "Autopilot is off" };
  setSettings(STATE, state);
  lastCheck = 0;
  return state;
}

let busy = false;
/** True while a step is starting or running; its audit is only in the database a little later. */
export const autopilotBusy = () => busy;
let lastCheck = 0;
onRestart(() => {
  busy = false;
  lastCheck = 0;
});

/** One autopilot step: starts the next audit slice when one can run. Called by the scheduler every minute. */
export async function runAutopilot(now = Date.now()): Promise<void> {
  const settings = getSettings<AutopilotSettings>("autopilot", {});
  if (!settings.enabled) {
    if (getAutopilotState().status !== "off") setSettings(STATE, { ...getAutopilotState(), status: "off", detail: "Autopilot is off" });
    return;
  }
  if (busy || now - lastCheck < CHECK_EVERY_MS) return;
  lastCheck = now;
  const db = getRawDb();
  // One crawl at a time on this computer (audits, the rolling schedule, calibration): engines share
  // its address and its saved profiles. A row left "running" by a process that died is closed first,
  // or it would hold the autopilot until something else happened to close it
  closeStaleBatches();
  if ((db.prepare("SELECT COUNT(*) AS n FROM crawl_batches WHERE status = 'running'").get() as { n: number }).n > 0) return;
  if (rollingAuditRunning() || teamAuditActive() || getCalibration()?.status === "running") return;

  busy = true;
  try {
    // Today's SerpApi share is only known once the plan was read (free; at most every 10 minutes)
    const serpapiKey = getSettings<ApiKeys>("byok_api_keys", {}).serpapi;
    if (serpapiKey) await refreshSerpApiQuota(serpapiKey, new Date(now));
    const engineSettings = engineSettingsHere<Record<string, unknown>>();
    const enabled = ENGINE_IDS.filter((e) => engineSettings[e] !== false) as EngineName[];
    // Nothing switched on means nothing to cover, not "complete"
    if (enabled.length === 0) {
      setSettings(STATE, { status: "waiting", checkedAt: nowIso(), brandId: null, lastBatchId: getAutopilotState().lastBatchId, engines: [], detail: "No engine is switched on (Settings → Engines & access)." } satisfies AutopilotState);
      return;
    }
    const brands = (db.prepare("SELECT id, name FROM brands ORDER BY created_at").all() as Array<{ id: string; name: string }>).filter(
      (b) => !settings.brandIds?.length || settings.brandIds.includes(b.id)
    );
    let allComplete = true;
    for (const brand of brands) {
      const gaps = unansweredPromptIdsByEngine(brand.id, enabled);
      const engines: AutopilotEngineState[] = enabled.map((engine) => {
        const { room, waiting } = gaps[engine].length ? engineRoom(engine, brand.id, now) : { room: 0, waiting: null };
        return { engine, gaps: gaps[engine].length, room, waiting };
      });
      // Engines that cannot run at all until set up (Copilot without an account, AI Mode without a
      // key) are shown but do not keep coverage from being complete
      const open = engines.filter((e) => e.gaps > 0 && !(e.waiting && SETUP_BLOCKER.test(e.waiting)));
      if (open.length === 0) continue;
      allComplete = false;
      const ready = open.filter((e) => e.room > 0 && !e.waiting);
      if (ready.length === 0) {
        setSettings(STATE, { status: "waiting", checkedAt: nowIso(), brandId: brand.id, lastBatchId: getAutopilotState().lastBatchId, engines, detail: `${brand.name}: every engine with questions left is waiting (limits, rest or the bell); checking again in a few minutes.` } satisfies AutopilotState);
        continue;
      }
      const promptIdsByEngine = Object.fromEntries(ready.map((e) => [e.engine, gaps[e.engine].slice(0, e.room)]));
      const asked = ready.map((e) => `${ENGINES[e.engine as EngineName].label} ${Math.min(e.room, e.gaps)}`).join(", ");
      console.log(`[Autopilot] ${brand.name}: asking the unanswered questions (${asked})`);
      setSettings(STATE, { status: "working", checkedAt: nowIso(), brandId: brand.id, lastBatchId: null, engines, detail: `${brand.name}: asking ${asked}` } satisfies AutopilotState);
      try {
        const batchId = await CrawlerOrchestrator.executeBatch({
          brandId: brand.id,
          engines: ready.map((e) => e.engine as EngineName),
          promptIdsByEngine,
          sampleSize: 1,
          onStarted: (id) => setSettings(STATE, { ...getAutopilotState(), lastBatchId: id }),
        });
        setSettings(STATE, { ...getAutopilotState(), lastBatchId: batchId, checkedAt: nowIso() });
        // An engine with no answer in this step (limits, blocks, refusals) waits an hour before the next try
        const answered = new Set((db.prepare("SELECT DISTINCT engine FROM prompt_runs WHERE batch_id = ?").all(batchId) as Array<{ engine: string }>).map((r) => r.engine));
        const until = new Date(Date.now() + EMPTY_STEP_PAUSE_MS).toISOString();
        const pauses = { ...getSettings<Record<string, string>>(PAUSES, {}) };
        for (const e of ready) if (!answered.has(e.engine)) pauses[e.engine] = until;
        setSettings(PAUSES, pauses);
      } catch (err) {
        if (!(err instanceof BatchRunningError)) console.error(`[Autopilot] ${brand.name}:`, (err as Error).message);
      }
      return; // one slice per step; the next step looks again
    }
    if (allComplete && getAutopilotState().status !== "complete") {
      const fresh = getSettings<{ scheduleEnabled?: boolean }>("crawler_settings", {}).scheduleEnabled
        ? "The rolling daily schedule keeps answers fresh."
        : "Turn on the rolling daily schedule (Settings → Schedule) to keep answers fresh.";
      setSettings(STATE, { status: "complete", checkedAt: nowIso(), brandId: null, lastBatchId: getAutopilotState().lastBatchId, engines: [], detail: `Every switched-on engine has answered every active question. ${fresh}` } satisfies AutopilotState);
      notifyDesktop("PrismGEO: coverage complete", "Every engine has answered every active question.");
    }
  } finally {
    busy = false;
  }
}
