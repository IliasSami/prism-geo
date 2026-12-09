import { NextResponse } from "next/server";
import { getSettings } from "@prismgeo/db";
import { paidRouteEmpty, refreshSerpApiQuota, serpApiKeyStates, type ApiKeys } from "@prismgeo/crawler";
import { route } from "../../_lib/http";
import { maskKey, splitKeys } from "../../_lib/secrets";
import { BYOK_PROVIDERS, type ByokProvider } from "../../_lib/validate";

export const dynamic = "force-dynamic";

/**
 * One saved key as Settings → Keys shows it. `id` is the key masked the same way GET /api/settings
 * masks it, so the page can put the status next to the key. Nothing here costs a search or credit:
 * each check uses the service's own free account or model-list endpoint, cached for 10 minutes.
 */
export interface KeyStatus {
  id: string;
  status: "connected" | "empty" | "refused" | "unreachable" | "saved";
  /** One line: plan, what is left, when it renews, today's share or the balance. */
  detail: string;
  /** SerpApi only: the numbers behind the line. */
  left?: number | null;
  perMonth?: number | null;
  renewsOn?: string | null;
  usedToday?: number;
  allowanceToday?: number;
  reserve?: number;
}

const TTL_MS = 10 * 60_000;
const cache = new Map<string, { at: number; value: Omit<KeyStatus, "id"> }>();

async function cached(provider: string, key: string, check: () => Promise<Omit<KeyStatus, "id">>): Promise<KeyStatus> {
  const name = `${provider}:${key.slice(-8)}`;
  const hit = cache.get(name);
  if (hit && Date.now() - hit.at < TTL_MS) return { id: maskKey(key), ...hit.value };
  let value: Omit<KeyStatus, "id">;
  try {
    value = await check();
  } catch {
    value = { status: "unreachable", detail: "The service could not be reached to check this key; it is still used" };
  }
  // A failed reach is asked again next time, not remembered
  if (value.status !== "unreachable") cache.set(name, { at: Date.now(), value });
  return { id: maskKey(key), ...value };
}

const get = (url: string, headers: Record<string, string> = {}) => fetch(url, { headers, signal: AbortSignal.timeout(10_000) });
const refusedOr = (res: Response, ok: () => Promise<Omit<KeyStatus, "id">> | Omit<KeyStatus, "id">) =>
  res.status === 401 || res.status === 403 ? { status: "refused" as const, detail: `The service refused this key (${res.status}); it is skipped` } : res.ok ? ok() : { status: "unreachable" as const, detail: `The service answered ${res.status}; the key is still used` };

const fmtDay = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

const checks: Partial<Record<ByokProvider, (key: string) => Promise<Omit<KeyStatus, "id">>>> = {
  dataforseo: async (credential) => {
    const res = await get("https://api.dataforseo.com/v3/appendix/user_data", { authorization: `Basic ${Buffer.from(credential).toString("base64")}` });
    return refusedOr(res, async () => {
      const body = (await res.json()) as { status_code?: number; status_message?: string; tasks?: Array<{ result?: Array<{ money?: { balance?: number } }> }> };
      if (body.status_code === 40100 || body.status_code === 40104) return { status: "refused", detail: `DataForSEO refused this login (${body.status_message ?? body.status_code}); it is skipped` };
      const raw = body.tasks?.[0]?.result?.[0]?.money?.balance;
      if (typeof raw !== "number") return { status: "connected", detail: "Login accepted" };
      const balance = Math.max(0, raw);
      const others = splitKeys(getSettings<Record<string, string>>("byok_api_keys", {}).dataforseo).length > 1;
      if (balance < 0.01) return { status: "empty", detail: `Balance $${balance.toFixed(2)}: top it up at app.dataforseo.com${others ? "; the next login answers meanwhile" : "; until then the free routes carry on"}` };
      const marked = paidRouteEmpty("dataforseo", new Date(), credential.slice(-8));
      return { status: "connected", detail: `Balance $${balance.toFixed(2)}${marked ? " (topped up since it was found empty; used again from the next audit)" : ""}` };
    });
  },
  gemini: async (key) => {
    const res = await get(`https://generativelanguage.googleapis.com/v1beta/models?pageSize=1&key=${encodeURIComponent(key)}`);
    // Google answers 400 "API key not valid" for a wrong key
    if (res.status === 400) return { status: "refused", detail: "Google says this key is not valid; it is skipped" };
    return refusedOr(res, () => ({ status: "connected", detail: "Key accepted (free tier limits apply per key)" }));
  },
  openai: async (key) => {
    const res = await get("https://api.openai.com/v1/models", { authorization: `Bearer ${key}` });
    return refusedOr(res, () => ({ status: "connected", detail: "Key accepted (paid per answer)" }));
  },
  apify: async (token) => {
    const res = await get("https://api.apify.com/v2/users/me", { authorization: `Bearer ${token}` });
    return refusedOr(res, async () => {
      const body = (await res.json()) as { data?: { plan?: { id?: string } } };
      const plan = body.data?.plan?.id;
      return { status: "connected", detail: plan ? `Token accepted (${plan} plan)` : "Token accepted" };
    });
  },
};

/** GET: every saved key of every service, with whether it works and what it has left. */
export const GET = route("settings keys GET", async () => {
  const saved = getSettings<ApiKeys & Record<string, string>>("byok_api_keys", {});
  const out: Record<string, KeyStatus[]> = {};

  const serp = splitKeys(saved.serpapi);
  if (serp.length) {
    await refreshSerpApiQuota(serp.join("\n"));
    out.serpapi = serpApiKeyStates(new Date(), serp).map((s) => ({
      id: s.id,
      status: s.status === "unchecked" ? "unreachable" : s.status,
      detail:
        s.status === "refused"
          ? `SerpApi refused this key (${s.problem ?? "invalid"}); it is skipped`
          : s.status === "unreachable" || s.status === "unchecked"
            ? "Not checked yet: SerpApi could not be reached"
            : [
                `${s.plan ?? "Plan"}: ${s.left} of ${s.perMonth ?? "?"} searches left`,
                s.renewsOn ? `renews ${fmtDay(s.renewsOn)}` : null,
                s.status === "empty" ? "used up until then" : `today ${s.usedToday} of ${s.allowanceToday} used`,
                s.reserve ? `${s.reserve} kept in reserve` : null,
              ]
                .filter(Boolean)
                .join(" · "),
      left: s.left,
      perMonth: s.perMonth,
      renewsOn: s.renewsOn,
      usedToday: s.usedToday,
      allowanceToday: s.allowanceToday,
      reserve: s.reserve,
    }));
  }

  await Promise.all(
    BYOK_PROVIDERS.filter((p) => p !== "serpapi").map(async (p) => {
      const keys = splitKeys(saved[p]);
      if (!keys.length) return;
      const check = checks[p];
      out[p] = await Promise.all(keys.map((k) => (check ? cached(p, k, () => check(k)) : Promise.resolve({ id: maskKey(k), status: "saved" as const, detail: "Saved; checked on its first answer" }))));
    }),
  );
  return NextResponse.json({ keys: out, checkedAt: new Date().toISOString() });
});
