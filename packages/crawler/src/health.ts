import fs from "node:fs";
import path from "node:path";
import { ENGINE_IDS, ENGINES } from "@prismgeo/core";
import { getAllBrands, getRawDb, getSettings } from "@prismgeo/db";
import { apiKeyFor, type ApiKeys } from "./engines/api-engines";
import { browserCoolingDown } from "./engines/block-memory";
import { paidRouteEmpty, paidSpentTodayUsd, paidDailyLimitUsd } from "./engines/cost-ladder";
import { isProfileConnected } from "./engines/profiles";
import { serpApiKeyStates, serpApiMonthUsed } from "./engines/serpapi-quota";
import { listActionRequests } from "./queue/action-requests";
import { inCharge } from "./queue/in-charge";
import { isValidTimeZone, serverTimeZone, zonedDateHour, dailyAuditState, type ScheduleSettings } from "./queue/scheduler";

/**
 * `pnpm health`: is PrismGEO doing its daily work? Made for a timer (cron, launchd): it says nothing
 * is wrong with exit code 0, or lists each problem with what to do and exits with 1. It only reads,
 * asks no engine, uses no key and no AI model, and never prints a secret.
 */
export interface HealthReport {
  problems: string[];
  /** Worth knowing, nothing to do. */
  notes: string[];
}

const HOUR = 3_600_000;
const names = (engine: string) => ENGINES[engine as keyof typeof ENGINES]?.label ?? engine;

