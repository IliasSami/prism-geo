import { EngineBlockedError, assertRealAnswer, cleanCitationUrl, type EngineAnswer } from "./browser-session";
import { ApiBudgetError, noteSerpApiAccountError, serpApiKeys, spendSerpApi } from "./serpapi-quota";
import { ESTIMATED_COST_USD, FreeRouteEmptyError, PaidBudgetError, ROUTE_TIER, admitPaidCall, clearPaidRouteEmpty, markPaidRouteEmpty, refusedLastTime, type RouteKind } from "./cost-ladder";
import { NoAiOverviewError } from "./google-aio";
import { ProviderAccountError, markdownToText, organicFrom, runDataForSeo, type DataForSeoOptions } from "./dataforseo";

/**
 * Official API access to the engines, using the user's own keys (Settings → API keys).
 *
 * API answers come from the same model families with live web search, but without the consumer
 * app's personalisation and system prompt, so runs are stored with capture_method = 'api' and can
 * be told apart from browser captures. Gemini's API answers with Google Search grounding, which also
 * returns the real search queries the model issued; free keys have no quota for it on current models
 * (checked 2026-12-27), so the key needs billing.
 * Google AI Overviews has no official API; SerpApi (free monthly tier) returns the Overview from
 * its own infrastructure, which avoids the "unusual traffic" blocks a single IP gets.
 */
export type ApiEngine = "gemini" | "chatgpt" | "perplexity" | "google_aio" | "google_ai_mode";

export interface ApiKeys {
  gemini?: string;
  openai?: string;
  perplexity?: string;
  serpapi?: string;
  /** DataForSEO "login:password": one credential for ChatGPT, Gemini, Google AI Overviews and Perplexity. */
  dataforseo?: string;
  /** Apify API token, for Google AI Mode through Apify's own AI Mode actor. */
  apify?: string;
}

export type ApiRoute =
  | { kind: "dataforseo"; credential: string }
  | { kind: "gemini" | "openai" | "perplexity" | "serpapi" | "apify"; key: string };

/**
 * The key routes that can answer an engine, cheapest first (see cost-ladder.ts): free allowances
 * (SerpApi's free plan, a Gemini key's own quota) before pay-as-you-go routes, and among
 * paid routes the one with the lowest price per answer first. DataForSEO captures what the consumer
 * interface showed, so it is also the most faithful paid route for ChatGPT, Gemini and Google. For
 * Perplexity both routes are the Sonar API; the user's own key has no provider fee, so it goes first.
 * The browser on this computer (free) is tried before any of these by the orchestrator in hybrid mode.
 */
export function apiRoutesFor(engine: string, keys: ApiKeys): ApiRoute[] {
  // Several keys may be saved per service (Settings → Keys): each becomes a route of its own, tried in
  // the saved order, so a refused, rate-limited or empty one hands over to the next. SerpApi's keys
  // stay one route, since its quota picks the key with room today (serpapi-quota.ts).
  const own = (kind: "gemini" | "openai" | "perplexity" | "serpapi" | "apify"): ApiRoute[] => {
    if (kind === "serpapi") return keys.serpapi?.trim() ? [{ kind, key: keys.serpapi.trim() }] : [];
    return serpApiKeys(keys[kind]).map((key) => ({ kind, key }));
  };
  const provider: ApiRoute[] = serpApiKeys(keys.dataforseo).map((credential) => ({ kind: "dataforseo", credential }));
  const chain: ApiRoute[] =
    engine === "chatgpt"
      ? [...provider, ...own("openai")]
      : engine === "gemini"
        ? [...own("gemini"), ...provider]
        : engine === "google_aio"
          ? [...own("serpapi"), ...provider]
          : // SerpApi's free plan, then DataForSEO; Apify last, as its free plan charges far more per AI Mode answer
            engine === "google_ai_mode"
            ? [...own("serpapi"), ...provider, ...own("apify")]
            : engine === "perplexity"
              ? [...own("perplexity"), ...provider]
              : [];
  return chain;
}

