import { getSettings, setSettings } from "@prismgeo/db";

/**
 * Spends a SerpApi plan evenly over the month, so a small plan (the free one has 250 searches a
 * month) never runs dry in one audit. The account endpoint (free, not counted) tells how many
 * searches are left; a reserve is kept for calibration and checks; the rest is shared out per day
 * over the days left in the month. Every SerpApi request goes through spendSerpApi().
 * Several keys (one per line, or separated by commas or spaces) pool their plans. Each keeps its own
 * ledger and is shared out up to its own renewal date (SerpApi renews each account on the day it
 * signed up, not on the 1st), so searches that would lapse at a renewal are used first. One reserve
 * is kept for the whole pool, on the key that renews last, not one per key.
 */

export class ApiBudgetError extends Error {}

interface Ledger {
  /** UTC day (YYYY-MM-DD) the daily counters belong to. */
  day: string;
  /** Audit searches this computer sent today (calibration is counted apart, from the reserve). */
  usedToday: number;
  /** Calibration searches sent today, spent from the monthly reserve. */
  usedReserve: number;
  /** Searches left on the plan at the start of the day; null until the day's first account check. */
  leftAtDayStart: number | null;
  /** Plan size per month, from the account endpoint. */
  perMonth: number | null;
  /** Last account check (ISO) and the searches left then, minus what was sent since. */
  checkedAt: string | null;
  left: number | null;
  /** Day the plan renews (YYYY-MM-DD, from the account endpoint); null = the 1st of next month. */
  renewsOn?: string | null;
  /** Plan name, e.g. "Free Plan". */
  plan?: string | null;
  /** Why the last account check failed ("Invalid API key", offline), or null. */
  problem?: string | null;
  problemAt?: string | null;
}

const KEY = "serpapi_ledger";
/** Each key's ledger is stored apart, named by the key's last characters (never the whole key). */
const ledgerName = (key: string) => `${KEY}:${key.slice(-8)}`;
/** The keys in a saved key field: one key, or several on separate lines or separated by commas, semicolons or spaces. */
export const splitKeys = (raw: string | undefined | null): string[] => [...new Set(String(raw ?? "").split(/[\s,;]+/).filter(Boolean))];
export const serpApiKeys = splitKeys;
const configuredKeys = () => serpApiKeys(getSettings<{ serpapi?: string }>("byok_api_keys", {}).serpapi);
const ACCOUNT_TTL_MS = 10 * 60_000;
const today = (now: Date) => now.toISOString().slice(0, 10);
const daysLeftInMonth = (now: Date) => {
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0));
  return Math.max(1, end.getUTCDate() - now.getUTCDate() + 1);
};

/**
 * Days the spare searches are shared over. By default the rest of the month; with a "spend by" day
 * (1–28, Settings → Schedule) the plan is used up by that day, so a monthly report gets a full Google
 * snapshot instead of a few searches a day; after that day the remainder is shared over the month.
 */
const daysUntil = (now: Date, day: string) => Math.max(1, Math.round((Date.parse(`${day}T00:00:00Z`) - Date.parse(`${today(now)}T00:00:00Z`)) / 86_400_000));
const shareDays = (now: Date, spendByDay: number, renewsOn?: string | null) => {
  const base = renewsOn && /^\d{4}-\d{2}-\d{2}$/.test(renewsOn) && renewsOn > today(now) ? daysUntil(now, renewsOn) : daysLeftInMonth(now);
  const day = now.getUTCDate();
  return spendByDay >= 1 && day <= spendByDay ? Math.min(base, spendByDay - day + 1) : base;
};
/** The "spend by" day from Settings → Schedule, or 0 (spread over the month). */
const spendByDaySetting = () => {
  const v = Number(getSettings<{ serpapiSpendByDay?: number }>("crawler_settings", {}).serpapiSpendByDay);
  return Number.isInteger(v) && v >= 1 && v <= 28 ? v : 0;
};

/** Settings → Schedule → "SerpApi searches, at most per month" (all keys together), or 0 for no limit. */
const monthlyLimitSetting = () => {
  const v = Number(getSettings<{ serpapiMonthlyLimit?: number }>("crawler_settings", {}).serpapiMonthlyLimit);
  return Number.isInteger(v) && v > 0 ? v : 0;
};
/** Searches this computer sent per calendar month (UTC), all keys together: what the monthly limit counts. */
const MONTH_KEY = "serpapi_month";
const monthOf = (now: Date) => now.toISOString().slice(0, 7);
const daysInMonth = (now: Date) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).getUTCDate();
export function serpApiMonthUsed(now = new Date()): number {
  const m = getSettings<{ month?: string; used?: number }>(MONTH_KEY, {});
  return m.month === monthOf(now) ? Number(m.used) || 0 : 0;
}
function countMonth(n: number, now: Date): void {
  setSettings(MONTH_KEY, { month: monthOf(now), used: serpApiMonthUsed(now) + n });
}
/**
 * Today's ceiling under the monthly limit: what is left of it after the searches sent before today,
 * shared over the days left in the month, so a quiet day's searches move to the next days and the
 * month never goes over. Infinity when no limit is set.
 */
