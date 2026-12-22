import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import fs from "node:fs";
import path from "node:path";
import { getDbPath, ensurePrivateDir, PRIVATE_FILE_MODE } from "@prismgeo/db";
import { canonicalUrl } from "@prismgeo/core";
import { generateStealthProfile, STEALTH_INJECTION_SCRIPT, getChromiumExecutablePath } from "../stealth/fingerprint";
import { readProfile, isProfileConnected, activeAccount, profileDir, usableVisitorProfile, visitorProfileDir, withProfileLock, PROFILE_ARGS, type ProfileEngine } from "./profiles";
import { getProxyConfig } from "./proxy";

export interface ExtractedAnswer {
  text: string;
  links: Array<{ url: string; title: string }>;
}

/**
 * How a stored answer was obtained; persisted as prompt_runs.capture_method.
 * - browser / browser_signed_in: this machine's browser, logged out or with the user's session;
 * - api: a model API with web search (not the consumer app);
 * - provider: the consumer interface's answer, captured by a licensed data provider (DataForSEO);
 * - manual: a person asked the question in their own account and saved the answer with the
 *   PrismGEO capture extension.
 */
export type CaptureMethod = "browser" | "browser_signed_in" | "api" | "provider" | "manual";

export { getProxyConfig } from "./proxy";

/** Shape every engine (browser or API) returns to the orchestrator. */
export interface EngineAnswer {
  responseText: string;
  citations: Array<{ url: string; title: string; snippet?: string }>;
  subQueries: string[];
  executionMs: number;
  captureMethod: CaptureMethod;
  /** Country the question was asked from (lower-case ISO code), when known. */
  searchedFrom?: string;
  /** Place the search was asked as from (a uule location signal for Google), when set. */
  locationSignal?: string;
  /** The exact address searched, so the result can be checked again. */
  searchUrl?: string;
  /** Google's organic results on the same page (top 10), to compare with the pages the AI cites. */
  organic?: Array<{ position: number; url: string; title: string }>;
  /** Data provider that captured the answer (e.g. "dataforseo"), when one did. */
  provider?: string;
  /** What the provider charged for this answer, in USD. */
  costUsd?: number;
  /** The cost is an estimate (the route reports no price), used for the daily paid cap. */
  costEstimated?: boolean;
  /** Model the engine or provider reported, when known. */
  model?: string;
  /** Which Google AI answer filled the results page: an AI Overview, or an AI Mode reply Google showed in its place. */
  googleSurface?: "ai_overview" | "ai_mode";
}

/** The capture method a browser engine will use: its signed-in profile when one is saved. */
export const browserCaptureMethod = (engine: ProfileEngine): CaptureMethod => (isProfileConnected(engine) ? "browser_signed_in" : "browser");

/** Raised when the engine served a bot check, login wall or other block instead of an answer. */
export class EngineBlockedError extends Error {}

const BLOCK_SIGNALS = [
  "just a moment",
  "verify you are human",
  "unusual traffic",
  "unusual activity",
  "are you a robot",
  "captcha",
  "sign up and repeat your request",
];

/**
 * Runs `fn` in a browser page and always tears it down afterwards. When the user has signed in
 * to `profile` (see profiles.ts) the saved profile is reused headlessly; otherwise a fresh
 * anonymous stealth context is created on the shared browser (or a browser of its own).
 */