/** The first (cheapest) key route for an engine, or null when none is saved. */
export function apiRouteFor(engine: string, keys: ApiKeys): ApiRoute | null {
  return apiRoutesFor(engine, keys)[0] ?? null;
}

/** True when an engine's key routes include one that costs money per answer. */
export function hasPaidRoute(engine: string, keys: ApiKeys): boolean {
  return apiRoutesFor(engine, keys).some((r) => ROUTE_TIER[r.kind] === "paid");
}

/** The credential that unlocks a paid route for an engine, or "" when none is saved. */
export function apiKeyFor(engine: string, keys: ApiKeys): string {
  const route = apiRouteFor(engine, keys);
  return route ? (route.kind === "dataforseo" ? route.credential : route.key) : "";
}

/** Human-readable name of the route, for the dashboard ("DataForSEO", "OpenAI API", ...). */
export function apiRouteLabel(engine: string, keys: ApiKeys): string | null {
  const route = apiRouteFor(engine, keys);
  if (!route) return null;
  return ROUTE_NAME[route.kind];
}

const ROUTE_NAME: Record<RouteKind, string> = { dataforseo: "DataForSEO", gemini: "Gemini API", openai: "OpenAI API", perplexity: "Perplexity API", serpapi: "SerpApi", apify: "Apify" };

/** Every key route an engine really has, in the order they are asked ("SerpApi, then DataForSEO"); refused keys are left out. */
export function apiRouteOrder(engine: string, keys: ApiKeys): string | null {
  const kinds = [...new Set(apiRoutesFor(engine, keys).map((r) => r.kind))];
  const usable = kinds.filter((k) => !refusedLastTime(k));
  return (usable.length ? usable : kinds).map((k) => ROUTE_NAME[k]).join(", then ") || null;
}

/**
 * True when the engine's paid route is asked from a chosen country (Settings → Search location).
 * Gemini's API has no location setting, so its answers cannot be placed in a market.
 */
export function apiRouteTargetsLocation(engine: string, keys: ApiKeys, locatedOnly = false): boolean {
  const kind = apiRouteLocation(engine, keys, locatedOnly);
  return kind === "interface" || kind === "model";
}

/**
 * How the engine's paid route relates to the search location:
 * - "interface": captures the engine's own consumer page, asked from the location (DataForSEO,
 *   SerpApi, Apify for ChatGPT, Gemini and Google). The same answer a browser there would get.
 * - "model": a model API with web search, given the location (OpenAI, Perplexity Sonar, also
 *   when DataForSEO relays Sonar). Located, but a different product from the app buyers use.
 * - "unlocated": Gemini's API, which cannot choose a country.
 */
export function apiRouteLocation(engine: string, keys: ApiKeys, locatedOnly = false): "interface" | "model" | "unlocated" | null {
  const routes = apiRoutesFor(engine, keys);
  // With "Only search from the search location", routes that cannot choose a country are skipped
  const route = locatedOnly ? (routes.find((r) => routeLocation(engine, r) !== "unlocated") ?? routes[0]) : routes[0];
  return route ? routeLocation(engine, route) : null;
}

/** How one route relates to the search location (see apiRouteLocation). */
function routeLocation(engine: string, route: ApiRoute): "interface" | "model" | "unlocated" {
  if (route.kind === "gemini") return "unlocated";
  if (route.kind === "openai" || route.kind === "perplexity" || engine === "perplexity") return "model";
  return "interface";
}

/** Names one saved credential in records (its last 8 characters; never the whole credential). */
export const credentialId = (credential: string) => credential.slice(-8);

/** The API rejected the key or the account has no access; retrying cannot help. */
export class ApiKeyRejectedError extends Error {}

/** The account behind a key has no credit left (402, or OpenAI's 429 "insufficient_quota"): a spent paid allowance. */
export class ApiCreditError extends Error {}

