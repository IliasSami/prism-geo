import { chromium, type BrowserContext } from "playwright";
import fs from "node:fs";
import path from "node:path";
import { getDbPath, ensurePrivateDir, PRIVATE_FILE_MODE } from "@prismgeo/db";
import { getChromiumExecutablePath } from "../stealth/fingerprint";
import { getProxyConfig } from "./proxy";

/**
 * Persistent, user-signed-in browser profiles, one per engine.
 *
 * The user signs in themselves in a visible browser window (free accounts are enough); the
 * crawler then reuses that profile headlessly. Signed-in sessions get far higher quotas than
 * anonymous visitors (Perplexity), unlock engines that require an account (Copilot) and carry
 * long-lived cookies that trigger fewer bot checks. PrismGEO never sees or stores the password.
 *
 * A profile only counts as connected when it holds the service's own session cookie (checked
 * while the window is open, again when it closes, and before each audit). Closing the window
 * without signing in, or a session that has expired, is reported as such, never as "connected".
 */
export type ProfileEngine = "chatgpt" | "perplexity" | "gemini" | "google_aio" | "copilot";

export const PROFILE_ENGINES: ProfileEngine[] = ["chatgpt", "perplexity", "gemini", "google_aio", "copilot"];

const SIGN_IN_URLS: Record<ProfileEngine, string> = {
  chatgpt: "https://chatgpt.com/auth/login",
  perplexity: "https://www.perplexity.ai/",
  gemini: "https://gemini.google.com/app?hl=en",
  google_aio: "https://accounts.google.com/ServiceLogin?continue=https://www.google.com/",
  copilot: "https://copilot.microsoft.com/",
};

/**
 * The cookie each service sets only for a signed-in account. ChatGPT and Perplexity use
 * NextAuth (the session token may be split into .0/.1 chunks); Google sets SID / __Secure-1PSID
 * for a signed-in Google account; Microsoft accounts set MSA auth cookies on login.live.com.
 * Visitor, consent, Cloudflare and sign-in-flow cookies (next-auth.state, pkce) do not count.
 */
const SESSION_RULES: Record<ProfileEngine, { domain: RegExp; name: RegExp; account: string }> = {
  // NextAuth (v4) and Auth.js (v5) name the session cookie differently
  chatgpt: { domain: /(^|\.)(chatgpt\.com|openai\.com)$/, name: /^(__Secure-)?(next-auth|authjs)\.session-token(\.\d+)?$/, account: "OpenAI account" },
  perplexity: { domain: /(^|\.)perplexity\.ai$/, name: /^(__Secure-)?(next-auth|authjs)\.session-token(\.\d+)?$/, account: "Perplexity account" },
  gemini: { domain: /(^|\.)google\.com$/, name: /^(__Secure-1PSID|__Secure-3PSID|SID)$/, account: "Google account" },
  google_aio: { domain: /(^|\.)google\.com$/, name: /^(__Secure-1PSID|__Secure-3PSID|SID)$/, account: "Google account" },
  copilot: { domain: /(^|\.)(live\.com|microsoft\.com|microsoftonline\.com)$/, name: /^(MSPAuth|__Host-MSAAUTHP|__Host-MSAAUTH|ESTSAUTHPERSISTENT)$/, account: "Microsoft account" },
};

export interface SessionCookie {
  name: string;
  domain: string;
  /** Unix seconds; -1 for a browser-session cookie. */
  expires: number;
}

/** Whether these cookies hold a live signed-in session for the engine's service. */
export function sessionFromCookies(engine: ProfileEngine, cookies: SessionCookie[], now = Date.now()): { signedIn: boolean; expiresAt: string | null } {
  const rule = SESSION_RULES[engine];
  const live = cookies.filter((c) => rule.domain.test(c.domain.replace(/^\./, "")) && rule.name.test(c.name) && (c.expires <= 0 || c.expires * 1000 > now));
  if (!live.length) return { signedIn: false, expiresAt: null };
  const expiring = live.filter((c) => c.expires > 0).map((c) => c.expires * 1000);
  return { signedIn: true, expiresAt: expiring.length ? new Date(Math.max(...expiring)).toISOString() : null };
}