export async function withStealthPage<T>(
  tag: string,
  existingBrowser: Browser | undefined,
  fn: (page: Page) => Promise<T>,
  options: { profile?: ProfileEngine } = {}
): Promise<T> {
  // The account audits use: the first one with a verified session (none → a logged-out page)
  const account = options.profile ? activeAccount(options.profile) : null;
  const signedIn = options.profile && account ? readProfile(options.profile, account) : null;
  // Logged out: the visitor profile where a person completed a human check, so the check is kept
  const visitor = !signedIn && options.profile ? usableVisitorProfile(options.profile) : null;
  const marker = signedIn || visitor;
  const dir = marker && options.profile ? (signedIn ? profileDir(options.profile, account ?? undefined) : visitorProfileDir(options.profile)) : null;

  const run = async (): Promise<T> => {
    let context: BrowserContext | null = null;
    let browser: Browser | null = null;
    let ownBrowser = false;
    let page: Page | null = null;
    // Everything after a launch is inside the try, so a failed newContext never leaks a browser
    try {
      if (dir && marker) {
        // A persistent profile has its own browser process
        context = await chromium.launchPersistentContext(dir, {
          headless: true,
          executablePath: getChromiumExecutablePath(),
          args: PROFILE_ARGS,
          ignoreDefaultArgs: ["--enable-automation"],
          proxy: getProxyConfig(),
          userAgent: marker.userAgent.replace("HeadlessChrome", "Chrome") || undefined,
          viewport: { width: 1440, height: 900 },
          locale: "en-US",
        });
      } else {
        browser = existingBrowser || null;
        if (!browser) {
          browser = await chromium.launch({
            headless: true,
            executablePath: getChromiumExecutablePath(),
            proxy: getProxyConfig(),
            args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-blink-features=AutomationControlled", "--disable-infobars"],
          });
          ownBrowser = true;
        }
        const stealth = generateStealthProfile(browser.version());
        context = await browser.newContext({
          userAgent: stealth.userAgent,
          viewport: stealth.viewport,
          deviceScaleFactor: stealth.deviceScaleFactor,
          locale: stealth.locale,
          timezoneId: stealth.timezoneId,
        });
      }
      await context.addInitScript(STEALTH_INJECTION_SCRIPT);
      page = dir ? context.pages()[0] || (await context.newPage()) : await context.newPage();
      return await fn(page);
    } catch (err) {
      if (page) await saveFailureSnapshot(page, tag);
      throw err;
    } finally {
      await context?.close().catch((err) => console.warn(`[${tag}] Context close error:`, (err as Error).message));
      if (ownBrowser && browser) {
        await browser.close().catch((err) => console.warn(`[${tag}] Browser close error:`, (err as Error).message));
      }
    }
  };
  // A saved profile can be opened by one thing at a time (this audit, another brand's audit, a
  // sign-in or check window, a session check): wait for it rather than fail on Chromium's lock
  return dir ? withProfileLock(dir, run, { waitMs: PROFILE_WAIT_MS }) : run();
}

/** How long a crawl waits for a saved profile that another audit or an open window is using. */
const PROFILE_WAIT_MS = 3 * 60_000;

/**
 * Saves a screenshot and the HTML of a page whose crawl failed into `<data dir>/crawl-debug/`,
 * so blocks, layout changes and timeouts can be diagnosed after the batch.
 */
async function saveFailureSnapshot(page: Page, tag: string): Promise<void> {
  try {
    const dir = path.join(path.dirname(getDbPath()), "crawl-debug");
    ensurePrivateDir(dir);
    pruneSnapshots(dir);
    const base = path.join(dir, `${new Date().toISOString().replace(/[:.]/g, "-")}-${tag}`);
    await page.screenshot({ path: `${base}.png`, timeout: 5000 });
    fs.chmodSync(`${base}.png`, PRIVATE_FILE_MODE);
    fs.writeFileSync(`${base}.html`, await page.content(), { mode: PRIVATE_FILE_MODE });
  } catch {
    // Diagnostics are best-effort and must never mask the original failure
  }
}

/**
 * Keeps failure snapshots (png + html pairs) bounded: at most the newest MAX_SNAPSHOT_FILES, and
 * nothing older than MAX_SNAPSHOT_AGE_DAYS. Snapshots can show signed-in pages, so they should not linger.
 */
const MAX_SNAPSHOT_FILES = 300;
const MAX_SNAPSHOT_AGE_DAYS = 14;
export function pruneSnapshots(dir: string, now = Date.now()): void {
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".png") || f.endsWith(".html")).sort();
  const cutoff = now - MAX_SNAPSHOT_AGE_DAYS * 86_400_000;
  files.forEach((f, i) => {
    const file = path.join(dir, f);
    const tooMany = i < files.length - MAX_SNAPSHOT_FILES;
    if (tooMany || fs.statSync(file).mtimeMs < cutoff) fs.rmSync(file, { force: true });
  });
}

/**
 * Replies engines show instead of an answer. They are short (under REPLY_MAX_CHARS), so the
 * patterns are only applied to short texts: a real answer that happens to begin with "An error
 * occurred in many checkouts..." is never rejected.
 */