/** The setting that names each API's model, for the message when a provider retires one. */
const MODEL_SETTING: Record<string, string> = { OpenAiApi: "PRISMGEO_OPENAI_MODEL", GeminiApi: "PRISMGEO_GEMINI_MODEL", PerplexityApi: "PRISMGEO_PERPLEXITY_MODEL" };

const ROUTE_LABEL: Record<ApiRoute["kind"], string> = { dataforseo: "DataForSEO", openai: "The OpenAI", perplexity: "The Perplexity", gemini: "The Gemini", serpapi: "The SerpApi", apify: "The Apify" };

const GEMINI_MODEL = process.env.PRISMGEO_GEMINI_MODEL || "gemini-flash-latest";
const OPENAI_MODEL = process.env.PRISMGEO_OPENAI_MODEL || "gpt-5.4-mini";
const PERPLEXITY_MODEL = process.env.PRISMGEO_PERPLEXITY_MODEL || "sonar";

async function postJson(tag: string, url: string, headers: Record<string, string>, body: unknown, timeoutMs = 120000, fetchImpl: typeof fetch = fetch): Promise<any> {
  const res = await fetchImpl(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  if (!res.ok) {
    const detail = text.slice(0, 300).replace(/\s+/g, " ");
    // Google words its per-minute limit like a used-up quota: only the limit's name tells them apart
    if (res.status === 429 && /PerMinute/i.test(text)) throw new EngineBlockedError(`[${tag}] API rate limit reached (429): ${detail}`);
    // No credit is not a rate limit: waiting a minute cannot help, a top-up can
    if (res.status === 402 || (res.status === 429 && /insufficient_quota|credit_balance_exhausted|no credits remaining|exceeded your current quota/i.test(text))) {
      throw new ApiCreditError(`[${tag}] The account has no credit left (${res.status}): ${detail}`);
    }
    if (res.status === 429) throw new EngineBlockedError(`[${tag}] API rate limit or quota reached (429): ${detail}`);
    if (res.status === 401 || res.status === 403) throw new ApiKeyRejectedError(`[${tag}] API key rejected (${res.status}): ${detail}`);
    // A retired or unknown model fails every question the same way: stop the route and name the setting
    if ((res.status === 404 || res.status === 400) && /model_not_found|has been deprecated|model .* does not exist|is not found for API version|invalid model/i.test(text)) {
      const setting = MODEL_SETTING[tag];
      throw new ApiKeyRejectedError(`[${tag}] The model this route asks for is no longer offered (${res.status})${setting ? `: set a current one with ${setting} in .env and restart` : ""}. ${detail}`);
    }
    throw new Error(`[${tag}] API error ${res.status}: ${detail}`);
  }
  return JSON.parse(text);
}

/** Gemini grounding links are vertexaisearch redirect URLs; resolve them to the real page. */
async function resolveRedirect(url: string): Promise<string> {
  if (!/vertexaisearch\.cloud\.google\.com\/grounding-api-redirect/.test(url)) return url;
  try {
    const res = await fetch(url, { method: "GET", redirect: "manual", signal: AbortSignal.timeout(8000) });
    return res.headers.get("location") || url;
  } catch {
    return url;
  }
}

async function geminiApi(query: string, key: string): Promise<Omit<EngineAnswer, "executionMs">> {
  const data = await postJson(
    "GeminiApi",
    `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`,
    { "x-goog-api-key": key },
    { contents: [{ role: "user", parts: [{ text: query }] }], tools: [{ google_search: {} }] }
  );
  const candidate = data.candidates?.[0];
  const text = (candidate?.content?.parts || []).map((p: any) => p.text || "").join("").trim();
  const meta = candidate?.groundingMetadata || {};
  const chunks: Array<{ uri: string; title: string }> = (meta.groundingChunks || []).map((c: any) => c.web).filter((w: any) => w?.uri);
  const citations = await Promise.all(
    chunks.map(async (c) => ({ url: cleanCitationUrl(await resolveRedirect(c.uri)), title: c.title || "" }))
  );
  return { responseText: text, citations, subQueries: meta.webSearchQueries || [], captureMethod: "api" };
}

/**
 * City and region of a Google canonical place: "Chicago,Illinois,United States" → Chicago, Illinois;
 * "60601,Illinois,United States" (a postal code) → Illinois; "Texas,United States" → Texas.
 */
export function placeParts(place: string | undefined): { city?: string; region?: string } {
  const parts = (place || "").split(",").map((p) => p.trim()).filter(Boolean);
  if (parts.length < 2) return {};
  const region = parts.length >= 3 ? parts[parts.length - 2] : parts[0];
  const city = parts.length >= 3 && !/^[\d\s-]+$/.test(parts[0]) ? parts[0] : undefined;
  return city ? { city, region } : { region };
}

async function openAiApi(query: string, key: string, opts: DataForSeoOptions): Promise<Omit<EngineAnswer, "executionMs">> {
  const country = countryCodeFor(opts.location);
  // Web search answers as for a user in the search location; a place adds its city and region
  const userLocation: Record<string, string> = { type: "approximate", ...placeParts(opts.place) };
  if (country) userLocation.country = country.toUpperCase();
  const tool = country ? { type: "web_search", user_location: userLocation } : { type: "web_search" };
  const data = await postJson("OpenAiApi", "https://api.openai.com/v1/responses", { authorization: `Bearer ${key}` }, { model: OPENAI_MODEL, input: query, tools: [tool] });
  const output: any[] = data.output || [];
  const parts = output.filter((o) => o.type === "message").flatMap((o) => o.content || []).filter((c: any) => c.type === "output_text");
  const text = parts.map((p: any) => p.text).join("\n").trim();
  const citations: Array<{ url: string; title: string }> = [];
  for (const a of parts.flatMap((p: any) => p.annotations || [])) {
    if (a.type !== "url_citation" || !a.url) continue;
    const url = cleanCitationUrl(a.url);
    if (!citations.some((c) => c.url === url)) citations.push({ url, title: a.title || url });
  }
  const subQueries = output
    .filter((o) => o.type === "web_search_call")
    .flatMap((o) => [o.action?.query, ...(o.action?.queries || [])])
    .filter((q): q is string => typeof q === "string" && q.length > 0);
  return { responseText: text, citations, subQueries: [...new Set(subQueries)], captureMethod: "api" };
}

async function perplexityApi(query: string, key: string, opts: DataForSeoOptions): Promise<Omit<EngineAnswer, "executionMs">> {
  const country = countryCodeFor(opts.location);
  const body: Record<string, unknown> = { model: PERPLEXITY_MODEL, messages: [{ role: "user", content: query }] };
  // Search results as for a user in the search location
  if (country) body.web_search_options = { user_location: { country: country.toUpperCase() } };
  const data = await postJson("PerplexityApi", "https://api.perplexity.ai/chat/completions", { authorization: `Bearer ${key}` }, body);
  // Inline markers like [1] point into the citations list; they carry no text of their own
  const text = String(data.choices?.[0]?.message?.content || "").replace(/\[\d+\]/g, "").trim();
  const results: Array<{ url: string; title?: string }> = data.search_results || (data.citations || []).map((url: string) => ({ url }));
  const citations = results.filter((r) => r?.url).map((r) => ({ url: cleanCitationUrl(r.url), title: r.title || r.url }));
  return { responseText: text, citations, subQueries: [], captureMethod: "api" };
}

async function getJson(tag: string, url: string): Promise<any> {
  const res = await fetch(url, { signal: AbortSignal.timeout(90000) });
  const text = await res.text();
  if (!res.ok) {
    const detail = text.slice(0, 300).replace(/\s+/g, " ");
    if (res.status === 429) throw new EngineBlockedError(`[${tag}] API rate limit or quota reached (429): ${detail}`);
    if (res.status === 401 || res.status === 403) throw new ApiKeyRejectedError(`[${tag}] API key rejected (${res.status}): ${detail}`);
    throw new Error(`[${tag}] API error ${res.status}: ${detail}`);
  }
  return JSON.parse(text);
}

/** Flattens SerpApi's ai_overview text blocks (paragraphs, headings, nested lists) into lines. */
function overviewText(blocks: any[]): string {
  const lines: string[] = [];
  const walk = (items: any[]) => {
    for (const b of items || []) {
      if (b.snippet) lines.push(b.title ? `${b.title}: ${b.snippet}` : b.snippet);
      else if (b.title) lines.push(b.title);
      if (Array.isArray(b.list)) walk(b.list);
      if (Array.isArray(b.text_blocks)) walk(b.text_blocks);
    }
  };
  walk(blocks);
  return lines.join("\n").trim();
}

/**
 * Runs one SerpApi search with a key from the pool (`keys` may hold several; the quota picks the one
 * with room today). A key SerpApi refuses, or that has run out of searches or hit its hourly limit,
 * is noted and the search goes to the next key; other errors are the question's real outcome.
 */
async function withSerpApiKey<T>(keys: string, purpose: DataForSeoOptions["serpApiPurpose"], run: (key: string) => Promise<T>): Promise<T> {
  let last: unknown = null;
  for (let i = 0; i < Math.max(1, serpApiKeys(keys).length); i++) {
    const key = await spendSerpApi(keys, 1, purpose);
    try {
      return await run(key);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const noted = noteSerpApiAccountError(key, msg);
      if (!noted && !(err instanceof EngineBlockedError) && !(err instanceof ApiKeyRejectedError)) throw err;
      last = err;
    }
  }
  throw last;
}

async function serpApiOverview(query: string, keys: string, opts: DataForSeoOptions): Promise<Omit<EngineAnswer, "executionMs">> {
  return withSerpApiKey(keys, opts.serpApiPurpose, (key) => serpApiOverviewWith(query, key, opts));
}

async function serpApiOverviewWith(query: string, key: string, opts: DataForSeoOptions): Promise<Omit<EngineAnswer, "executionMs">> {
  const params = new URLSearchParams({ engine: "google", q: query, hl: (opts.language || "en").slice(0, 2), gl: countryCodeFor(opts.location) || "us", api_key: key });
  if (opts.place || opts.location) params.set("location", (opts.place || opts.location)!);
  if (opts.noCache) params.set("no_cache", "true");
  const data = await getJson("SerpApiAio", `https://serpapi.com/search.json?${params}`);
  if (data.error) throw new Error(`[SerpApiAio] ${data.error}`);
  let overview = data.ai_overview;
  // Overviews that load lazily come back as a token for a second request
  if (overview?.page_token && !overview.text_blocks) {
    const more = new URLSearchParams({ engine: "google_ai_overview", page_token: overview.page_token, api_key: key });
    // The follow-up request is charged to the same key's plan
    await spendSerpApi(key, 1, opts.serpApiPurpose);
    overview = (await getJson("SerpApiAio", `https://serpapi.com/search.json?${more}`)).ai_overview;
  }
  if (!overview?.text_blocks?.length) throw new NoAiOverviewError(`[SerpApiAio] No AI Overview shown for "${query}"`);
  const citations = (overview.references || [])
    .filter((r: any) => r?.link)
    .map((r: any) => ({ url: cleanCitationUrl(r.link), title: r.title || r.source || r.link }));
  // The organic results of the same search come in the same response, at no extra cost
  return { responseText: overviewText(overview.text_blocks), citations, subQueries: [], captureMethod: "provider", provider: "serpapi", organic: organicFrom(data.organic_results) };
}

/**
 * Google AI Mode through SerpApi (engine=google_ai_mode). The answer is reconstructed_markdown
 * when present, otherwise the typed text_blocks; references are the cited pages.
 */
interface SerpBlock {
  type?: string;
  snippet?: string;
  title?: string;
  list?: SerpBlock[];
  text_blocks?: SerpBlock[];
  rows?: string[][];
}
async function serpApiAiMode(query: string, keys: string, opts: DataForSeoOptions): Promise<Omit<EngineAnswer, "executionMs">> {
  return withSerpApiKey(keys, opts.serpApiPurpose, (key) => serpApiAiModeWith(query, key, opts));
}

async function serpApiAiModeWith(query: string, key: string, opts: DataForSeoOptions): Promise<Omit<EngineAnswer, "executionMs">> {
  const params = new URLSearchParams({ engine: "google_ai_mode", q: query, api_key: key, hl: (opts.language || "en").slice(0, 2) });
  if (opts.place || opts.location) params.set("location", (opts.place || opts.location)!);
  const country = countryCodeFor(opts.location);
  if (country) params.set("gl", country);
  if (opts.noCache) params.set("no_cache", "true");
  const data = await getJson("SerpApiAiMode", `https://serpapi.com/search.json?${params}`);
  if (data.error) throw new Error(`[SerpApiAiMode] ${data.error}`);
  const lines: string[] = [];
  const walk = (blocks: SerpBlock[] | undefined) => {
    for (const b of blocks || []) {
      if (b.snippet) lines.push(b.title ? `${b.title}: ${b.snippet}` : b.snippet);
      else if (b.title) lines.push(b.title);
      for (const row of b.rows || []) lines.push(row.join(" | "));
      walk(b.list);
      walk(b.text_blocks);
    }
  };
  walk(data.text_blocks);
  const text = (typeof data.reconstructed_markdown === "string" && data.reconstructed_markdown.trim() ? markdownToText(data.reconstructed_markdown) : lines.join("\n")).trim();
  if (!text) throw new Error(`[SerpApiAiMode] AI Mode returned no answer for "${query}"`);
  const citations = (Array.isArray(data.references) ? data.references : [])
    .filter((r: { link?: string }) => typeof r?.link === "string")
    .map((r: { link: string; title?: string; source?: string }) => ({ url: cleanCitationUrl(r.link), title: r.title || r.source || r.link }));
  return { responseText: text, citations, subQueries: [], captureMethod: "provider", provider: "serpapi" };
}

/**
 * ISO country code (lower case) for a market name such as "United States" or
 * "London,England,United Kingdom" (the country is the last part), or null when it is not a country.
 */
export function countryCodeFor(location: string | undefined): string | null {
  const name = (location || "").split(",").pop()?.trim().toLowerCase();
  if (!name) return null;
  if (/^[a-z]{2}$/.test(name)) return name === "uk" ? "gb" : name;
  const names = new Intl.DisplayNames(["en"], { type: "region" });
  for (let a = 65; a <= 90; a++) {
    for (let b = 65; b <= 90; b++) {
      const code = String.fromCharCode(a, b);
      let label: string | undefined;
      try {
        label = names.of(code);
      } catch {
        continue;
      }
      if (label && label !== code && label.toLowerCase() === name) return code.toLowerCase();
    }
  }
  return null;
}

interface ApifyAiModeItem {
  query?: string;
  text?: string;
  sources?: Array<{ url?: string; title?: string; section?: string }>;
}

/**
 * One item of Apify's Google AI Mode actor (apify/google-ai-mode-scraper) as a PrismGEO answer.
 * Sources marked "citations" or "attached" are the pages the answer cites; "more" are further
 * reading Google lists below it, which are not counted as citations.
 */
export function parseApifyAiMode(items: unknown, query: string): Omit<EngineAnswer, "executionMs"> {
  const list: ApifyAiModeItem[] = Array.isArray(items) ? items : [];
  const item = list.find((i) => typeof i?.text === "string" && i.text.trim());
  // The actor writes queries without an AI Mode answer to its separate errors dataset
  if (!item?.text) throw new Error(`[ApifyAiMode] AI Mode returned no answer for "${query}" (Apify lists the reason under the run's failed queries)`);
  const citations: Array<{ url: string; title: string }> = [];
  for (const s of item.sources || []) {
    if (typeof s?.url !== "string" || !/^https?:\/\//i.test(s.url) || s.section === "more") continue;
    const url = cleanCitationUrl(s.url);
    if (!citations.some((c) => c.url === url)) citations.push({ url, title: s.title || url });
  }
  return { responseText: markdownToText(item.text).trim(), citations, subQueries: [], captureMethod: "provider", provider: "apify" };
}

const APIFY_AI_MODE_ACTOR = "apify~google-ai-mode-scraper";

/** Google AI Mode through Apify: one synchronous actor run per question. */
export async function apifyAiMode(query: string, token: string, opts: DataForSeoOptions, fetchImpl: typeof fetch = fetch): Promise<Omit<EngineAnswer, "executionMs">> {
  const country = countryCodeFor(opts.location);
  const input: Record<string, string> = { queries: query };
  if (country) input.countryCode = country;
  const items = await postJson(
    "ApifyAiMode",
    `https://api.apify.com/v2/acts/${APIFY_AI_MODE_ACTOR}/run-sync-get-dataset-items?timeout=240`,
    { authorization: `Bearer ${token}` },
    input,
    270000,
    fetchImpl
  );
  return parseApifyAiMode(items, query);
}

/** One answer through one key route. Paid routes are admitted against today's cap first. */
async function runRoute(engine: ApiEngine, route: ApiRoute, query: string, providerOptions: DataForSeoOptions): Promise<Omit<EngineAnswer, "executionMs">> {
  const loginId = credentialId(route.kind === "dataforseo" ? route.credential : route.key);
  const release = admitPaidCall(route.kind, new Date(), loginId);
  try {
    if (route.kind === "dataforseo") {
      try {
        const answer = await runDataForSeo(engine, query, route.credential, providerOptions);
        clearPaidRouteEmpty("dataforseo", loginId);
        return answer;
      } catch (err) {
        // An empty balance or a reached cost limit is a spent allowance (top up, or the next route /
        // the browser answers); a refused login stops this route like a rejected key does
        if (err instanceof ProviderAccountError) {
          if (/top up|balance|payment required|cost limit/i.test(err.message)) {
            const reason = "DataForSEO balance is empty or its cost limit is reached: top it up at app.dataforseo.com";
            markPaidRouteEmpty("dataforseo", reason, new Date(), loginId);
            throw new PaidBudgetError(`${reason} (${err.message})`);
          }
          throw new ApiKeyRejectedError(err.message);
        }
        throw err;
      }
    }
    let result: Omit<EngineAnswer, "executionMs">;
    try {
      result =
      route.kind === "gemini"
        ? await geminiApi(query, route.key)
        : route.kind === "openai"
          ? await openAiApi(query, route.key, providerOptions)
          : route.kind === "apify"
            ? await apifyAiMode(query, route.key, providerOptions)
            : route.kind === "serpapi"
              ? engine === "google_ai_mode"
                ? await serpApiAiMode(query, route.key, providerOptions)
                : await serpApiOverview(query, route.key, providerOptions)
              : await perplexityApi(query, route.key, providerOptions);
    } catch (err) {
      // Like an empty DataForSEO balance: remembered for a few hours so the next questions are not
      // sent one by one into the same refusal; the next key, route or the browser answers meanwhile
      if (err instanceof ApiCreditError && ROUTE_TIER[route.kind] === "paid") {
        const reason = `${ROUTE_LABEL[route.kind]} account has no credit left: top it up (or remove its key to stop trying it)`;
        markPaidRouteEmpty(route.kind, reason, new Date(), loginId);
        throw new PaidBudgetError(`${reason} (${err.message})`);
      }
      if (err instanceof ApiCreditError) {
        // Free Gemini keys have no web search on current models (checked 2026-12-27), so every question
        // is refused. Remembered too: the planner must not count on a route that never answers
        const reason = `${ROUTE_LABEL[route.kind]} key has no quota for answers with web search (free keys have none; it needs billing at aistudio.google.com)`;
        markPaidRouteEmpty(route.kind, reason, new Date(), loginId);
        throw new ApiKeyRejectedError(`${reason} (${err.message})`);
      }
      throw err;
    }
    if (ROUTE_TIER[route.kind] === "paid" || route.kind === "gemini") clearPaidRouteEmpty(route.kind, loginId);
    // Paid routes that report no price are charged at a deliberately high estimate (cost-ladder.ts)
    return ROUTE_TIER[route.kind] === "paid" && !(Number(result.costUsd) > 0) ? { ...result, costUsd: ESTIMATED_COST_USD[route.kind], costEstimated: true } : result;
  } finally {
    release();
  }
}

/**
 * Answers a question through the engine's key routes, cheapest first. A route whose allowance is
 * spent (SerpApi's daily share, today's paid cap) or whose key is refused is skipped for the next;
 * any other failure (no AI Overview, network, a non-answer) is the question's real outcome and is
 * not retried on a dearer route. When every route is spent the budget error wins, so the engine
 * waits for tomorrow (or the browser) instead of being reported as having a broken key.
 */
export async function runApiEngine(engine: ApiEngine, query: string, keys: ApiKeys, providerOptions: DataForSeoOptions = {}): Promise<EngineAnswer> {
  const all = apiRoutesFor(engine, keys);
  const routes = providerOptions.locatedOnly ? all.filter((r) => routeLocation(engine, r) !== "unlocated") : all;
  if (!routes.length) throw new ApiKeyRejectedError(all.length ? `No saved route for ${engine} can ask from the search location` : `No API key saved for ${engine}`);
  const start = Date.now();
  let result: Omit<EngineAnswer, "executionMs"> | null = null;
  let route: ApiRoute = routes[0];
  /** Every spent route's reason, in the order tried: the first is usually the one to act on. */
  const budgetErrs: Error[] = [];
  let keyErr: Error | null = null;
  let limitErr: Error | null = null;
  for (const [i, r] of routes.entries()) {
    try {
      result = await runRoute(engine, r, query, providerOptions);
      route = r;
      break;
    } catch (err) {
      if (err instanceof ApiBudgetError) budgetErrs.push(err);
      else if (err instanceof FreeRouteEmptyError) keyErr = new ApiKeyRejectedError(err.message);
      else if (err instanceof ApiKeyRejectedError) keyErr = err;
      // A key's rate limit or quota (429) is that key's allowance, not the question's outcome: the
      // next saved key (or the next route) answers; with none left the engine is reported as limited
      else if (err instanceof EngineBlockedError && i < routes.length - 1 && /\(429\)/.test(err.message)) limitErr = err;
      else throw err;
    }
  }
  if (!result) {
    // All routes spent: name each one's reason, not only the last (an empty DataForSEO balance
    // must not hide that SerpApi's share for today is used too). The last error keeps its type, so
    // callers still see a spent paid route as one.
    const last = budgetErrs.at(-1);
    if (last) {
      const earlier = [...new Set([...budgetErrs.slice(0, -1), ...(keyErr ? [keyErr] : [])].map((e) => e.message))].filter((m) => m !== last.message);
      if (earlier.length) last.message = [...earlier, last.message].join(" · ");
      throw last;
    }
    throw limitErr ?? keyErr ?? new ApiKeyRejectedError(`No usable API route for ${engine}`);
  }
  assertRealAnswer(result.responseText, `${engine}-${route.kind}`, query);
  // The country label follows the route that actually answered
  const country = routeLocation(engine, route) !== "unlocated" ? countryCodeFor(providerOptions.location) : null;
  // Routes that take a place inside the country: Google through SerpApi or DataForSEO, and OpenAI
  const takesPlace = route.kind === "openai" || (engine.startsWith("google_") && (route.kind === "serpapi" || route.kind === "dataforseo"));
  const place = country && takesPlace && providerOptions.place ? providerOptions.place : undefined;
  return { ...result, ...(country ? { searchedFrom: country } : {}), ...(place ? { locationSignal: place } : {}), executionMs: Date.now() - start };
}
