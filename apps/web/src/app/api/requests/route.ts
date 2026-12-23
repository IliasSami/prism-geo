import { NextResponse } from "next/server";
import { z } from "zod";
import { getRequest, moveRequest, recordActivity, supportRequest, type CompetitorPayload, type QuestionsPayload, type TeamRequest } from "@prismgeo/db";
import { stopTeamAudit } from "@prismgeo/crawler";
import { addressesOf, can, currentActor, noteDetail } from "../../../lib/team/actor";
import { findBrand, resolveBrand } from "../_lib/brand";
import { crawlStartSchema } from "../_lib/crawl";
import { jsonError, parseBody, route } from "../_lib/http";
import { mayDecide, requestAudit, suggestCompetitor, suggestQuestions } from "../_lib/requests";
import { addCompetitor, addPrompts, competitorProblem } from "../_lib/tracking";
import { brandIdSchema, domainSchema, idSchema, intentSchema, nameSchema, promptListSchema } from "../_lib/validate";

export const dynamic = "force-dynamic";

const reasonSchema = z.string({ error: "The reason must be text" }).trim().max(500, "Keep the reason under 500 characters").transform((s) => s || undefined).optional();
const createSchema = z.discriminatedUnion(
  "kind",
  [
    crawlStartSchema.omit({ sampleSize: true }).extend({ kind: z.literal("audit"), repeat: z.boolean().optional(), reason: reasonSchema }),
    z.strictObject({ kind: z.literal("questions"), brandId: brandIdSchema, prompts: promptListSchema, intent: intentSchema.optional(), reason: reasonSchema }),
    z.strictObject({ kind: z.literal("competitor"), brandId: brandIdSchema, name: nameSchema("competitor name"), domain: domainSchema, reason: reasonSchema }),
  ],
  { error: 'kind must be "audit", "questions" or "competitor"' }
);
const patchSchema = z.strictObject({
  id: idSchema("Request id"),
  action: z.enum(["approve", "decline", "cancel", "support"], { error: "Choose approve, decline, cancel or support" }),
  note: reasonSchema,
});

/** Asks for an audit, or suggests questions or a competitor. The same request twice becomes one. */
export const POST = route("requests POST", async (request: Request) => {
  const parsed = await parseBody(request, createSchema);
  if (!parsed.ok) return parsed.response;
  const actor = currentActor()!;
  const d = parsed.data;
  if (d.kind === "audit" && !can(actor, "crawl.request")) return jsonError("Your role does not allow this. Ask an admin if you need it.", 403);
  const resolved = resolveBrand(request, d.brandId);
  if (!resolved.ok) return resolved.response;
  const result =
    d.kind === "audit"
      ? requestAudit(actor, resolved.brand, d)
      : d.kind === "questions"
        ? suggestQuestions(actor, resolved.brand, d.prompts.map((p) => p.queryText), d.intent, d.reason)
        : suggestCompetitor(actor, resolved.brand, { name: d.name, domain: d.domain }, d.reason);
  if (!result.ok) return jsonError(result.error, result.status, result.answeredRecently ? { answeredRecently: result.answeredRecently } : {});
  return NextResponse.json(result.body);
});

const TAKEN = "Someone else already decided this. Reload the page.";

export const PATCH = route("requests PATCH", async (request: Request) => {
  const parsed = await parseBody(request, patchSchema);
  if (!parsed.ok) return parsed.response;
  const { id, action, note } = parsed.data;
  const actor = currentActor()!;
  const r = getRequest(id);
  const brand = r && findBrand(r.brandId);
  if (!r || !brand) return jsonError("That request no longer exists. Reload the page.", 404);
  const resolved = resolveBrand(request, brand.id);
  if (!resolved.ok) return resolved.response;
  noteDetail(`${action}: ${r.kind} from ${r.createdName}`);

  if (action === "support") {
    if (r.status !== "open") return jsonError(TAKEN, 409);
    return NextResponse.json({ success: true, request: supportRequest(id, actor.name) });
  }
  if (action === "cancel") {
    if (!addressesOf(actor).includes(r.createdBy) && !mayDecide(actor, r)) return jsonError("Only the person who asked, or someone who may decide it, can cancel this.", 403);
    const moved = moveRequest(id, ["open", "queued", "running"], { status: "cancelled", note: note ?? `Cancelled by ${actor.name}` });
    if (!moved) return jsonError(TAKEN, 409);
    if (r.status === "running") stopTeamAudit(r.batchId);
    return NextResponse.json({ success: true, request: moved });
  }

  if (!mayDecide(actor, r)) return jsonError("Your role does not allow this. Ask an admin if you need it.", 403);
  if (action === "decline") {
    const moved = moveRequest(id, ["open"], { status: "declined", decidedBy: actor.name, note });
    return moved ? NextResponse.json({ success: true, request: moved }) : jsonError(TAKEN, 409);
  }
  // Claimed first, so two people approving at once cannot add the same thing twice
  const moved = moveRequest(id, ["open"], { status: r.kind === "audit" ? "queued" : "done", decidedBy: actor.name, note });
  if (!moved) return jsonError(TAKEN, 409);
  if (r.kind !== "audit") {
    const reopen = () => moveRequest(id, ["done"], { status: "open", note: null });
    try {
      const done = apply(r, brand);
      if ("error" in done) return reopen(), jsonError(done.error, done.status);
      recordActivity({ actorEmail: actor.email, actorRole: actor.role, action: r.kind === "questions" ? "Added questions" : "Added a competitor", brandId: brand.id, detail: `${done.detail}, suggested by ${r.createdName}`, status: 200 });
    } catch (err) {
      reopen();
      throw err;
    }
  }
  return NextResponse.json({ success: true, request: moved });
});

function apply(r: TeamRequest, brand: NonNullable<ReturnType<typeof findBrand>>): { detail: string } | { error: string; status: number } {
  if (r.kind === "questions") {
    const { prompts, intent } = r.payload as QuestionsPayload;
    return { detail: `${addPrompts(brand, prompts.map((queryText) => ({ queryText })), intent).added} added` };
  }
  const c = r.payload as CompetitorPayload;
  const problem = competitorProblem(brand, c.domain);
  if (problem) return problem;
  addCompetitor(brand, c);
  return { detail: c.name };
}
