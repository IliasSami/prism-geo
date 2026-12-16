import { NextResponse } from "next/server";
import { z } from "zod";
import { getSettings, getRawDb, getDbPath } from "@prismgeo/db";
import { jsonError, parseBody, route } from "../_lib/http";
import { MASK, maskKeyList, maskProxyUrl, resolveKeyList, splitKeys, unmaskProxyUrl } from "../_lib/secrets";
import {
  BYOK_PROVIDERS,
  ENGINE_IDS,
  ENGINE_MODES,
  LIMITS,
  byokKeyError,
  byokSchema,
  engineSettingsSchema,
  intSchema,
  type ByokProvider,
} from "../_lib/validate";

export const dynamic = "force-dynamic";

const DEFAULT_ENGINES = {
  perplexity: true,
  google_aio: true,
  google_ai_mode: true,
  copilot: true,
  gemini: true,
  chatgpt: true,
  mode: "hybrid", // 'stealth' (browser only) | 'byok' | 'hybrid'; hybrid equals browser-only until a key is saved
  providerLocation: "United States",
  providerLanguage: "en",
  markets: "",
  // Only use routes that ask from the search location (a browser here only when this computer connects from there).
  // Off by default: audits run as before, and every answer records the country it was asked from.
  strictLocation: false,
  // Hybrid only: engines that ask through their keys first (the browser only when the keys cannot answer)
  keysFirst: [] as string[],
  // Hybrid only: engines that never use key routes (one capture method)
  browserOnly: [] as string[],
  // A city, state or postal code inside the country (Google's canonical name); "" = the whole country
  searchPlace: "",
};

const DEFAULT_CRAWLER = {
  sampleSize: 1,
  proxyUrl: "",
  scheduleEnabled: false,
  schedulePromptsPerDay: 15,
  scheduleHour: 9,
  // "safe": free engines get researched hourly/daily caps and long pauses; "fast": the old short pauses
  pacing: "safe",
  // IANA zone the start hour is in; the browser sends its own, the scheduler falls back to the server's
  scheduleTimeZone: "",
  // SerpApi: 0 = spread the plan over the month; 1–28 = use it up by that day (before a monthly report)
  serpapiSpendByDay: 0,
  serpapiMonthlyLimit: 0,
  // Cost ladder: USD a day that paid routes (DataForSEO, OpenAI, Perplexity, Apify) may spend once the
  // free browser budget and free key allowances are used; 0 = never pay
  paidDailyLimitUsd: 0.5,
};

const crawlerSchema = z.object({
  sampleSize: intSchema(1, 20, "Runs per question").optional(),
  proxyUrl: z
    .string({ error: "The proxy URL must be text" })
    .trim()
    .max(LIMITS.proxyUrl, "The proxy URL is too long")
    .refine(
      (v) => v === "" || v.includes(MASK) || /^(https?|socks5?):\/\/[^\s]+$/i.test(v),
      "Proxy URL must look like http://user:pass@host:port or socks5://host:port",
    )
    .optional(),
  scheduleEnabled: z.boolean({ error: "scheduleEnabled must be true or false" }).optional(),
  schedulePromptsPerDay: intSchema(1, 200, "Questions per day").optional(),
  scheduleHour: intSchema(0, 23, "The start hour").optional(),
  serpapiSpendByDay: intSchema(0, 28, "The SerpApi spend-by day").optional(),
  serpapiMonthlyLimit: intSchema(0, 1_000_000, "The SerpApi monthly limit").optional(),
  paidDailyLimitUsd: z
    .number({ error: "The daily limit for paid answers must be a number" })
    .min(0, "The daily limit for paid answers cannot be negative")
    .max(100, "The daily limit for paid answers can be at most $100")
    .optional(),
  pacing: z.enum(["safe", "fast"], { error: 'pacing must be "safe" or "fast"' }).optional(),
  desktopNotifications: z.boolean({ error: "desktopNotifications must be true or false" }).optional(),
  scheduleTimeZone: z
    .string({ error: "The time zone must be text" })
    .trim()
    .max(64)
    .refine((tz) => {
      if (tz === "") return true;
      try {
        new Intl.DateTimeFormat("en-US", { timeZone: tz });
        return true;
      } catch {
        return false;
      }
    }, "Unknown time zone")
    .optional(),
});

const settingsSchema = z
  .strictObject({ byok: byokSchema.optional(), engines: engineSettingsSchema.optional(), crawler: crawlerSchema.optional() })
  .refine((b) => b.byok || b.engines || b.crawler, "Send byok, engines or crawler");

