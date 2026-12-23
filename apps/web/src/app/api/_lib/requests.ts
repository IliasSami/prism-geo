import { createRequest, getRawDb, getSettings, listRequests, supportRequest, type AuditPayload, type BrandRecord, type QuestionsPayload, type CompetitorPayload, type TeamRequest } from "@prismgeo/db";
import { FRESH_HOURS, dropAnswered, dropRequested, isProfileConnected, planSize, stalestPromptIds, unansweredPromptIdsByEngine } from "@prismgeo/crawler";
import { can, noteDetail, type Actor } from "../../../lib/team/actor";
import { switchedOffEngines, type CrawlStartInput } from "./crawl";
import { competitorProblem, trackedQuestions } from "./tracking";
import { ENGINE_IDS, type EngineId } from "./validate";

export type RequestResult =
  | { ok: true; body: { success: true; queued: boolean; merged: boolean; request: TeamRequest; leftOut: { answered: number; requested: number } } }
  | { ok: false; status: number; error: string; answeredRecently?: number };

/**
 * An audit a team member asks for. It never starts next to anything else: it goes to the queue
 * (queue/team-queue), at once for people who may run audits, after approval for everyone else.
 * Questions an engine answered in the last day, or that another request already covers, are left out.
 */
export function requestAudit(actor: Actor, brand: BrandRecord, input: Pick<CrawlStartInput, "engines" | "promptLimit" | "scope"> & { repeat?: boolean; reason?: string }): RequestResult {
  const unknown = (input.engines ?? []).filter((e) => !(ENGINE_IDS as readonly string[]).includes(e));
  if (unknown.length) return { ok: false, status: 400, error: `Unknown engine: ${unknown.join(", ")}` };
  const off = new Set<string>(switchedOffEngines());
  const engines = ((input.engines as EngineId[] | undefined) ?? [...ENGINE_IDS]).filter((e, i, all) => all.indexOf(e) === i && !off.has(e) && (e !== "copilot" || isProfileConnected("copilot")));
  if (!engines.length) return { ok: false, status: 400, error: "None of these engines can run now. An admin switches engines on in Settings." };
  if (input.repeat && !input.reason) return { ok: false, status: 400, error: "Say why the same questions should be asked again" };

  const total = (getRawDb().prepare("SELECT COUNT(*) AS n FROM prompts WHERE brand_id = ? AND active = 1").get(brand.id) as { n: number }).n;
  if (!total) return { ok: false, status: 400, error: "This client has no active questions yet." };
  const wanted: Record<string, string[]> =
    input.scope === "gaps" ? unansweredPromptIdsByEngine(brand.id, engines, input.promptLimit) : Object.fromEntries(engines.map((e) => [e, stalestPromptIds(brand.id, input.promptLimit ?? total, e)]));
  if (!planSize(wanted)) return { ok: false, status: 409, error: "Every selected engine has already answered every active question." };

  const fresh = dropAnswered(brand.id, wanted, input.repeat ? null : new Date(Date.now() - FRESH_HOURS * 3_600_000).toISOString());
  if (!planSize(fresh.plan)) {
    return { ok: false, status: 409, error: `All of these were answered in the last ${FRESH_HOURS} hours. Use those answers, or say why they should be asked again.`, answeredRecently: fresh.dropped };
  }
  const { plan, others } = dropRequested(brand.id, fresh.plan);
  const leftOut = { answered: fresh.dropped, requested: planSize(fresh.plan) - planSize(plan) };
  if (!planSize(plan)) {
    const request = supportRequest(others[0].id, actor.name)!;
    noteDetail("Audit: joined an earlier request");
    return { ok: true, body: { success: true, queued: request.status !== "open", merged: true, request, leftOut } };
  }
  const payload: AuditPayload = { plan, total: planSize(plan), answered: 0, repeat: Boolean(input.repeat) };
  const approved = can(actor, "crawl.run");
  noteDetail(`Audit: ${payload.total} questions`);
  const full = tooMany(actor, brand.id);
  if (full) return full;
  const request = createRequest({ brandId: brand.id, kind: "audit", payload, reason: input.reason, createdBy: actor.email, createdName: actor.name, approved });
  return { ok: true, body: { success: true, queued: approved, merged: false, request, leftOut } };
}