export function monthlyLimitToday(sentToday: number, now = new Date(), limit = monthlyLimitSetting()): number {
  if (!limit) return Infinity;
  const before = Math.max(0, serpApiMonthUsed(now) - sentToday);
  const daysLeft = daysInMonth(now) - now.getUTCDate() + 1;
  return Math.max(0, Math.floor((limit - before) / daysLeft));
}

/** Searches kept back each month for calibration and one-off checks: 10% of the plan (at least 10). */
export const reserveFor = (perMonth: number) => Math.max(10, Math.round(perMonth * 0.1));

type Account = {
  total_searches_left?: number;
  plan_searches_left?: number;
  searches_per_month?: number;
  plan_renewal_date?: string;
  plan_name?: string;
  account_status?: string;
  error?: string;
};
type Fetcher = (url: string) => Promise<Account>;
const defaultFetcher: Fetcher = async (url) => (await fetch(url, { signal: AbortSignal.timeout(10_000) })).json();
let fetcher: Fetcher = defaultFetcher;
/** Replaces the account lookup (tests). */
export function configureSerpApiAccountFetch(f: Fetcher | null): void {
  fetcher = f ?? defaultFetcher;
}

const EMPTY = (now: Date): Ledger => ({ day: today(now), usedToday: 0, usedReserve: 0, leftAtDayStart: null, perMonth: null, checkedAt: null, left: null });

/** The ledger for today: a new day starts its counters, and its share is set at the first account check. */
function load(key: string, now: Date): Ledger {
  const l = { ...EMPTY(now), ...getSettings<Partial<Ledger>>(ledgerName(key), {}) } as Ledger;
  return l.day === today(now) ? l : { ...l, day: today(now), usedToday: 0, usedReserve: 0, leftAtDayStart: null };
}

/**
 * Reads the account (free, at most every 10 minutes) and merges it into the CURRENT ledger in one
 * synchronous step, so searches recorded while the request was in flight are not lost.
 */
async function ensureFresh(key: string, now: Date): Promise<void> {
  const before = load(key, now);
  const recent = (at: string | null | undefined) => Boolean(at) && now.getTime() - Date.parse(at!) < ACCOUNT_TTL_MS;
  // A record written before renewal dates were kept (renewsOn undefined) is read again at once
  if (before.leftAtDayStart !== null && recent(before.checkedAt) && before.renewsOn !== undefined) return;
  if (before.problem && recent(before.problemAt)) return; // a refused key is asked again after 10 minutes
  let account: Account | null = null;
  let problem: string | null = null;
  try {
    account = await fetcher(`https://serpapi.com/account.json?api_key=${encodeURIComponent(key)}`);
    if (account?.error) problem = String(account.error).replace(/\s*Your API key should be here.*$/i, "").slice(0, 160);
  } catch {
    account = null; // offline: keep the last known numbers
    problem = "SerpApi could not be reached";
  }
  const l = load(key, now);
  l.problem = problem;
  l.problemAt = problem ? now.toISOString() : null;
  const fresh = account && !account.error ? Number(account.total_searches_left ?? account.plan_searches_left) : NaN;
  if (account && !account.error) {
    l.renewsOn = typeof account.plan_renewal_date === "string" ? account.plan_renewal_date.slice(0, 10) : null;
    l.plan = typeof account.plan_name === "string" ? account.plan_name : null;
  }
  if (Number.isFinite(fresh)) {
    // More left than at the start of the day: the plan renewed, and the new month's share starts now.
    // Otherwise the lower figure wins: SerpApi may not have counted searches sent moments ago.
    const startOfDay = l.leftAtDayStart ?? l.left;
    const renewed = typeof startOfDay === "number" && fresh > startOfDay;
    l.left = renewed || typeof l.left !== "number" ? fresh : Math.min(fresh, l.left);
    l.perMonth = Number(account!.searches_per_month) || l.perMonth;
    l.checkedAt = now.toISOString();
    if (renewed) Object.assign(l, { usedToday: 0, leftAtDayStart: fresh });
  }
  if (l.leftAtDayStart === null && typeof l.left === "number") l.leftAtDayStart = l.left + l.usedToday;
  setSettings(ledgerName(key), l);
}

/**
 * Today's allowance: what is left beyond the reserve, shared over the days until the plan renews
 * (or until the "spend by" day). `reserve` defaults to this plan's own; in a pool only the key that
 * renews last keeps one (poolReserves).
 */