const REPLY_MAX_CHARS = 400;
/** Rate limits and abuse checks: the engine is refusing us, so these count as blocks. */
const THROTTLE_REPLIES = [
  /i'?m having a hard time fulfilling your request/i,
  /you'?ve (reached|hit) (your|the) (daily |usage |message |free[- ]plan |hourly )?limit/i,
  /unusual activity (has been )?detected/i,
  /(pro )?search limit reached/i,
  /too many requests/i,
  /\brate limit(ed)?\b/i,
];
/** Engine-side failures with no answer in them. */
const ERROR_REPLIES = [
  /^(hmm[.…]*\s*)?something (seems to have )?(went|gone) wrong/i,
  /^sorry,? something went wrong/i,
  /there was an error generating a response/i,
  /^network error/i,
  /^an error occurred\.?\s*(please|try|$)/i,
  /^error in (message|body) stream/i,
  /^(i'?m )?unable to (load|generate) (a )?(response|conversation)/i,
  // Gemini, seen live: "I encountered an error doing what you asked. Could you try again?"
  /^i (encountered|ran into|hit) an? (unexpected )?(error|issue|problem)( (doing|while|processing|trying|with your)\b|[.,!])/i,
  // Gemini, seen live on 12-08: "I seem to be encountering an error. Can I try something else for you?"
  /^i(?: seem to be|'m| am)? (?:encounter(?:ing)|running into|hitting) an? (?:unexpected )?(?:error|issue|problem)\b/i,
];

/**
 * Rejects text that is an engine's error or throttle message rather than an answer, so it is
 * recorded as a failure instead of being stored and scored as a real response.
 */
export function assertRealAnswer(text: string, tag: string, query: string): void {
  const t = (text || "").trim();
  const head = t.slice(0, 80).replace(/\s+/g, " ");
  if (t.length < REPLY_MAX_CHARS) {
    if (THROTTLE_REPLIES.some((r) => r.test(t))) {
      throw new EngineBlockedError(`[${tag}] Throttled reply instead of an answer ("${head.slice(0, 60)}")`);
    }
    if (ERROR_REPLIES.some((r) => r.test(t))) {
      throw new Error(`[${tag}] No extractable response for "${query}" (engine error: "${head.slice(0, 60)}")`);
    }
  }
  if (t.length < 50) {
    throw new Error(`[${tag}] No extractable response for "${query}"`);
  }
}

/** Text an answer element needs before the page counts as answered (block pages have no such element). */
const ANSWER_SHOWN_MIN_CHARS = 200;

/**
 * Throws EngineBlockedError when the visible page is a bot check or login wall. `answerSelector`
 * is the engine's answer element: when it is visible with real text, the block phrases are not
 * searched, since an answer about captchas or "unusual activity" is still an answer. The check's
 * own markup and the usage-limit dialog are still looked for.
 */
/**
 * The page's visible text. A page that redirects while loading (copilot.com, seen live 2026-11-01)
 * destroys the evaluation context mid-read: wait for the new page to load and read again.
 */
async function bodyText(page: Page): Promise<string> {
  for (let attempt = 0; ; attempt++) {
    try {
      return ((await page.evaluate(() => document.body?.innerText || "")) as string) || "";
    } catch (err) {
      if (attempt >= 2 || !/context was destroyed|navigat/i.test((err as Error).message)) throw err;
      await page.waitForLoadState("domcontentloaded", { timeout: 15000 }).catch(() => null);
    }
  }
}

export async function assertNotBlocked(page: Page, tag: string, answerSelector?: string): Promise<void> {
  const answered = answerSelector
    ? ((await page
        .evaluate(
          ({ answerSel, min }) => {
            const els = document.querySelectorAll(answerSel);
            const el = els[els.length - 1] as HTMLElement | undefined;
            if (!el) return false;
            const box = el.getBoundingClientRect();
            return box.width > 0 && box.height > 0 && (el.innerText || "").trim().length >= min;
          },
          { answerSel: answerSelector, min: ANSWER_SHOWN_MIN_CHARS }
        )
        .catch(() => false)) as boolean)
    : false;
  if (!answered) {
    const head = (await bodyText(page)).slice(0, 3000).toLowerCase();
    const hit = BLOCK_SIGNALS.find((s) => head.includes(s));
    if (hit) throw new EngineBlockedError(`[${tag}] Blocked by engine ("${hit}")`);
  }
  // A Cloudflare check draws "Verify you are human" inside its own frame, so the page text above
  // misses it; its markup still shows it. It is reported as a block, never answered.
  const challenge = (await page
    .evaluate((sel) => !!document.querySelector(sel) || /[?&]__cf_chl_/.test(location.href), CHALLENGE_SELECTOR)
    .catch(() => false)) as boolean;
  if (challenge) throw new EngineBlockedError(`[${tag}] Blocked by engine (a "verify you are human" check)`);
  // An account's usage limit is shown as a dialog after the page text, so the whole page is read
  const body = (await bodyText(page)).toLowerCase();
  const limit = USAGE_LIMIT_SIGNALS.find((s) => body.includes(s));
  if (limit) throw new EngineBlockedError(`[${tag}] The account's usage limit is reached ("${limit}"); it resets after a few hours`);
}

/** Markup of a Cloudflare human check (Turnstile widget or challenge page). */
export const CHALLENGE_SELECTOR = "iframe[src*='challenges.cloudflare.com'], .cf-turnstile, #challenge-form, input[name='cf-turnstile-response']";

/** Usage-limit dialogs of signed-in free accounts (seen live on Perplexity). Specific enough not to match an answer. */
const USAGE_LIMIT_SIGNALS = ["reached your free search limit", "you've reached our limit of messages", "you've hit the free plan limit"];

/** The answer was still streaming when the wait ran out; storing it would undercount late mentions. */
export class AnswerNotFinishedError extends Error {}

/**
 * The page looked normal but the engine did not take the question (nothing was sent). Seen live
 * 2026-11-01 on signed-in ChatGPT and on Copilot. Not a block and not something a person can clear.
 */
export class QuestionNotSentError extends Error {}

/**
 * Polls the last element matching `selector` until its text stops changing for `stableMs`
 * (i.e. the engine finished streaming). Returns false if nothing usable appeared in time, and
 * throws AnswerNotFinishedError (classified as no_answer, retried once) when text appeared but
 * was still changing or marked busy at the deadline: a truncated answer is never stored.
 */
export async function waitForStableAnswer(
  page: Page,
  selector: string,
  {
    timeoutMs = 90000,
    stableMs = 3000,
    minLength = 50,
    busyText,
    busySelector,
    busyGraceMs = 0,
  }: {
    timeoutMs?: number;
    stableMs?: number;
    minLength?: number;
    busyText?: RegExp;
    busySelector?: string;
    /** Extra time allowed past timeoutMs while the engine still shows it is working (stop button visible). */
    busyGraceMs?: number;
  } = {}
): Promise<boolean> {
  let deadline = Date.now() + timeoutMs;
  const hardDeadline = deadline + busyGraceMs;
  let last = "";
  let stableSince = 0;
  while (Date.now() < deadline) {
    const text = (await page
      .evaluate((sel) => {
        const els = document.querySelectorAll(sel);
        const el = els[els.length - 1] as HTMLElement | undefined;
        return el ? el.innerText : "";
      }, selector)
      .catch(() => "")) as string;
    // Engines pause mid-stream (e.g. while searching); a visible "stop" control means still generating
    const generating = busySelector ? await page.locator(busySelector).first().isVisible().catch(() => false) : false;
    const busy = generating || (busyText ? busyText.test(text.slice(0, 200)) : false);
    if (text.length >= minLength && !busy && text === last) {
      if (stableSince && Date.now() - stableSince >= stableMs) return true;
      if (!stableSince) stableSince = Date.now();
    } else {
      stableSince = 0;
    }
    last = text;
    // Still visibly working (e.g. a long "Thinking…" step): give it the grace period, never more
    if (generating && Date.now() >= deadline - 750 && deadline < hardDeadline) deadline = hardDeadline;
    await page.waitForTimeout(750);
  }
  if (last.length >= minLength) {
    throw new AnswerNotFinishedError(`No extractable response: answer did not finish streaming within ${Math.round(timeoutMs / 1000)} s`);
  }
  return false;
}

/**
 * Extracts the answer text and its outbound source links from the last element matching
 * `selector`. Line structure is preserved (one block per line) so downstream stance
 * classification can work per sentence / list item. Inline citation chips are recorded
 * as links and removed from the text so source labels are not mistaken for mentions.
 */
export async function extractAnswer(page: Page, selector: string, excludeHosts: string[]): Promise<ExtractedAnswer> {
  return (await page.evaluate(
    ({ sel, exclude }) => {
      var __name = (target: any) => target;
      const els = document.querySelectorAll(sel);
      const root = els[els.length - 1] as HTMLElement | undefined;
      if (!root) return { text: "", links: [] };

      const unwrap = (href: string): string => {
        try {
          const u = new URL(href, location.href);
          if (u.hostname.endsWith("google.com") && u.pathname === "/url") return u.searchParams.get("q") || u.searchParams.get("url") || "";
          return u.href;
        } catch {
          return "";
        }
      };

      const links: Array<{ url: string; title: string }> = [];
      const clone = root.cloneNode(true) as HTMLElement;
      // Perplexity source chips carry the cited URL as an attribute rather than an href
      clone.querySelectorAll("[data-pplx-citation-url]").forEach((chip) => {
        const url = unwrap(chip.getAttribute("data-pplx-citation-url") || "");
        if (url.startsWith("http") && !links.some((l) => l.url === url)) {
          links.push({ url, title: (chip.textContent || "").replace(/\+\s?\d+$/, "").trim() || url });
        }
      });
      clone.querySelectorAll("[data-pplx-citation]").forEach((n) => n.remove());
      clone
        .querySelectorAll("style, script, noscript, svg, button, img, [aria-hidden='true'], .sr-only, source-footnote, sources-carousel-inline, source-inline-chip")
        .forEach((n) => n.remove());
      clone.querySelectorAll("a[href]").forEach((a) => {
        const url = unwrap(a.getAttribute("href") || "");
        const label = (a.textContent || "").replace(/\s+/g, " ").trim();
        if (url.startsWith("http") && !exclude.some((h: string) => new URL(url).hostname.endsWith(h))) {
          if (!links.some((l) => l.url === url)) links.push({ url, title: label || url });
        }
        // Remove source chips only: a host-like label ("help.example.com"), a counted chip
        // ("Reddit +1"), or a lone one-word label that is part of its link's host ("examplehq" ->
        // examplehq.com). A linked product name ("<a>Vocora</a> - ...") is prose and stays in the
        // text: it is both a mention and a citation.
        let host = "";
        try {
          host = new URL(url).hostname.replace(/^www\./, "").toLowerCase();
        } catch {
          host = "";
        }
        const bare = label.toLowerCase().replace(/\s*\+\s?\d+$/, "").replace(/[\s.-]+/g, "");
        const blockText = (a.parentElement?.textContent || "").replace(/\s+/g, " ").trim();
        // Chips are lower-case hosts; a capitalised "Callexa.io" is a product name. A host written
        // inside a sentence ("the main site is example.ai.") is prose too: chips follow a sentence,
        // they never follow a word.
        const before = blockText.slice(0, Math.max(0, blockText.indexOf(label))).trimEnd();
        const inSentence = /[\p{L}\p{N},:(]$/u.test(before);
        const hostLike = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(label) && !inSentence;
        const counted = /\+\s?\d+$/.test(label);
        const loneHostLabel =
          blockText === label && bare.length > 0 && !/\s/.test(label) && label.length <= 25 && /^[a-z0-9-]+$/.test(label) && host.replace(/[.-]/g, "").includes(bare);
        if (label.length <= 40 && (hostLike || counted || loneHostLabel)) a.remove();
      });
      clone.querySelectorAll("td, th").forEach((n) => n.insertAdjacentText("afterend", " | "));
      clone.querySelectorAll("p, li, h1, h2, h3, h4, h5, h6, tr, br, div").forEach((n) => n.insertAdjacentText("afterend", "\n"));
      const text = (clone.textContent || "")
        .split("\n")
        .map((l) => l.replace(/\s+/g, " ").trim())
        // Drop UI chrome and non-link source pills ("+1", "help.subio.com") that render as text
        .filter((l) => l && !/^\+\s?\d+$/.test(l) && !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(l) && !/^ChatGPT said:?$/i.test(l))
        .join("\n");
      return { text, links };
    },
    { sel: selector, exclude: excludeHosts }
  )) as ExtractedAnswer;
}

/** Canonical form of a cited URL (tracking parameters, fragment and trailing slash removed); see canonicalUrl. */
export function cleanCitationUrl(url: string): string {
  return canonicalUrl(url) ?? url;
}