interface ProfileMarker {
  engine: ProfileEngine;
  /** Account id within the engine ("default" for the first account). */
  account?: string;
  /** What this account stands for, e.g. "US founder", "UK ecom manager". */
  label?: string;
  connectedAt: string;
  /** The real user agent of the window the user signed in with, reused headlessly. */
  userAgent: string;
  /** A signed-in session cookie was found (absent in markers written before verification existed). */
  signedIn?: boolean;
  verifiedAt?: string;
  /** When the session cookie expires, when it says so. */
  sessionExpiresAt?: string | null;
}

export type SessionState = "signed_in" | "not_signed_in" | "expired" | "checking" | "not_connected";

export interface ProfileStatus {
  engine: ProfileEngine;
  account: string;
  label: string | null;
  /** The account audits use for this engine now (the first one with a verified session). */
  active: boolean;
  connected: boolean;
  connecting: boolean;
  connectedAt: string | null;
  state: SessionState;
  /** While the window is open: a signed-in session has been seen, so the window can be closed. */
  signedInDetected: boolean;
  sessionExpiresAt: string | null;
  verifiedAt: string | null;
  /** Why the last sign-in window failed, or why the profile is not connected; cleared on success. */
  lastError: string | null;
  /** Cookie names (never values) seen for the service when no sign-in was found, for diagnosing. */
  cookieNames: string[];
}

/**
 * Sites whose own session endpoint says who is signed in (NextAuth / Auth.js: /api/auth/session
 * returns the user only for a signed-in visitor). Asked from inside the open window, so it works
 * whatever the session cookie is called.
 */
const SESSION_ENDPOINTS: Partial<Record<ProfileEngine, string>> = {
  chatgpt: "https://chatgpt.com/api/auth/session",
  perplexity: "https://www.perplexity.ai/api/auth/session",
};

const MARKER_FILE = "prismgeo-profile.json";
/*
 * Several accounts per engine are supported, as labelled personas ("US founder", "UK ecom
 * manager"): each is its own profile with its own verified session. Audits use the first account
 * whose session is valid; an expired or signed-out account is skipped. A usage limit or block is
 * never worked around by switching accounts: it is recorded and cooled down like any block.
 */
export const DEFAULT_ACCOUNT = "default";
const keyOf = (engine: ProfileEngine, account: string) => (account === DEFAULT_ACCOUNT ? engine : `${engine}@${account}`);

const g = globalThis as typeof globalThis & {
  __prismProfileErrors?: Map<string, string>;
  __prismProfileConnecting?: Set<string>;
  __prismProfileClosers?: Map<string, () => Promise<void>>;
  __prismProfileDetected?: Set<string>;
  __prismProfileChecking?: Set<string>;
  __prismProfileCookieNames?: Map<string, string[]>;
};
// Keyed by "engine" (default account) or "engine@account"
const lastErrors = (g.__prismProfileErrors ??= new Map<string, string>());
const connecting = (g.__prismProfileConnecting ??= new Set<string>());
/** How to close each open sign-in window. */
const closers = (g.__prismProfileClosers ??= new Map<string, () => Promise<void>>());
/** A sign-in window closes by itself this many readings (2 s each) after a new sign-in is seen… */
const CLOSE_AFTER_READINGS = 5;
/** …and after this long in any case: while open it holds the profile, and audits with it. */
const SIGN_IN_MAX_MS = 15 * 60_000;
const detected = (g.__prismProfileDetected ??= new Set<string>());
const checking = (g.__prismProfileChecking ??= new Set<string>());
/** Names (never values) of the service's cookies when no sign-in was found, to diagnose cookie renames. */
const cookieNames = (g.__prismProfileCookieNames ??= new Map<string, string[]>());