export function dailyAllowance(
  l: Pick<Ledger, "leftAtDayStart" | "perMonth"> & { renewsOn?: string | null },
  now = new Date(),
  spendByDay = 0,
  reserve = reserveFor(l.perMonth ?? 250)
): number {
  // Unknown (never checked, or a damaged record): nothing to share out
  if (typeof l.leftAtDayStart !== "number" || !Number.isFinite(l.leftAtDayStart)) return 0;
  const spare = l.leftAtDayStart - reserve;
  return Math.max(0, Math.floor(spare / shareDays(now, spendByDay, l.renewsOn)));
}

/** Renewal day used for ordering; an unknown one counts as the 1st of next month. */
const renewalOf = (l: Ledger, now: Date) =>
  l.renewsOn && l.renewsOn > today(now) ? l.renewsOn : new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString().slice(0, 10);

/**
 * One reserve for the whole pool, held by the key that renews last (ties: the one with most left),
 * since its searches stay available longest. Every other key may be used up before it renews.
 */
function poolReserves(ls: { key: string; l: Ledger }[], now: Date): Map<string, number> {
  const out = new Map(ls.map(({ key }) => [key, 0]));
  const holder = [...ls].sort((a, b) => renewalOf(b.l, now).localeCompare(renewalOf(a.l, now)) || (b.l.left ?? 0) - (a.l.left ?? 0))[0];
  if (holder) out.set(holder.key, reserveFor(holder.l.perMonth ?? 250));
  return out;
}

/**
 * Records `n` SerpApi searches about to be sent and returns the key to send them with, or throws
 * ApiBudgetError when every key's share for today (or the reserve, for `purpose: "reserve"`) is used
 * up. `keys` is the saved field (one key or several). The check and the count happen in one
 * synchronous step after the account checks, so parallel requests cannot overspend.
 */
export async function spendSerpApi(keys: string, n = 1, purpose: "audit" | "reserve" = "audit", now = new Date()): Promise<string> {
  const list = serpApiKeys(keys);
  for (const key of list) await ensureFresh(key, now);
  const byDay = spendByDaySetting();
  const all = list.map((key) => ({ key, l: load(key, now) }));
  const known = all.filter(({ l }) => typeof l.left === "number" && Number.isFinite(l.left) && !isRefused(l));
  if (known.length === 0) {
    const why = all.map(({ l }) => l.problem).find(Boolean);
    throw new ApiBudgetError(`[SerpApi] The plan's remaining searches could not be checked${why ? ` (${why})` : ""}, so none are spent`);
  }
  const reserves = poolReserves(known, now);
  // Searches that lapse first are spent first: the key renewing soonest
  const order = [...known].sort((a, b) => renewalOf(a.l, now).localeCompare(renewalOf(b.l, now)));
  // Today's share is set at the day's first check; a key found empty since (a search answered "run
  // out of searches") has no room whatever its share says
  const sentToday = all.reduce((t, { l }) => t + l.usedToday + l.usedReserve, 0);
  const ceiling = monthlyLimitToday(sentToday, now);
  if (sentToday + n > ceiling) {
    const limit = monthlyLimitSetting();
    throw new ApiBudgetError(
      purpose === "audit"
        ? `[SerpApi] Today's share of the monthly limit is used (${sentToday} of ${ceiling}; ${serpApiMonthUsed(now)} of ${limit} sent this month). The rest is asked on the next days.`
        : `[SerpApi] The monthly limit of ${limit} searches leaves nothing for today`
    );
  }
  const pick = order.find(({ key, l }) => l.left! - n >= 0 && (purpose === "reserve" || l.usedToday + n <= dailyAllowance(l, now, byDay, reserves.get(key))));
  if (!pick) {
    if (purpose !== "audit") throw new ApiBudgetError("[SerpApi] The plan has no searches left this month");
    const used = known.reduce((t, { l }) => t + l.usedToday, 0);
    const share = known.reduce((t, { key, l }) => t + dailyAllowance(l, now, byDay, reserves.get(key)), 0);
    const left = known.reduce((t, { l }) => t + l.left!, 0);
    const reserve = [...reserves.values()].reduce((t, v) => t + v, 0);
    throw new ApiBudgetError(`[SerpApi] Today's share of the plan is used (${used} of ${share}; ${left} left this month, ${reserve} kept in reserve). The rest is asked on the next days.`);
  }
  const l = pick.l;
  if (purpose === "audit") l.usedToday += n;
  else l.usedReserve += n;
  l.left! -= n;
  setSettings(ledgerName(pick.key), l);
  countMonth(n, now);
  return pick.key;
}

/** A key SerpApi refuses (invalid, deleted or suspended account) is left out until it is accepted again. */
const isRefused = (l: Ledger) => Boolean(l.problem) && !/could not be reached/i.test(l.problem!);

