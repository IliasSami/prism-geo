import { onRestart } from "../restart";
import { getRawDb, getSettings, setSettings } from "@prismgeo/db";
import { ApiBudgetError } from "./serpapi-quota";

/**
 * The cost ladder: every question is answered by the cheapest route that can give a usable answer.
 *
 *   1. free     the browser on this computer (logged out or signed in), within its safe budgets
 *               (budgets.ts), while it is not resting after a block and its answers are usable
 *   2. quota    free allowances of saved keys: SerpApi's free plan (shared out per day, see
 *               serpapi-quota.ts) and a Gemini API key's own quota (free keys have
 *               none for answers with web search; checked 2026-12-27)
 *   3. paid     pay-as-you-go: DataForSEO, OpenAI, a Perplexity key, Apify; capped per day by
 *               Settings → Schedule → "Paid answers, at most per day" (paidDailyLimitUsd)
 *
 * A route is skipped when it cannot answer now (budget used, key refused, cap reached) and the next
 * one is tried; when every route of an engine is spent, the rest waits for the next day. Google AI
 * Mode has no browser route (Google blocks automated browsers there), so it starts at step 2.
 * In "keys only" mode the browser step is left out; in "browser only" mode steps 2 and 3 are.
 */
export type RouteKind = "dataforseo" | "gemini" | "openai" | "perplexity" | "serpapi" | "apify";
export type CostTier = "quota" | "paid";

/** Which routes cost money per answer. SerpApi's free plan does not; a Gemini key's own quota is billed by Google. */
export const ROUTE_TIER: Record<RouteKind, CostTier> = { serpapi: "quota", gemini: "quota", dataforseo: "paid", openai: "paid", perplexity: "paid", apify: "paid" };

/**
 * Cost of one answer in USD, used to keep the daily cap when a provider does not report its price.
 * DataForSEO reports the real cost of each task, which is recorded instead (flags.costUsd). The
 * others are deliberately high estimates (search-enabled model calls, an actor run), so the cap is
 * reached early rather than late; they are marked as estimates on the stored answer.
 */
export const ESTIMATED_COST_USD: Record<RouteKind, number> = { dataforseo: 0.006, openai: 0.03, perplexity: 0.01, apify: 0.02, serpapi: 0, gemini: 0 };

/** Default daily cap for paid answers, in USD: about 80 DataForSEO answers. 0 turns paid routes off. */
export const DEFAULT_PAID_DAILY_LIMIT_USD = 0.5;

/** The daily cap from Settings → Schedule (crawler_settings.paidDailyLimitUsd). */
export function paidDailyLimitUsd(): number {
  const v = Number(getSettings<{ paidDailyLimitUsd?: number }>("crawler_settings", {}).paidDailyLimitUsd);
  return Number.isFinite(v) && v >= 0 ? v : DEFAULT_PAID_DAILY_LIMIT_USD;
}

/** The daily paid cap is reached (or paid routes are off): the engine waits for tomorrow or the browser. */
export class PaidBudgetError extends ApiBudgetError {}
/** A free key route that was refused for lack of quota recently, and is not asked again until later. */
export class FreeRouteEmptyError extends Error {}

/**
 * A paid route whose account refused for lack of money (DataForSEO 40200 "Payment Required") is
 * remembered as empty for a few hours, so audits stop sending questions that are refused one by
 * one and the autopilot stops starting audits that cannot be answered. After the pause one call
 * checks again (a refused call costs nothing); an answer through the route clears it at once.
 */
const EMPTY_KEY = "paid_route_empty";
export const EMPTY_RECHECK_MS = 6 * 3_600_000;
type EmptyMark = { at: string; reason: string };

/**
 * The empty mark of one saved login (`id`, its last characters) or, without `id`, of the whole route:
 * empty only when every saved login of that kind is. A mark without a login (older versions) covers all.
 */
export function paidRouteEmpty(kind: RouteKind, now = new Date(), id?: string): (EmptyMark & { until: string }) | null {
  const marks = getSettings<Record<string, EmptyMark>>(EMPTY_KEY, {});
  const live = (mark: EmptyMark | undefined) => {
    if (!mark) return null;
    const until = new Date(Date.parse(mark.at) + EMPTY_RECHECK_MS);
    return until > now ? { ...mark, until: until.toISOString() } : null;
  };
  const whole = live(marks[kind]);
  if (whole) return whole;
  if (id) return live(marks[`${kind}:${id}`]);
  // Saved logins decide; with none saved (keys passed in directly), the logins that have marks
  const saved = savedLogins(kind);
  const ids = saved.length ? saved : Object.keys(marks).filter((n) => n.startsWith(`${kind}:`)).map((n) => n.slice(kind.length + 1));
  if (ids.length === 0) return null;
  const each = ids.map((i) => live(marks[`${kind}:${i}`]));
  if (each.some((m) => !m)) return null;
  return each.sort((a, b) => a!.until.localeCompare(b!.until))[0];
}

/**
 * True when every saved key of a route was refused for lack of quota the last time it was asked, also
 * after the pause: one call may check again, but nothing should be planned on it until it has answered.
 */
export const refusedLastTime = (kind: RouteKind): boolean => paidRouteEmpty(kind, new Date(0)) !== null;