export async function checkHealth(opts: { url: string; backupDir?: string; now?: Date; fetcher?: typeof fetch }): Promise<HealthReport> {
  const now = opts.now ?? new Date();
  const problems: string[] = [];
  const notes: string[] = [];
  const db = getRawDb();

  // 1. The server answers
  try {
    const res = await (opts.fetcher ?? fetch)(new URL("/api/health", opts.url), { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) problems.push(`The server answers with an error (HTTP ${res.status}). Restart PrismGEO.`);
  } catch {
    problems.push("The server does not answer. Start PrismGEO, or log in to the account it runs under.");
  }

  // 2. The daily audit ran
  const settings = getSettings<ScheduleSettings & { serpapiMonthlyLimit?: number }>("crawler_settings", {});
  const zone = settings.scheduleTimeZone && isValidTimeZone(settings.scheduleTimeZone) ? settings.scheduleTimeZone : serverTimeZone();
  const hoursLate = zonedDateHour(now, zone).hour - Number(settings.scheduleHour ?? 9);
  const running = db.prepare("SELECT 1 FROM crawl_batches WHERE status = 'running' LIMIT 1").get();
  if (!settings.scheduleEnabled) notes.push("The daily audit is switched off (Settings, Schedule).");
  else if (dailyAuditState(now) === "due" && hoursLate >= 1 && !running) problems.push("Today's daily audit has not run. Check that PrismGEO is running and the computer is online.");

  // 3. Every engine that is on answers (two days without an answer is more than a rest after a block)
  const engineSettings = getSettings<Record<string, unknown>>("engine_settings", {});
  const keys = engineSettings.mode === "stealth" ? {} : getSettings<ApiKeys>("byok_api_keys", {});
  // Engines that were never set up are not a problem: Copilot needs a sign-in, AI Mode a key
  const on = ENGINE_IDS.filter((e) => engineSettings[e] !== false && (e !== "copilot" || isProfileConnected("copilot")) && (e !== "google_ai_mode" || apiKeyFor(e, keys) !== ""));
  if (settings.scheduleEnabled) {
    const count = db.prepare("SELECT COUNT(*) AS n FROM prompt_runs WHERE brand_id = ? AND engine = ? AND created_at >= ?");
    // A client with questions that was already audited more than two days ago (a new one has no history yet)
    const active = db.prepare("SELECT 1 FROM prompts p WHERE p.brand_id = ? AND p.active = 1 AND EXISTS (SELECT 1 FROM crawl_batches b WHERE b.brand_id = p.brand_id AND b.created_at < ?) LIMIT 1");
    const noOverview = db.prepare("SELECT 1 FROM crawl_batches WHERE brand_id = ? AND created_at >= ? AND errors_json LIKE '%no_ai_overview%' LIMIT 1");
    const since = (hours: number) => new Date(now.getTime() - hours * HOUR).toISOString();
    for (const brand of getAllBrands()) {
      if (!active.get(brand.id, since(48))) continue;
      const answers = (engine: string, hours: number) => Number((count.get(brand.id, engine, since(hours)) as { n: number }).n);
      for (const e of on) {
        if (answers(e, 48) > 0) continue;
        // Google answered, only without an AI Overview: a real outcome
        if (e === "google_aio" && noOverview.get(brand.id, since(48))) continue;
        const rest = browserCoolingDown(e, now.getTime());
        problems.push(`${brand.name}: ${names(e)} gave no answer for 48 hours${rest ? ` (its browser rests until ${rest.until.slice(0, 16).replace("T", " ")} UTC)` : ""}. Open the Engines page for the reason.`);
      }
      notes.push(`${brand.name}, answers in 24 hours: ${on.map((e) => `${names(e)} ${answers(e, 24)}`).join(", ")}.`);
    }
  }

  // 4. A person is needed
  for (const a of listActionRequests()) {
    if (a.status !== "open") continue;
    problems.push(`${names(a.engine)} waits for you: ${a.kind === "human_check" ? "a human check" : "a sign-in"}. Open it from the bell in the dashboard.`);
  }

  // 5. Money and quotas
  if (paidRouteEmpty("dataforseo", now)) problems.push("The DataForSEO balance is used up. Top it up, or its answers wait.");
  for (const k of serpApiKeyStates(now)) if (k.status === "refused") problems.push(`SerpApi refuses the key ${k.id}. Replace or remove it in Settings, Keys.`);
  const limit = Number(settings.serpapiMonthlyLimit) || 0;
  const used = serpApiMonthUsed(now);
  notes.push(`Paid answers today: $${paidSpentTodayUsd(now).toFixed(2)} of $${paidDailyLimitUsd().toFixed(2)}. SerpApi this month: ${used}${limit ? ` of ${limit}` : ""} searches.`);

  // 6. The backups a timer writes, when told where they are
  if (opts.backupDir) {
    const newest = newestBackup(opts.backupDir);
    if (!newest) problems.push(`No database backup found in ${opts.backupDir}.`);
    else if (now.getTime() - newest > 30 * HOUR) problems.push(`The last database backup is ${Math.floor((now.getTime() - newest) / HOUR)} hours old. Check the backup job.`);
  }

  // 7. The standby (deploy/cloudflare): without contact this PrismGEO stops asking after some hours
  if (process.env.PRISMGEO_STANDBY_FILE) {
    let state: { main?: string; checkedAt?: number; syncedAt?: number } = {};
    try {
      state = JSON.parse(fs.readFileSync(process.env.PRISMGEO_STANDBY_FILE, "utf8"));
    } catch {
      // reported as no contact
    }
    const silent = (now.getTime() - (state.checkedAt ?? 0)) / HOUR;
    if (state.main === "cloud") notes.push("The standby on Cloudflare asks the questions at the moment.");
    if (silent > 2) problems.push(`No contact with the standby on Cloudflare${state.checkedAt ? ` for ${Math.floor(silent)} hours` : ""}. ${inCharge(now.getTime()) ? "Audits stop here after 5 hours without contact" : "Audits do not run here now, so nothing is asked twice"}. Check the internet connection and the standby.mjs job.`);
    else if (now.getTime() - (state.syncedAt ?? 0) > 30 * HOUR) problems.push("The standby on Cloudflare has had no complete copy of the data for over 30 hours. See the log of the standby.mjs job.");
  }
  return { problems, notes };
}

/** When the newest non-empty .db file in `dir` or one folder below it was written, or null. */
function newestBackup(dir: string): number | null {
  let newest: number | null = null;
  const look = (folder: string, deeper: boolean) => {
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(folder, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const file = path.join(folder, e.name);
      if (e.isDirectory() && deeper) look(file, false);
      else if (e.isFile() && e.name.endsWith(".db")) {
        const s = fs.statSync(file);
        if (s.size > 0 && s.mtimeMs > (newest ?? 0)) newest = s.mtimeMs;
      }
    }
  };
  look(dir, true);
  return newest;
}

/** Sends the problems to a chat webhook that takes {"text"} (Slack, Mattermost). Returns whether it was accepted. */
export async function sendAlert(webhook: string, problems: string[], fetcher: typeof fetch = fetch): Promise<boolean> {
  try {
    const text = `PrismGEO needs attention:\n${problems.map((p) => `• ${p}`).join("\n")}`;
    const res = await fetcher(webhook, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text }), signal: AbortSignal.timeout(15_000) });
    return res.ok;
  } catch {
    return false; // the address is a secret: it is never part of a message
  }
}