const norm = (q: string) => q.trim().replace(/\s+/g, " ").toLowerCase();

/** Suggested questions, without those already tracked or already suggested. */
export function suggestQuestions(actor: Actor, brand: BrandRecord, prompts: string[], intent: string | undefined, reason?: string): RequestResult {
  const tracked = new Set(trackedQuestions(brand.id).map(norm));
  const open = listRequests({ brandId: brand.id, kind: "questions", statuses: ["open"], limit: 1000 }) as TeamRequest<QuestionsPayload>[];
  const seen = new Set<string>();
  let already = 0;
  let requested = 0;
  let earlier: TeamRequest | undefined;
  const fresh = prompts.filter((q) => {
    const key = norm(q);
    if (seen.has(key)) return false;
    seen.add(key);
    if (tracked.has(key)) return already++, false;
    const same = open.find((r) => r.payload.prompts.some((p) => norm(p) === key));
    if (same) return requested++, (earlier ??= same), false;
    return true;
  });
  const leftOut = { answered: already, requested };
  noteDetail(`Questions: ${fresh.length}`);
  if (!fresh.length) {
    if (!earlier) return { ok: false, status: 409, error: prompts.length === 1 ? "That question is already tracked." : "All of these questions are already tracked." };
    return { ok: true, body: { success: true, queued: false, merged: true, request: supportRequest(earlier.id, actor.name)!, leftOut } };
  }
  const full = tooMany(actor, brand.id);
  if (full) return full;
  const request = createRequest({ brandId: brand.id, kind: "questions", payload: { prompts: fresh, intent }, reason, createdBy: actor.email, createdName: actor.name });
  return { ok: true, body: { success: true, queued: false, merged: false, request, leftOut } };
}

export function suggestCompetitor(actor: Actor, brand: BrandRecord, c: CompetitorPayload, reason?: string): RequestResult {
  const problem = competitorProblem(brand, c.domain);
  if (problem) return { ok: false, ...problem };
  noteDetail(`Competitor: ${c.name}`);
  const leftOut = { answered: 0, requested: 0 };
  const same = (listRequests({ brandId: brand.id, kind: "competitor", statuses: ["open"], limit: 1000 }) as TeamRequest<CompetitorPayload>[]).find((r) => r.payload.domain === c.domain);
  if (same) return { ok: true, body: { success: true, queued: false, merged: true, request: supportRequest(same.id, actor.name)!, leftOut } };
  const full = tooMany(actor, brand.id);
  if (full) return full;
  const request = createRequest({ brandId: brand.id, kind: "competitor", payload: c, reason, createdBy: actor.email, createdName: actor.name });
  return { ok: true, body: { success: true, queued: false, merged: false, request, leftOut } };
}

/** Open requests one person can have per client: enough for real work, and the list stays readable. */
const MAX_OPEN = 30;
function tooMany(actor: Actor, brandId: string): RequestResult | null {
  const open = listRequests({ brandId, statuses: ["open"], limit: 1000 }).filter((r) => r.createdBy === actor.email).length;
  return open >= MAX_OPEN ? { ok: false, status: 429, error: `You have ${open} open requests. Wait until some are decided, or cancel one.` } : null;
}

/** Audits need someone who may run them; the rest someone who may change what is tracked. */
export const mayDecide = (actor: Actor | null, r: Pick<TeamRequest, "kind">): boolean => can(actor, r.kind === "audit" ? "crawl.run" : "tracking.manage");

/** How many requests wait for this person's decision. */
export const waitingFor = (actor: Actor, brandId: string): number => listRequests({ brandId, statuses: ["open"], limit: 500 }).filter((r) => mayDecide(actor, r)).length;

/** Paid answers and searches so far, against the limits set in Settings. */
export const serpApiMonthLimit = (): number => Math.max(0, Number(getSettings<{ serpapiMonthlyLimit?: number }>("crawler_settings", {}).serpapiMonthlyLimit) || 0);