/**
 * A search came back with an account error: "run out of searches" sets the key's searches to 0 until
 * the next account check; an invalid key is left out. Returns what was noted, or null for other errors.
 */
export function noteSerpApiAccountError(key: string, message: string, now = new Date()): "empty" | "refused" | null {
  const l = load(key, now);
  if (/run out of searches|no searches left|searches? (limit|quota)|plan.*(limit|exceeded)/i.test(message)) {
    l.left = 0;
    l.checkedAt = now.toISOString();
    setSettings(ledgerName(key), l);
    return "empty";
  }
  if (/invalid api key|api key.*(not valid|invalid)|account.*(suspended|disabled|deleted)/i.test(message)) {
    l.problem = message.slice(0, 160);
    l.problemAt = now.toISOString();
    setSettings(ledgerName(key), l);
    return "refused";
  }
  return null;
}

/** Reads the plan's remaining searches now (free, cached 10 minutes), so today's share is known before spending. */
export async function refreshSerpApiQuota(keys: string, now = new Date()): Promise<void> {
  for (const key of serpApiKeys(keys)) await ensureFresh(key, now);
}

/** One saved key as the Keys settings show it. `id` is "••••" and the key's last 4 characters. */
export interface SerpApiKeyState {
  id: string;
  status: "connected" | "empty" | "refused" | "unreachable" | "unchecked";
  plan: string | null;
  left: number | null;
  perMonth: number | null;
  renewsOn: string | null;
  usedToday: number;
  allowanceToday: number;
  reserve: number;
  problem: string | null;
  checkedAt: string | null;
}

const keyId = (key: string) => (key.length >= 12 ? `••••${key.slice(-4)}` : "••••");

/** Each saved key: its plan, what is left, when it renews and today's share (same order as saved). */
export function serpApiKeyStates(now = new Date(), keys: string[] = configuredKeys()): SerpApiKeyState[] {
  const byDay = spendByDaySetting();
  const all = keys.map((key) => ({ key, l: load(key, now) }));
  const usable = all.filter(({ l }) => typeof l.left === "number" && !isRefused(l));
  const reserves = poolReserves(usable, now);
  return all.map(({ key, l }) => {
    const refused = isRefused(l);
    const known = typeof l.left === "number";
    const status: SerpApiKeyState["status"] = refused ? "refused" : l.problem && !known ? "unreachable" : !known ? "unchecked" : l.left! <= 0 ? "empty" : "connected";
    return {
      id: keyId(key),
      status,
      plan: l.plan ?? null,
      left: known ? l.left : null,
      perMonth: l.perMonth,
      renewsOn: l.renewsOn ?? null,
      usedToday: l.usedToday,
      allowanceToday: refused ? 0 : dailyAllowance(l, now, byDay, reserves.get(key) ?? 0),
      reserve: reserves.get(key) ?? 0,
      problem: l.problem ?? null,
      checkedAt: l.checkedAt,
    };
  });
}

/** What the dashboard shows, added up over every saved key: searches left, kept in reserve, and today's share. */
export function serpApiBudgetState(now = new Date(), keys: string[] = configuredKeys()): { left: number | null; perMonth: number | null; reserve: number; allowanceToday: number; usedToday: number; usedReserve: number; checkedAt: string | null; keys: number; connected: number } {
  const states = serpApiKeyStates(now, keys);
  const ls = keys.map((k) => load(k, now));
  const usable = states.filter((s) => s.status === "connected" || s.status === "empty");
  if (usable.length === 0) return { left: null, perMonth: null, reserve: reserveFor(250), allowanceToday: 0, usedToday: 0, usedReserve: 0, checkedAt: null, keys: keys.length, connected: 0 };
  const sum = (f: (s: SerpApiKeyState) => number) => usable.reduce((t, s) => t + f(s), 0);
  const checked = usable.map((s) => s.checkedAt).filter(Boolean).sort() as string[];
  const sentToday = ls.reduce((t, l) => t + l.usedToday + l.usedReserve, 0);
  const ceiling = monthlyLimitToday(sentToday, now);
  return {
    left: sum((s) => s.left ?? 0),
    perMonth: sum((s) => s.perMonth ?? 250),
    reserve: sum((s) => s.reserve),
    // The monthly limit (Settings → Schedule), when set, caps what the keys' plans would allow today
    allowanceToday: Math.min(sum((s) => s.allowanceToday), Number.isFinite(ceiling) ? Math.max(0, ceiling - ls.reduce((t, l) => t + l.usedReserve, 0)) : Infinity),
    usedToday: ls.reduce((t, l) => t + l.usedToday, 0),
    usedReserve: ls.reduce((t, l) => t + l.usedReserve, 0),
    checkedAt: checked[0] ?? null,
    keys: keys.length,
    connected: states.filter((s) => s.status === "connected").length,
  };
}
