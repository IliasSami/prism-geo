import { getAllBrands, getRawDb, getSettings, setSettings } from "@prismgeo/db";
import { ENGINES } from "@prismgeo/core";
import { slackCheckSoon } from "./engines/notify";
import { checkHealth } from "./health";
import { dailyAuditState, isValidTimeZone, pendingFollowUps, serverTimeZone, zonedDateHour, type ScheduleSettings } from "./queue/scheduler";
import { onRestart } from "./restart";

/**
 * Slack through incoming webhooks: one address per channel, made by the person in their own Slack.
 * "alerts" hears about problems, "team" gets the daily summary. PrismGEO can only post with it, never
 * read. The addresses are secrets: kept with the API keys, shown masked, never logged.
 */
export const SLACK_CHANNELS = ["alerts", "team"] as const;
export type SlackChannel = (typeof SLACK_CHANNELS)[number];

export interface SlackSettings {
  alerts?: { webhook: string; connectedAt: string };
  team?: { webhook: string; connectedAt: string };
  /** Problems go to "alerts". On unless switched off. */
  problems?: boolean;
  /** One message to "team" when the day's questions are done. Off unless switched on. */
  dailySummary?: boolean;
}
export interface SlackState {
  /** Problem -> when it was last reported. */
  told?: Record<string, string>;
  summaryDate?: string;
  last?: Partial<Record<SlackChannel, { at: string; error: string | null }>>;
}

const SETTINGS = "slack_settings";
const STATE = "slack_state";
export const slackSettings = () => getSettings<SlackSettings>(SETTINGS, {});
export const slackState = () => getSettings<SlackState>(STATE, {});

/** Only Slack's own webhook addresses: PrismGEO never posts anywhere else because of a pasted text. */
export const isSlackWebhook = (value: string): boolean => /^https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9]+\/[A-Za-z0-9]+\/[A-Za-z0-9]+$/.test(value);

/** Slack's answers (docs.slack.dev, incoming webhooks) in words a person can act on. */
const REASONS: Array<[RegExp, string]> = [
  [/channel_is_archived/, "The channel is archived. Choose another channel with a new webhook."],
  [/action_prohibited|posting_to_general/, "Slack does not allow posting there. Ask a workspace admin, or choose another channel."],
  [/no_service|no_active_hooks|invalid_token|no_team|team_disabled|channel_not_found|user_not_found/, "Slack does not accept this webhook. Copy it again, or create a new one and connect that."],
];

/** Slack reads &, < and > as markup: without this a name could ping a whole channel. */
const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Posts a text. Returns null when Slack took it, else the reason (never with the address in it). */
export async function postToSlack(webhook: string, text: string, fetcher: typeof fetch = fetch): Promise<string | null> {
  if (!isSlackWebhook(webhook)) return "This is not a Slack webhook address.";
  try {
    const res = await fetcher(webhook, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: escape(text).slice(0, 3_500) }),
      redirect: "manual",
      signal: AbortSignal.timeout(15_000),
    });
    if (res.ok) return null;
    const body = (await res.text().catch(() => "")).slice(0, 200);
    const known = REASONS.find(([code]) => code.test(body));
    if (known) return known[1];
    if (res.status === 429) return "Slack asks to wait: too many messages at once. Try again in a minute.";
    if ([403, 404, 410].includes(res.status)) return REASONS[2][1];
    return `Slack answered with an error (${res.status}). Try again later.`;
  } catch {
    return "Slack could not be reached. Check the internet connection.";
  }
}

/** Remembers how the last message to a channel went, for Settings. Reads again first: others write here too. */
function note(channel: SlackChannel, error: string | null, more: Partial<SlackState> = {}): void {
  const state = slackState();
  setSettings(STATE, { ...state, ...more, last: { ...state.last, [channel]: { at: new Date().toISOString(), error } } });
}

const g = globalThis as { __prismSlackNext?: number; __prismSlackBusy?: boolean };
onRestart(() => {
  g.__prismSlackNext = 0;
  g.__prismSlackBusy = false;
});

const TEST_TEXT: Record<SlackChannel, string> = {
  alerts: "PrismGEO is connected. Problems that need a person are reported here.",
  team: "PrismGEO is connected to this channel.",
};

/** Sends a test message and saves the address only when Slack took it. Returns the reason if not. */
export async function connectSlack(channel: SlackChannel, webhook: string, fetcher: typeof fetch = fetch): Promise<string | null> {
  const error = await postToSlack(webhook, TEST_TEXT[channel], fetcher);
  if (error) return error;
  setSettings(SETTINGS, { ...slackSettings(), [channel]: { webhook, connectedAt: new Date().toISOString() } });
  // A new channel hears about what is wrong now, even if the old one was told
  note(channel, null, channel === "alerts" ? { told: {} } : {});
  slackCheckSoon();
  return null;
}

/** Sends a test message to a connected channel. */
export async function testSlack(channel: SlackChannel, fetcher: typeof fetch = fetch): Promise<string | null> {
  const saved = slackSettings()[channel];
  if (!saved) return "This channel is not connected.";
  const error = await postToSlack(saved.webhook, "Test from PrismGEO: this channel is connected.", fetcher);
  note(channel, error);
  return error;
}

export function disconnectSlack(channel: SlackChannel): void {
  const { [channel]: _gone, ...rest } = slackSettings();
  setSettings(SETTINGS, rest);
  const state = slackState();
  setSettings(STATE, { ...state, last: { ...state.last, [channel]: undefined } });
}

export function switchSlack(change: Pick<SlackSettings, "problems" | "dailySummary">): void {
  const next = { ...slackSettings(), ...change };
  setSettings(SETTINGS, next);
  slackCheckSoon();
}

