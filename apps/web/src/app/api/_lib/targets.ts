import { z } from "zod";
import { getRawDb, TARGET_KINDS, type BrandRecord, type Target } from "@prismgeo/db";
import { can, type Actor } from "../../../lib/team/actor";

export const targetSchema = z.strictObject({
  kind: z.enum(TARGET_KINDS, { error: "Unknown kind of item" }),
  id: z.string({ error: "Item id is required" }).trim().min(1).max(300),
});

/** The thing a comment or task is about, checked to exist for this client; null when it does not. */
export function resolveTarget(actor: Actor, brand: BrandRecord, t: z.output<typeof targetSchema>): Target | null {
  const db = getRawDb();
  if (t.kind === "client") return { kind: "client", id: brand.id, label: brand.name };
  if (t.kind === "question") {
    const row = db.prepare("SELECT query_text AS label FROM prompts WHERE id = ? AND brand_id = ?").get(t.id, brand.id) as { label: string } | undefined;
    return row ? { ...t, label: row.label } : null;
  }
  if (t.kind === "answer") {
    if (!can(actor, "view.answers")) return null;
    const row = db.prepare("SELECT p.query_text AS label FROM prompt_runs r JOIN prompts p ON p.id = r.prompt_id WHERE r.id = ? AND r.brand_id = ?").get(t.id, brand.id) as { label: string } | undefined;
    return row ? { ...t, label: row.label } : null;
  }
  const domain = t.id.toLowerCase();
  return db.prepare("SELECT 1 FROM citations WHERE brand_id = ? AND domain = ? LIMIT 1").get(brand.id, domain) ? { kind: "source", id: domain, label: domain } : null;
}

/** Comments and tasks on answers are only for people who may read answers. */
export const maySeeTarget = (actor: Actor, target: Pick<Target, "kind">): boolean => target.kind !== "answer" || can(actor, "view.answers");
