import { EngineBlockedError, assertRealAnswer, cleanCitationUrl, type EngineAnswer } from "./browser-session";
import { spendSerpApi } from "./serpapi-quota";
import { NoAiOverviewError } from "./google-aio";
import { ProviderAccountError, markdownToText, organicFrom, runDataForSeo, type DataForSeoOptions } from "./dataforseo";

/**
 * Official API access to the engines, using the user's own keys (Settings → API keys).
 *
 * API answers come from the same model families with live web search, but without the consumer
 * app's personalisation and system prompt, so runs are stored with capture_method = 'api' and can
 * be told apart from browser captures. Gemini's API has a free tier (Google AI Studio key) that
 * includes Google Search grounding, which also returns the real search queries the model issued.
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
 * Which paid route answers an engine, or null when none is saved. DataForSEO captures what the
 * consumer interface showed, so it is preferred for ChatGPT and Gemini over a model API. For the
 * Google engines SerpApi comes first: it reads the same Google page, and its free monthly searches
 * cost nothing, while every DataForSEO answer is charged to a prepaid balance that ChatGPT and
 * Gemini need (SerpApi already rations its searches by day). DataForSEO answers Google only when
 * no SerpApi key is saved. For Perplexity both routes are the Sonar API; the user's own Perplexity
 * key is used first (no provider fee), DataForSEO otherwise.
 */
export function apiRouteFor(engine: string, keys: ApiKeys): ApiRoute | null {
  const dfs = keys.dataforseo?.trim() || "";
  const own = (kind: "gemini" | "openai" | "perplexity" | "serpapi" | "apify") => {
    const key = keys[kind]?.trim() || "";
    return key ? ({ kind, key } as const) : null;
  };
  const provider = dfs ? ({ kind: "dataforseo", credential: dfs } as const) : null;
  if (engine === "chatgpt") return provider || own("openai");
  if (engine === "gemini") return provider || own("gemini");
  if (engine === "google_aio") return own("serpapi") || provider;
  // SerpApi before Apify: SerpApi's free plan covers a few hundred searches a month, while Apify
  // charges its free plan far more per AI Mode answer than its paid plans
  if (engine === "google_ai_mode") return own("serpapi") || provider || own("apify");
  if (engine === "perplexity") return own("perplexity") || provider;
  return null;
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
  return { dataforseo: "DataForSEO", gemini: "Gemini API", openai: "OpenAI API", perplexity: "Perplexity API", serpapi: "SerpApi", apify: "Apify" }[route.kind];
}

/**
 * True when the engine's paid route is asked from a chosen country (Settings → Search location).
 * Gemini's API has no location setting, so its answers cannot be placed in a market.
 */
export function apiRouteTargetsLocation(engine: string, keys: ApiKeys): boolean {
  const kind = apiRouteLocation(engine, keys);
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
export function apiRouteLocation(engine: string, keys: ApiKeys): "interface" | "model" | "unlocated" | null {
  const route = apiRouteFor(engine, keys);
  if (!route) return null;
  if (route.kind === "gemini") return "unlocated";
  if (route.kind === "openai" || route.kind === "perplexity" || engine === "perplexity") return "model";
  return "interface";
}

/** The API rejected the key or the account has no access; retrying cannot help. */
export class ApiKeyRejectedError extends Error {}

const GEMINI_MODEL = process.env.PRISMGEO_GEMINI_MODEL || "gemini-flash-latest";
const OPENAI_MODEL = process.env.PRISMGEO_OPENAI_MODEL || "gpt-5-mini";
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
    if (res.status === 429) throw new EngineBlockedError(`[${tag}] API rate limit or quota reached (429): ${detail}`);
    if (res.status === 401 || res.status === 403) throw new ApiKeyRejectedError(`[${tag}] API key rejected (${res.status}): ${detail}`);
    if (res.status === 402) throw new ApiKeyRejectedError(`[${tag}] The account has no credit left (402): ${detail}`);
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

async function serpApiOverview(query: string, keys: string, opts: DataForSeoOptions): Promise<Omit<EngineAnswer, "executionMs">> {
  // `keys` may hold several SerpApi keys; the quota picks the one with room today
  const key = await spendSerpApi(keys, 1, opts.serpApiPurpose);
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
  const key = await spendSerpApi(keys, 1, opts.serpApiPurpose);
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

export async function runApiEngine(engine: ApiEngine, query: string, keys: ApiKeys, providerOptions: DataForSeoOptions = {}): Promise<EngineAnswer> {
  const route = apiRouteFor(engine, keys);
  if (!route) throw new ApiKeyRejectedError(`No API key saved for ${engine}`);
  const start = Date.now();
  let result: Omit<EngineAnswer, "executionMs">;
  if (route.kind === "dataforseo") {
    try {
      result = await runDataForSeo(engine, query, route.credential, providerOptions);
    } catch (err) {
      // A refused login or an empty balance stops the engine like a rejected key does
      if (err instanceof ProviderAccountError) throw new ApiKeyRejectedError(err.message);
      throw err;
    }
  } else {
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
  }
  assertRealAnswer(result.responseText, `${engine}-${route.kind}`, query);
  const country = apiRouteTargetsLocation(engine, keys) ? countryCodeFor(providerOptions.location) : null;
  // Routes that take a place inside the country: Google through SerpApi or DataForSEO, and OpenAI
  const takesPlace = route.kind === "openai" || (engine.startsWith("google_") && (route.kind === "serpapi" || route.kind === "dataforseo"));
  const place = country && takesPlace && providerOptions.place ? providerOptions.place : undefined;
  return { ...result, ...(country ? { searchedFrom: country } : {}), ...(place ? { locationSignal: place } : {}), executionMs: Date.now() - start };
}