const CHECK_EVERY_MS = 15 * 60_000;
const REMIND_AFTER_MS = 24 * 3_600_000;
/** The same problem with another number of hours in it is still the same problem. */
const sameProblem = (text: string) => text.replace(/ \(its browser rests until [^)]*\)/, "").replace(/\d+ hours/g, "hours");

/**
 * Called every minute by the scheduler of the PrismGEO in charge (computer or standby), so nothing is
 * posted twice. Every quarter of an hour it runs the checks of `pnpm health`; each problem is reported
 * once, and again after a day if it is still there. It asks no engine.
 */
export async function runSlack(now = new Date(), fetcher: typeof fetch = fetch): Promise<void> {
  // A copy of the data on a test server must not post to the real channel
  if (process.env.PRISMGEO_NO_NOTIFY === "1") return;
  const settings = slackSettings();
  const alerts = settings.problems !== false ? settings.alerts : undefined;
  const team = settings.dailySummary ? settings.team : undefined;
  if ((!alerts && !team) || g.__prismSlackBusy || now.getTime() < (g.__prismSlackNext ?? 0)) return;
  g.__prismSlackBusy = true;
  g.__prismSlackNext = now.getTime() + CHECK_EVERY_MS;
  try {
    if (alerts) {
      // This runs inside the server, so it is up
      const { problems } = await checkHealth({ url: "http://127.0.0.1", now, backupDir: process.env.PRISMGEO_BACKUP_DIR, fetcher: async () => new Response("{}") });
      const before = slackState().told ?? {};
      const open = Object.fromEntries(problems.map((p) => [sameProblem(p), p]));
      const told = Object.fromEntries(Object.entries(before).filter(([key]) => key in open));
      const fresh = Object.keys(open).filter((key) => now.getTime() - (Date.parse(told[key] ?? "") || 0) >= REMIND_AFTER_MS);
      if (fresh.length) {
        const error = await postToSlack(alerts.webhook, `PrismGEO needs attention:\n${fresh.map((key) => `• ${open[key]}`).join("\n")}`, fetcher);
        if (!error) for (const key of fresh) told[key] = now.toISOString();
        note("alerts", error, { told });
      } else if (Object.keys(told).length !== Object.keys(before).length) setSettings(STATE, { ...slackState(), told });
    }
    if (team) {
      const date = summaryDue(now);
      const text = date ? dailySummary(now) : null;
      if (date && text) {
        const error = await postToSlack(team.webhook, text, fetcher);
        note("team", error, error ? {} : { summaryDate: date });
      }
    }
  } finally {
    g.__prismSlackBusy = false;
  }
}

function scheduleZone(): string {
  const { scheduleTimeZone } = getSettings<ScheduleSettings>("crawler_settings", {});
  return scheduleTimeZone && isValidTimeZone(scheduleTimeZone) ? scheduleTimeZone : serverTimeZone();
}

/** Today's date when its questions are done, follow-ups included (or the day ends), and nothing was sent yet. */
function summaryDue(now: Date): string | null {
  const { date, hour } = zonedDateHour(now, scheduleZone());
  if (slackState().summaryDate === date) return null;
  if (getRawDb().prepare("SELECT 1 FROM crawl_batches WHERE status = 'running' LIMIT 1").get()) return null;
  if (hour === 23) return date;
  return dailyAuditState(now) === "done" && pendingFollowUps(now).engines.length === 0 ? date : null;
}

/**
 * The day in counts: answers per engine and how many name the client. Questions that name the client
 * themselves and answers tailored to the computer's own country are left out, as in the report.
 * Counts only: a day has too few answers for a rate. null when there were none.
 */
export function dailySummary(now = new Date()): string | null {
  const zone = scheduleZone();
  const { date } = zonedDateHour(now, zone);
  const since = new Date(now.getTime() - 26 * 3_600_000).toISOString();
  const rows = getRawDb().prepare(
    `SELECT r.engine, r.created_at, p.query_text,
            EXISTS (SELECT 1 FROM entity_mentions m WHERE m.run_id = r.id AND m.is_target_brand = 1) AS named
     FROM prompt_runs r JOIN prompts p ON p.id = r.prompt_id
     WHERE r.brand_id = ? AND r.created_at >= ? AND p.intent_type <> 'direct' AND json_extract(COALESCE(r.flags_json, '{}'), '$.localisedTo') IS NULL`
  );
  const parts: string[] = [];
  for (const brand of getAllBrands()) {
    let names = [brand.name];
    try {
      names = [brand.name, ...(JSON.parse(brand.aliasesJson || "[]") as string[])];
    } catch {
      // the name alone
    }
    const own = names.filter(Boolean).map((n) => n.toLowerCase());
    const runs = (rows.all(brand.id, since) as Array<{ engine: string; created_at: string; query_text: string; named: number }>).filter(
      (r) => zonedDateHour(new Date(r.created_at), zone).date === date && !own.some((n) => r.query_text.toLowerCase().includes(n))
    );
    if (!runs.length) continue;
    const named = (list: typeof runs) => list.filter((r) => r.named).length;
    const engines = [...new Set(runs.map((r) => r.engine))].map((e) => {
      const of = runs.filter((r) => r.engine === e);
      return `• ${ENGINES[e as keyof typeof ENGINES]?.label ?? e}: ${named(of)} of ${of.length}`;
    });
    parts.push(`${brand.name} was named in ${named(runs)} of ${runs.length} AI answers today (${date}).\n${engines.join("\n")}`);
  }
  return parts.length ? parts.join("\n\n") : null;
}
