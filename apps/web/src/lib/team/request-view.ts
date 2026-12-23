import { LIVE_REQUEST, type AuditPayload, type CompetitorPayload, type QuestionsPayload, type TeamRequest } from "@prismgeo/db";
import type { RequestView } from "../../components/team/RequestList";
import { mayDecide } from "../../app/api/_lib/requests";
import { addressesOf, type Actor } from "./actor";

/** What a page shows of a request, and what this person may do with it. */
export function requestView(actor: Actor, r: TeamRequest): RequestView {
  const audit = r.kind === "audit" ? (r.payload as AuditPayload) : null;
  const questions = r.kind === "questions" ? (r.payload as QuestionsPayload).prompts : [];
  const competitor = r.kind === "competitor" ? (r.payload as CompetitorPayload) : null;
  const own = addressesOf(actor).includes(r.createdBy);
  const live = LIVE_REQUEST.includes(r.status);
  return {
    id: r.id,
    kind: r.kind,
    status: r.status,
    title: audit ? (audit.repeat ? "Repeat audit" : "Audit") : competitor ? `Track ${competitor.name} (${competitor.domain})` : questions.length === 1 ? "New question" : `${questions.length} new questions`,
    lines: questions,
    engines: audit ? Object.keys(audit.plan) : [],
    answered: audit?.answered ?? 0,
    total: audit?.total ?? 0,
    waiting: r.status === "queued" ? (audit?.waiting ?? "Starts within a minute if nothing else runs") : null,
    reason: r.reason,
    note: r.note,
    createdName: r.createdName,
    createdAt: r.createdAt,
    decidedBy: r.decidedBy,
    supporters: r.supporters,
    mayDecide: mayDecide(actor, r),
    mayCancel: live && (own || (r.status !== "open" && mayDecide(actor, r))),
    maySupport: r.status === "open" && !own && !mayDecide(actor, r) && !r.supporters.includes(actor.name),
  };
}