/** The saved logins of a route kind, as the ids empty marks use (last 8 characters). */
function savedLogins(kind: RouteKind): string[] {
  const raw = getSettings<Record<string, string>>("byok_api_keys", {})[kind];
  return [...new Set(String(raw ?? "").split(/[\s,;]+/).filter(Boolean))].map((c) => c.slice(-8));
}

export function markPaidRouteEmpty(kind: RouteKind, reason: string, now = new Date(), id?: string): void {
  const marks = getSettings<Record<string, EmptyMark>>(EMPTY_KEY, {});
  // Parallel workers refused within the same pause keep the first time, so the pause is not stretched
  if (paidRouteEmpty(kind, now, id)) return;
  setSettings(EMPTY_KEY, { ...marks, [id ? `${kind}:${id}` : kind]: { at: now.toISOString(), reason } });
}

export function clearPaidRouteEmpty(kind: RouteKind, id?: string): void {
  const marks = getSettings<Record<string, EmptyMark>>(EMPTY_KEY, {});
  // Without a login: the route and every login of it (a top-up, a new login saved)
  const names = id ? [kind, `${kind}:${id}`] : Object.keys(marks).filter((n) => n === kind || n.startsWith(`${kind}:`));
  if (!names.some((n) => marks[n])) return;
  for (const n of names) delete marks[n];
  setSettings(EMPTY_KEY, marks);
}

/** Calls admitted today but not yet stored as answers, so parallel workers cannot overspend. */
let inFlight = { day: "", usd: 0 };
onRestart(() => (inFlight = { day: "", usd: 0 }));
const utcDay = (now: Date) => now.toISOString().slice(0, 10);

/** USD spent on paid answers today (UTC), from the stored answers' recorded or estimated cost. */
export function paidSpentTodayUsd(now = new Date()): number {
  const row = getRawDb()
    .prepare("SELECT COALESCE(SUM(CAST(json_extract(flags_json, '$.costUsd') AS REAL)), 0) AS usd FROM prompt_runs WHERE created_at >= ? AND json_extract(flags_json, '$.costUsd') IS NOT NULL")
    .get(`${utcDay(now)}T00:00:00.000Z`) as { usd: number } | undefined;
  return Number(row?.usd) || 0;
}

/** What is left of today's paid cap, in USD. */
export function paidRoomTodayUsd(now = new Date()): number {
  const pending = inFlight.day === utcDay(now) ? inFlight.usd : 0;
  return Math.max(0, paidDailyLimitUsd() - paidSpentTodayUsd(now) - pending);
}

/**
 * Admits one paid call of `kind` against today's cap, or throws PaidBudgetError. Returns a release
 * function to call once the call has finished (its real cost is then in the database, or it failed).
 */
export function admitPaidCall(kind: RouteKind, now = new Date(), id?: string): () => void {
  const est = ESTIMATED_COST_USD[kind] ?? 0;
  const empty = paidRouteEmpty(kind, now, id);
  if (empty && ROUTE_TIER[kind] !== "paid") throw new FreeRouteEmptyError(`${empty.reason} (checked again after ${empty.until.slice(11, 16)} UTC)`);
  if (ROUTE_TIER[kind] !== "paid") return () => {};
  if (empty) throw new PaidBudgetError(`${empty.reason} (checked again after ${empty.until.slice(11, 16)} UTC)`);
  const limit = paidDailyLimitUsd();
  if (limit <= 0) throw new PaidBudgetError("Paid answers are switched off (Settings → Schedule → paid answers per day is $0)");
  if (paidRoomTodayUsd(now) < est) {
    throw new PaidBudgetError(`Today's limit for paid answers is used ($${paidSpentTodayUsd(now).toFixed(3)} of $${limit.toFixed(2)}). The rest is asked tomorrow or through the free browser.`);
  }
  const day = utcDay(now);
  if (inFlight.day !== day) inFlight = { day, usd: 0 };
  inFlight.usd += est;
  let released = false;
  return () => {
    if (released || inFlight.day !== day) return;
    released = true;
    inFlight.usd = Math.max(0, inFlight.usd - est);
  };
}

/** How many paid answers today's cap still allows at the cheapest paid price of a route list. */
export function paidAnswersLeftToday(kinds: RouteKind[], now = new Date()): number {
  const paid = kinds.filter((k) => ROUTE_TIER[k] === "paid" && !paidRouteEmpty(k, now)).map((k) => ESTIMATED_COST_USD[k]);
  if (!paid.length) return 0;
  return Math.floor(paidRoomTodayUsd(now) / Math.min(...paid));
}

/**
 * Whether this computer's browser gives usable answers for an engine. An engine that tailors most of
 * its recent answers to where this computer is (flags.localisedTo, which the analysis leaves out) is
 * not a free route in practice: those answers are spent and then discarded. Needs at least 10 recent
 * browser answers to judge; until then the browser is trusted.
 */
export function browserAnswersUsable(engine: string, recent = 20, threshold = 0.5): boolean {
  const rows = getRawDb()
    .prepare("SELECT flags_json FROM prompt_runs WHERE engine = ? AND capture_method IN ('browser', 'browser_signed_in') ORDER BY created_at DESC LIMIT ?")
    .all(engine, recent) as { flags_json: string }[];
  if (rows.length < 10) return true;
  const localised = rows.filter((r) => {
    try {
      return Boolean(JSON.parse(r.flags_json || "{}").localisedTo);
    } catch {
      return false;
    }
  }).length;
  return localised / rows.length < threshold;
}
