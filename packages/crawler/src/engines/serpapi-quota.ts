import { getSettings, setSettings } from "@prismgeo/db";

/**
 * Spends a SerpApi plan evenly over the month, so a small plan (the free one has 250 searches a
 * month) never runs dry in one audit. The account endpoint (free, not counted) tells how many
 * searches are left; a reserve is kept for calibration and checks; the rest is shared out per day
 * over the days left in the month. Every SerpApi request goes through spendSerpApi().
 * Several keys (separated by commas or spaces) pool their plans: each keeps its own ledger, and a
 * search goes to the first key with room in today's share.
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
}

const KEY = "serpapi_ledger";
/** Each key's ledger is stored apart, named by the key's last characters (never the whole key). */
const ledgerName = (key: string) => `${KEY}:${key.slice(-8)}`;
/** The keys in a saved SerpApi field: one key, or several separated by commas, semicolons or spaces. */
export const serpApiKeys = (raw: string | undefined | null): string[] => [...new Set(String(raw ?? "").split(/[\s,;]+/).filter(Boolean))];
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
const shareDays = (now: Date, spendByDay: number) => {
  const day = now.getUTCDate();
  return spendByDay >= 1 && day <= spendByDay ? spendByDay - day + 1 : daysLeftInMonth(now);
};
/** The "spend by" day from Settings → Schedule, or 0 (spread over the month). */
const spendByDaySetting = () => {
  const v = Number(getSettings<{ serpapiSpendByDay?: number }>("crawler_settings", {}).serpapiSpendByDay);
  return Number.isInteger(v) && v >= 1 && v <= 28 ? v : 0;
};

/** Searches kept back each month for calibration and one-off checks: 10% of the plan (at least 10). */
export const reserveFor = (perMonth: number) => Math.max(10, Math.round(perMonth * 0.1));

type Account = { total_searches_left?: number; plan_searches_left?: number; searches_per_month?: number; error?: string };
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
  if (before.checkedAt && before.leftAtDayStart !== null && now.getTime() - Date.parse(before.checkedAt) < ACCOUNT_TTL_MS) return;
  let account: Account | null = null;
  try {
    account = await fetcher(`https://serpapi.com/account.json?api_key=${encodeURIComponent(key)}`);
  } catch {
    account = null; // offline: keep the last known numbers
  }
  const l = load(key, now);
  const fresh = account && !account.error ? Number(account.total_searches_left ?? account.plan_searches_left) : NaN;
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

/** Today's allowance: what is left beyond the reserve, shared over the days left in the month (or until the "spend by" day). */
export function dailyAllowance(l: Pick<Ledger, "leftAtDayStart" | "perMonth">, now = new Date(), spendByDay = 0): number {
  // Unknown (never checked, or a damaged record): nothing to share out
  if (typeof l.leftAtDayStart !== "number" || !Number.isFinite(l.leftAtDayStart)) return 0;
  const spare = l.leftAtDayStart - reserveFor(l.perMonth ?? 250);
  return Math.max(0, Math.floor(spare / shareDays(now, spendByDay)));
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
  const known = list.map((key) => ({ key, l: load(key, now) })).filter(({ l }) => typeof l.left === "number" && Number.isFinite(l.left));
  if (known.length === 0) throw new ApiBudgetError("[SerpApi] The plan's remaining searches could not be checked, so none are spent");
  const pick = known.find(({ l }) => (purpose === "audit" ? l.usedToday + n <= dailyAllowance(l, now, byDay) : l.left! - n >= 0));
  if (!pick) {
    if (purpose !== "audit") throw new ApiBudgetError("[SerpApi] The plan has no searches left this month");
    const used = known.reduce((t, { l }) => t + l.usedToday, 0), share = known.reduce((t, { l }) => t + dailyAllowance(l, now, byDay), 0);
    const left = known.reduce((t, { l }) => t + l.left!, 0), reserve = known.reduce((t, { l }) => t + reserveFor(l.perMonth ?? 250), 0);
    throw new ApiBudgetError(`[SerpApi] Today's share of the plan is used (${used} of ${share}; ${left} left this month, ${reserve} kept in reserve). The rest is asked on the next days.`);
  }
  const l = pick.l;
  if (purpose === "audit") l.usedToday += n;
  else l.usedReserve += n;
  l.left! -= n;
  setSettings(ledgerName(pick.key), l);
  return pick.key;
}

/** Reads the plan's remaining searches now (free, cached 10 minutes), so today's share is known before spending. */
export async function refreshSerpApiQuota(keys: string, now = new Date()): Promise<void> {
  for (const key of serpApiKeys(keys)) await ensureFresh(key, now);
}

/** What the dashboard shows, added up over every saved key: searches left, kept in reserve, and today's share. */
export function serpApiBudgetState(now = new Date(), keys: string[] = configuredKeys()): { left: number | null; perMonth: number | null; reserve: number; allowanceToday: number; usedToday: number; usedReserve: number; checkedAt: string | null; keys: number } {
  const byDay = spendByDaySetting();
  const ls = keys.map((k) => load(k, now)).filter((l) => typeof l.left === "number");
  if (ls.length === 0) return { left: null, perMonth: null, reserve: reserveFor(250) * Math.max(1, keys.length), allowanceToday: 0, usedToday: 0, usedReserve: 0, checkedAt: null, keys: keys.length };
  const sum = (f: (l: Ledger) => number) => ls.reduce((t, l) => t + f(l), 0);
  const checked = ls.map((l) => l.checkedAt).filter(Boolean).sort();
  return {
    left: sum((l) => l.left ?? 0),
    perMonth: sum((l) => l.perMonth ?? 250),
    reserve: sum((l) => reserveFor(l.perMonth ?? 250)),
    allowanceToday: sum((l) => dailyAllowance(l, now, byDay)),
    usedToday: sum((l) => l.usedToday),
    usedReserve: sum((l) => l.usedReserve),
    checkedAt: checked[0] ?? null,
    keys: keys.length,
  };
}