/** Saved settings, restricted to known keys and types (older versions could store anything). */
function readSettings() {
  const rawByok = getSettings<Record<string, unknown>>("byok_api_keys", {});
  const byok = Object.fromEntries(BYOK_PROVIDERS.map((p) => [p, typeof rawByok[p] === "string" ? (rawByok[p] as string) : ""])) as Record<
    ByokProvider,
    string
  >;
  const storedEngines = { ...DEFAULT_ENGINES, ...getSettings<Record<string, unknown>>("engine_settings", {}) };
  const engines: Record<string, unknown> = Object.fromEntries(ENGINE_IDS.map((e) => [e, storedEngines[e] !== false]));
  engines.mode = (ENGINE_MODES as readonly unknown[]).includes(storedEngines.mode) ? storedEngines.mode : DEFAULT_ENGINES.mode;
  engines.providerLocation = typeof storedEngines.providerLocation === "string" && storedEngines.providerLocation ? storedEngines.providerLocation : DEFAULT_ENGINES.providerLocation;
  engines.markets = typeof storedEngines.markets === "string" ? storedEngines.markets : "";
  engines.strictLocation = storedEngines.strictLocation === true;
  engines.browserOnly = Array.isArray(storedEngines.browserOnly) ? (storedEngines.browserOnly as unknown[]).filter((e): e is string => (ENGINE_IDS as readonly unknown[]).includes(e)) : [];
  engines.keysFirst = Array.isArray(storedEngines.keysFirst) ? (storedEngines.keysFirst as unknown[]).filter((e): e is string => (ENGINE_IDS as readonly unknown[]).includes(e)) : [];
  engines.searchPlace = typeof storedEngines.searchPlace === "string" ? storedEngines.searchPlace : "";
  engines.providerLanguage = typeof storedEngines.providerLanguage === "string" && storedEngines.providerLanguage ? storedEngines.providerLanguage : DEFAULT_ENGINES.providerLanguage;
  const crawler = { ...DEFAULT_CRAWLER, ...getSettings<Record<string, unknown>>("crawler_settings", {}) } as typeof DEFAULT_CRAWLER;
  return { byok, engines, crawler };
}

export const GET = route("settings GET", async () => {
  const { byok, engines, crawler } = readSettings();
  return NextResponse.json({
    // Each saved key masked on its own line ("••••abcd"); a service may hold several
    byok: Object.fromEntries(Object.entries(byok).map(([k, v]) => [k, maskKeyList(v)])),
    hasRawByok: Object.fromEntries(Object.entries(byok).map(([k, v]) => [k, Boolean(v)])),
    keyCounts: Object.fromEntries(Object.entries(byok).map(([k, v]) => [k, splitKeys(v).length])),
    engines,
    crawler: { ...crawler, proxyUrl: maskProxyUrl(String(crawler.proxyUrl || "")) },
    dbPath: getDbPath(),
  });
});

/**
 * Saves { byok?, engines?, crawler? }. The whole body is validated first and written in one
 * transaction, so a mistake in one field saves nothing. Masked values (as returned by GET) mean
 * "unchanged"; an empty string or null clears a key.
 */
export const POST = route("settings POST", async (request: Request) => {
  const parsed = await parseBody(request, settingsSchema);
  if (!parsed.ok) return parsed.response;
  const { byok, engines, crawler } = parsed.data;
  const current = readSettings();
  const writes: Array<[string, unknown]> = [];

  if (byok) {
    const keys: Record<string, string> = { ...current.byok };
    for (const [provider, value] of Object.entries(byok)) {
      if (value === undefined) continue;
      // Masked entries (as GET returns them) keep their saved key; others are added; missing ones are removed
      const { keys: list, added } = resolveKeyList((value ?? "").trim(), current.byok[provider as ByokProvider]);
      for (const k of added) {
        const keyError = byokKeyError(provider, k);
        if (keyError) return jsonError(keyError, 400);
      }
      keys[provider] = list.join("\n");
    }
    writes.push(["byok_api_keys", keys]);
    // A new or changed paid key (DataForSEO, OpenAI, Perplexity, Apify) is tried at once, not after
    // the empty-balance pause (cost-ladder.ts)
    if (["dataforseo", "openai", "perplexity", "apify"].some((k) => (keys as Record<string, unknown>)[k] !== (current.byok as Record<string, unknown>)[k])) writes.push(["paid_route_empty", {}]);
  }

  if (engines) writes.push(["engine_settings", { ...current.engines, ...engines }]);

  if (crawler) {
    const { proxyUrl, ...rest } = crawler;
    const next = { ...current.crawler };
    for (const [k, v] of Object.entries(rest)) if (v !== undefined) (next as Record<string, unknown>)[k] = v;
    // The password is never sent to the browser; a masked one means "keep the saved password"
    if (proxyUrl !== undefined) {
      const unmasked = unmaskProxyUrl(proxyUrl, String(current.crawler.proxyUrl || ""));
      if (unmasked === null) {
        return jsonError("Proxy: the host or user name changed, so enter the proxy password again (the saved one is only kept for the same proxy).", 400);
      }
      next.proxyUrl = unmasked;
    }
    writes.push(["crawler_settings", next]);
  }

  const sqlite = getRawDb();
  const save = sqlite.prepare("INSERT OR REPLACE INTO system_settings (key, value_json, updated_at) VALUES (?, ?, ?)");
  const now = new Date().toISOString();
  sqlite.exec("BEGIN IMMEDIATE");
  try {
    for (const [key, value] of writes) save.run(key, JSON.stringify(value), now);
    sqlite.exec("COMMIT");
  } catch (err) {
    sqlite.exec("ROLLBACK");
    throw err;
  }
  return NextResponse.json({ success: true, message: "Settings saved" });
});
