import { getRawDb, listActivityFor, listComments, listRequests, listTasks, type AuditPayload, type BrandRecord, type TeamRequest } from "@prismgeo/db";
import { dailyAuditState, paidDailyLimitUsd, paidSpentTodayUsd, serpApiMonthUsed } from "@prismgeo/crawler";
import { nameOf, peopleFor } from "../../app/api/_lib/people";
import { mayDecide, serpApiMonthLimit } from "../../app/api/_lib/requests";
import { switchedOffEngines } from "../../app/api/_lib/crawl";
import { maySeeTarget } from "../../app/api/_lib/targets";
import { ENGINE_IDS } from "@prismgeo/core";
import { addressesOf, type Actor } from "./actor";

/** What changed in what is measured: the reason a number can move without the answers changing. */
const TRACKING_ACTIONS = ["Added questions", "Changed a question", "Deleted a question", "Added a competitor", "Edited a competitor", "Deleted a competitor", "Re-checked past answers", "Changed settings"];
const DAY = 86_400_000;

export function decisionsFor(actor: Actor, brandId: string): TeamRequest[] {
  return listRequests({ brandId, statuses: ["open"], limit: 200 }).filter((r) => mayDecide(actor, r));
}

export function tasksFor(actor: Actor, brandId: string) {
  const mine = addressesOf(actor);
  const open = listTasks(brandId).filter((t) => t.status !== "done" && maySeeTarget(actor, t.target));
  return { mine: open.filter((t) => t.ownerEmail && mine.includes(t.ownerEmail)), team: open.map((t) => ({ ...t, ownerName: nameOf(t.ownerEmail) })) };
}

export function commentsFor(actor: Actor, brandId: string, limit = 6) {
  return listComments(brandId, undefined, 60)
    .filter((c) => maySeeTarget(actor, c.target))
    .slice(0, limit);
}

export const trackingChanges = (brandId: string) => listActivityFor(brandId, TRACKING_ACTIONS, 6).map((a) => ({ ...a, name: nameOf(a.actorEmail) }));

/** People who used the app in the last ten minutes (last seen is noted at most every five). */
export const hereNow = (brandId: string, now = Date.now()) => peopleFor(brandId).filter((p) => p.lastSeenAt && now - Date.parse(p.lastSeenAt) < 10 * 60_000);

/** The audits: what runs, what waits, and how current each engine's answers are. */
export function auditState(brand: BrandRecord, now = Date.now()) {
  const db = getRawDb();
  const running = db.prepare("SELECT total_runs AS total, completed_runs + failed_runs AS done FROM crawl_batches WHERE brand_id = ? AND status = 'running' ORDER BY created_at DESC LIMIT 1").get(brand.id) as { total: number; done: number } | undefined;
  const last = db.prepare("SELECT finished_at AS at FROM crawl_batches WHERE brand_id = ? AND finished_at IS NOT NULL ORDER BY finished_at DESC LIMIT 1").get(brand.id) as { at: string } | undefined;
  const active = Number((db.prepare("SELECT COUNT(*) AS n FROM prompts WHERE brand_id = ? AND active = 1").get(brand.id) as { n: number }).n);
  const off = new Set<string>(switchedOffEngines());
  const rows = db
    .prepare("SELECT r.engine, COUNT(DISTINCT r.prompt_id) AS n FROM prompt_runs r JOIN prompts p ON p.id = r.prompt_id AND p.active = 1 WHERE r.brand_id = ? AND r.created_at >= ? GROUP BY r.engine")
    .all(brand.id, new Date(now - 7 * DAY).toISOString()) as Array<{ engine: string; n: number }>;
  const queue = listRequests({ brandId: brand.id, kind: "audit", statuses: ["queued", "running"] }) as TeamRequest<AuditPayload>[];
  return {
    running: running ?? null,
    lastFinished: last?.at ?? null,
    daily: dailyAuditState(new Date(now)),
    active,
    fresh: ENGINE_IDS.filter((e) => !off.has(e) && rows.some((r) => r.engine === e)).map((engine) => ({ engine, n: Number(rows.find((r) => r.engine === engine)!.n) })),
    queue,
  };
}

/** Paid answers and SerpApi searches against the limits set in Settings (whole installation, UTC days). */
export function spending(now = new Date()) {
  const month = Number(
    (getRawDb().prepare("SELECT COALESCE(SUM(CAST(json_extract(flags_json, '$.costUsd') AS REAL)), 0) AS usd FROM prompt_runs WHERE created_at >= ? AND json_extract(flags_json, '$.costUsd') IS NOT NULL").get(`${now.toISOString().slice(0, 7)}-01T00:00:00.000Z`) as { usd: number }).usd
  );
  return { todayUsd: paidSpentTodayUsd(now), dailyLimitUsd: paidDailyLimitUsd(), monthUsd: month, searches: serpApiMonthUsed(now), searchLimit: serpApiMonthLimit() };
}