/** An account id from a label: "UK ecom manager" → "uk-ecom-manager". */
export function accountIdFrom(label: string): string {
  const id = (label || "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  return id || DEFAULT_ACCOUNT;
}

/*
 * Profile folder locks. Chromium refuses to open a profile folder a second browser holds, and two
 * writers can corrupt it, so everything that opens a saved profile (audits of any brand, the
 * sign-in and check windows, session checks) takes the folder's lock first. Kept on globalThis so
 * dev hot-reloads share it. Waiters are served in order.
 */
interface FolderLock {
  waiters: Array<() => void>;
}
const folderLocks = ((globalThis as typeof globalThis & { __prismProfileLocks?: Map<string, FolderLock> }).__prismProfileLocks ??= new Map<string, FolderLock>());

/** Thrown when a profile stays in use longer than the caller can wait; classified as a retryable error. */
export class ProfileInUseError extends Error {}

/** Whether something holds the profile folder right now. */
export function profileLocked(dir: string): boolean {
  return folderLocks.has(path.resolve(dir));
}

function releaseFolder(key: string): void {
  const lock = folderLocks.get(key);
  const next = lock?.waiters.shift();
  if (next) next();
  else folderLocks.delete(key);
}

/** Runs `fn` while holding the folder's lock, waiting for it first (at most `waitMs`, if given). */
export async function withProfileLock<T>(dir: string, fn: () => Promise<T>, opts: { waitMs?: number } = {}): Promise<T> {
  const key = path.resolve(dir);
  const lock = folderLocks.get(key);
  if (!lock) {
    folderLocks.set(key, { waiters: [] });
  } else {
    await new Promise<void>((resolve, reject) => {
      const waiter = () => {
        if (timer) clearTimeout(timer);
        resolve();
      };
      const timer =
        opts.waitMs === undefined
          ? null
          : setTimeout(() => {
              lock.waiters.splice(lock.waiters.indexOf(waiter), 1);
              reject(new ProfileInUseError(`The saved browser profile ${path.basename(key)} is already in use (another audit or an open window); try again later`));
            }, opts.waitMs);
      lock.waiters.push(waiter);
    });
  }
  try {
    return await fn();
  } finally {
    releaseFolder(key);
  }
}

/** Runs `fn` only if nothing holds the folder; `{ ran: false }` without waiting otherwise. */
export async function tryProfileLock<T>(dir: string, fn: () => Promise<T>): Promise<{ ran: true; value: T } | { ran: false }> {
  if (profileLocked(dir)) return { ran: false };
  return { ran: true, value: await withProfileLock(dir, fn) };
}

/** The last sign-in window failure for an account, or null. */
export function profileLastError(engine: ProfileEngine, account = DEFAULT_ACCOUNT): string | null {
  return lastErrors.get(keyOf(engine, account)) ?? null;
}

const profilesRoot = () => path.join(path.dirname(getDbPath()), "browser-profiles");

export function profileDir(engine: ProfileEngine, account = DEFAULT_ACCOUNT): string {
  return path.join(profilesRoot(), keyOf(engine, account));
}

/** The engine's saved accounts: the default one first, then the others by name. */
export function listAccounts(engine: ProfileEngine): string[] {
  let names: string[] = [];
  try {
    names = fs.readdirSync(profilesRoot());
  } catch {
    return [];
  }
  const others = names.filter((n) => n.startsWith(`${engine}@`)).map((n) => n.slice(engine.length + 1)).sort();
  return [...(names.includes(engine) ? [DEFAULT_ACCOUNT] : []), ...others];
}

export function readProfile(engine: ProfileEngine, account = DEFAULT_ACCOUNT): ProfileMarker | null {
  try {
    return JSON.parse(fs.readFileSync(path.join(profileDir(engine, account), MARKER_FILE), "utf8")) as ProfileMarker;
  } catch {
    return null;
  }
}

function writeMarker(marker: ProfileMarker): void {
  const account = marker.account || DEFAULT_ACCOUNT;
  fs.writeFileSync(path.join(profileDir(marker.engine, account), MARKER_FILE), JSON.stringify({ ...marker, account }, null, 2), { mode: PRIVATE_FILE_MODE });
}

const expired = (m: ProfileMarker, now = Date.now()) => Boolean(m.sessionExpiresAt && Date.parse(m.sessionExpiresAt) <= now);
const valid = (m: ProfileMarker | null) => Boolean(m && m.signedIn === true && !expired(m));

/** The account audits use for an engine: the first with a verified, unexpired session, or null. */
export function activeAccount(engine: string): string | null {
  if (!(PROFILE_ENGINES as string[]).includes(engine)) return null;
  return listAccounts(engine as ProfileEngine).find((a) => valid(readProfile(engine as ProfileEngine, a))) ?? null;
}

/** The label of the account in use, for provenance ("default" when unlabelled). */
export function activeAccountLabel(engine: string): string | null {
  const account = activeAccount(engine);
  if (!account) return null;
  return readProfile(engine as ProfileEngine, account)?.label || account;
}

/** True when the engine has at least one verified, unexpired signed-in account. */
export function isProfileConnected(engine: string): boolean {
  return activeAccount(engine) !== null;
}

function stateOf(m: ProfileMarker | null): SessionState {
  if (!m) return "not_connected";
  if (m.signedIn === undefined) return "checking";
  if (!m.signedIn) return "not_signed_in";
  return expired(m) ? "expired" : "signed_in";
}

export function getProfileStatuses(): ProfileStatus[] {
  return PROFILE_ENGINES.flatMap((engine) => {
    const accounts = listAccounts(engine);
    const active = activeAccount(engine);
    return (accounts.length ? accounts : [DEFAULT_ACCOUNT]).map((account) => {
      const key = keyOf(engine, account);
      const marker = readProfile(engine, account);
      // Profiles saved before sign-in was verified are checked once, in the background
      if (marker && marker.signedIn === undefined && !checking.has(key) && !connecting.has(key)) {
        verifyProfile(engine, account).catch(() => null);
      }
      const state = stateOf(marker);
      const reason =
        lastErrors.get(key) ??
        (state === "not_signed_in"
          ? `No signed-in ${SESSION_RULES[engine].account} was found in the saved window. Connect again and sign in.`
          : state === "expired"
            ? `The ${SESSION_RULES[engine].account} session expired. Connect again to sign in.`
            : null);
      return {
        engine,
        account,
        label: marker?.label ?? null,
        active: account === active,
        connected: state === "signed_in",
        connecting: connecting.has(key),
        connectedAt: marker?.connectedAt ?? null,
        state: checking.has(key) ? "checking" : state,
        signedInDetected: detected.has(key),
        sessionExpiresAt: marker?.sessionExpiresAt ?? null,
        verifiedAt: marker?.verifiedAt ?? null,
        lastError: reason,
        cookieNames: state === "signed_in" ? [] : (cookieNames.get(key) ?? []),
      };
    });
  });
}

async function readSession(context: BrowserContext, engine: ProfileEngine, opts: { askEndpoint?: boolean; key?: string } = {}) {
  const key = opts.key ?? engine;
  const cookies = (await context.cookies()) as SessionCookie[];
  const byCookie = sessionFromCookies(engine, cookies);
  if (byCookie.signedIn) {
    cookieNames.delete(key);
    return byCookie;
  }
  const endpoint = SESSION_ENDPOINTS[engine];
  if (opts.askEndpoint && endpoint) {
    const origin = new URL(endpoint).origin;
    const page = context.pages().find((p) => {
      try {
        return new URL(p.url()).origin === origin;
      } catch {
        return false;
      }
    });
    if (page) {
      const signedIn = await page
        .evaluate(async (url) => {
          try {
            const r = await fetch(url, { credentials: "include", headers: { accept: "application/json" } });
            const j = r.ok ? await r.json() : null;
            return Boolean(j && typeof j === "object" && (j.user || j.account));
          } catch {
            return false;
          }
        }, endpoint)
        .catch(() => false);
      if (signedIn) {
        cookieNames.delete(key);
        return { signedIn: true, expiresAt: null };
      }
    }
  }
  const rule = SESSION_RULES[engine];
  cookieNames.set(key, [...new Set(cookies.filter((c) => rule.domain.test(c.domain.replace(/^\./, ""))).map((c) => c.name))].sort());
  return byCookie;
}

/** Cookie names (never values) seen for the service when no sign-in was found; for diagnosing. */
export function profileCookieNames(engine: ProfileEngine, account = DEFAULT_ACCOUNT): string[] {
  return cookieNames.get(keyOf(engine, account)) ?? [];
}

/**
 * Re-checks a saved profile headlessly (no network: cookies are read from the profile on disk)
 * and records the result. Returns null when the profile cannot be opened right now (in use by
 * an audit or an open sign-in window); the saved state is then left as it was.
 */
export async function verifyProfile(engine: ProfileEngine, account = DEFAULT_ACCOUNT): Promise<{ signedIn: boolean; expiresAt: string | null } | null> {
  const key = keyOf(engine, account);
  const marker = readProfile(engine, account);
  if (!marker || connecting.has(key) || checking.has(key)) return null;
  // Never waits for a window a person holds or an audit's page: "cannot be checked right now"
  const outcome = await tryProfileLock(profileDir(engine, account), () => checkProfile(engine, account, marker));
  return outcome.ran ? outcome.value : null;
}

async function checkProfile(engine: ProfileEngine, account: string, marker: ProfileMarker): Promise<{ signedIn: boolean; expiresAt: string | null } | null> {
  const key = keyOf(engine, account);
  checking.add(key);
  let context: BrowserContext | null = null;
  try {
    context = await chromium.launchPersistentContext(profileDir(engine, account), {
      headless: true,
      executablePath: getChromiumExecutablePath(),
      args: PROFILE_ARGS,
      ignoreDefaultArgs: ["--enable-automation"],
      // The same route the crawler uses on this profile, so the site sees one visitor
      proxy: getProxyConfig(),
      userAgent: marker.userAgent?.replace("HeadlessChrome", "Chrome") || undefined,
    });
    let session = await readSession(context, engine, { key });
    const endpoint = SESSION_ENDPOINTS[engine];
    if (!session.signedIn && endpoint) {
      // The cookie name may have changed: ask the site itself. If that cannot be done (offline,
      // a bot check), the result is inconclusive and the saved state is kept.
      const page = await context.newPage();
      const loaded = await page
        .goto(new URL(endpoint).origin, { waitUntil: "domcontentloaded", timeout: 30000 })
        .then((r) => Boolean(r && r.status() < 400))
        .catch(() => false);
      if (!loaded) return null;
      session = await readSession(context, engine, { askEndpoint: true, key });
    }
    writeMarker({ ...marker, account, signedIn: session.signedIn, sessionExpiresAt: session.expiresAt, verifiedAt: new Date().toISOString() });
    if (session.signedIn) lastErrors.delete(key);
    return session;
  } catch {
    return null;
  } finally {
    await context?.close().catch(() => null);
    checking.delete(key);
  }
}

/** Chromium flags shared by the sign-in window and headless reuse of the same profile. */
export const PROFILE_ARGS = ["--disable-blink-features=AutomationControlled", "--no-first-run", "--no-default-browser-check"];

/**
 * Opens a visible browser window on the engine's sign-in page and resolves once it closes: by
 * itself a few seconds after a sign-in is seen (or after SIGN_IN_MAX_MS), or when the user closes
 * it. A window opened on an account that is already signed in stays open, so the person can switch
 * accounts, unless `closeWhenSignedIn`. After it closes the profile is verified again.
 * The profile counts as connected only if a signed-in session was found.
 */
export async function openSignInWindow(engine: ProfileEngine, account = DEFAULT_ACCOUNT, label?: string, opts: { closeWhenSignedIn?: boolean; pollMs?: number; maxMs?: number } = {}): Promise<{ signedIn: boolean }> {
  const key = keyOf(engine, account);
  if (connecting.has(key)) throw new Error(`A sign-in window for ${engine} (${account}) is already open`);
  connecting.add(key);
  detected.delete(key);
  let limit: ReturnType<typeof setTimeout> | null = null;
  let poll: ReturnType<typeof setInterval> | null = null;
  try {
    const dir = profileDir(engine, account);
    // Profiles hold session cookies: owner-only access
    ensurePrivateDir(path.dirname(dir));
    ensurePrivateDir(dir);
    let lastSeen = { signedIn: false, expiresAt: null as string | null };
    // Closed while an audit page still uses the profile: the window never opens
    let cancelled = false;
    closers.set(key, async () => void (cancelled = true));
    // The window holds the profile until it closes; an audit page using it is waited for first
    const userAgent = await withProfileLock(dir, async () => {
      if (cancelled) return null;
      const context = await chromium.launchPersistentContext(dir, {
        headless: false,
        executablePath: getChromiumExecutablePath(),
        viewport: null,
        args: PROFILE_ARGS,
        // Without this flag Google refuses sign-in ("This browser or app may not be secure")
        ignoreDefaultArgs: ["--enable-automation"],
        // The same route the crawler uses on this profile, so the site sees one visitor
        proxy: getProxyConfig(),
      });
      try {
        const closed = new Promise<void>((resolve) => context.on("close", () => resolve()));
        const close = () => context.close().catch(() => undefined);
        closers.set(key, close);
        limit = setTimeout(() => void close(), opts.maxMs ?? SIGN_IN_MAX_MS);
        if (cancelled) void close();
        const page = context.pages()[0] || (await context.newPage());
        await page.goto(SIGN_IN_URLS[engine], { waitUntil: "domcontentloaded", timeout: 60000 }).catch(() => null);
        const ua = (await page.evaluate(() => navigator.userAgent).catch(() => "")) as string;
        let signedInReadings = 0;
        let mayClose = opts.closeWhenSignedIn === true;
        const check = async () => {
          try {
            lastSeen = await readSession(context, engine, { askEndpoint: true, key });
            if (lastSeen.signedIn) detected.add(key);
            else detected.delete(key);
            if (!lastSeen.signedIn) mayClose = true;
            signedInReadings = lastSeen.signedIn ? signedInReadings + 1 : 0;
            if (mayClose && signedInReadings >= CLOSE_AFTER_READINGS) void close();
          } catch {
            // the window is closing
          }
        };
        await check();
        poll = setInterval(check, opts.pollMs ?? 2000);
        await closed;
        return ua;
      } finally {
        if (poll) clearInterval(poll);
        poll = null;
        if (limit) clearTimeout(limit);
        // No window is left open after an error; closing a closed window does nothing
        await context.close().catch(() => undefined);
      }
    });

    if (userAgent === null) return { signedIn: false };
    const previous = readProfile(engine, account);
    writeMarker({
      engine,
      account,
      label: label?.trim() || previous?.label || undefined,
      connectedAt: lastSeen.signedIn ? new Date().toISOString() : previous?.connectedAt || new Date().toISOString(),
      userAgent: userAgent || previous?.userAgent || "",
      signedIn: lastSeen.signedIn,
      sessionExpiresAt: lastSeen.expiresAt,
      verifiedAt: new Date().toISOString(),
    });
    connecting.delete(key);
    // The cookies are on disk now; confirm from there (also catches a sign-in in the last seconds)
    const confirmed = (await verifyProfile(engine, account)) ?? lastSeen;
    if (confirmed.signedIn) lastErrors.delete(key);
    else lastErrors.set(key, `The window was closed without a signed-in ${SESSION_RULES[engine].account}. Connect again and sign in.`);
    return { signedIn: confirmed.signedIn };
  } catch (err) {
    lastErrors.set(key, ((err as Error).message || String(err)).replace(/\u001b\[[0-9;]*m/g, "").split("\n")[0].slice(0, 300));
    throw err;
  } finally {
    if (poll) clearInterval(poll);
    if (limit) clearTimeout(limit);
    closers.delete(key);
    connecting.delete(key);
    detected.delete(key);
  }
}

/** Closes an open sign-in window; what was signed in by then is saved. */
export async function closeSignInWindow(engine: ProfileEngine, account = DEFAULT_ACCOUNT): Promise<void> {
  await closers.get(keyOf(engine, account))?.();
}

/** Deletes the saved profile (cookies and session) for one account of an engine. */
export function removeProfile(engine: ProfileEngine, account = DEFAULT_ACCOUNT): void {
  const key = keyOf(engine, account);
  if (connecting.has(key)) throw new Error(`Close the open ${engine} sign-in window first`);
  fs.rmSync(profileDir(engine, account), { recursive: true, force: true });
  lastErrors.delete(key);
}

/*
 * Visitor profiles: a saved, logged-out browser for an engine with no signed-in account. A logged-out
 * audit otherwise opens a fresh browser for every question, so a "verify you are human" check a
 * person completed would be forgotten at once. Once a person has completed a check in the visitor
 * profile's window (see check-window.ts), the crawler reuses that profile, as it does a signed-in
 * one. It is named "visitor-<engine>", so it is never listed as an account.
 */

/** A completed check stops counting after this long; the next check is raised again. */
const VISITOR_MAX_AGE_MS = 30 * 24 * 3_600_000;

export interface VisitorMarker {
  engine: ProfileEngine;
  userAgent: string;
  /** When a person last completed a check in this profile. */
  checkedAt: string;
}

export function visitorProfileDir(engine: ProfileEngine): string {
  return path.join(profilesRoot(), `visitor-${engine}`);
}

export function writeVisitorMarker(engine: ProfileEngine, userAgent: string, now = Date.now()): void {
  const dir = visitorProfileDir(engine);
  ensurePrivateDir(path.dirname(dir));
  ensurePrivateDir(dir);
  const marker: VisitorMarker = { engine, userAgent, checkedAt: new Date(now).toISOString() };
  fs.writeFileSync(path.join(dir, MARKER_FILE), JSON.stringify(marker, null, 2), { mode: PRIVATE_FILE_MODE });
}

/** The visitor profile of an engine when a person completed a check in it recently, else null. */
export function usableVisitorProfile(engine: ProfileEngine, now = Date.now()): VisitorMarker | null {
  try {
    const marker = JSON.parse(fs.readFileSync(path.join(visitorProfileDir(engine), MARKER_FILE), "utf8")) as VisitorMarker;
    return marker.userAgent && now - Date.parse(marker.checkedAt) < VISITOR_MAX_AGE_MS ? marker : null;
  } catch {
    return null;
  }
}
