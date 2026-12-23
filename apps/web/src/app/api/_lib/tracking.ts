import crypto from "node:crypto";
import { getRawDb, type BrandRecord } from "@prismgeo/db";
import { dedupePrompts, type PromptInput } from "./validate";

/** Adding tracked questions and competitors: used by their own pages and when a suggestion is approved. */

export const trackedQuestions = (brandId: string): string[] =>
  (getRawDb().prepare("SELECT query_text AS q FROM prompts WHERE brand_id = ?").all(brandId) as Array<{ q: string }>).map((r) => r.q);

export function addPrompts(brand: BrandRecord, prompts: PromptInput[], intent?: string, persona?: string): { added: number; duplicates: string[] } {
  const sqlite = getRawDb();
  const { unique, duplicates } = dedupePrompts(prompts, trackedQuestions(brand.id));
  const insert = sqlite.prepare("INSERT INTO prompts (id, brand_id, query_text, intent_type, persona_dimension, active) VALUES (?, ?, ?, ?, ?, 1)");
  sqlite.exec("BEGIN IMMEDIATE");
  try {
    for (const p of unique) insert.run(`prm-${crypto.randomBytes(6).toString("hex")}`, brand.id, p.queryText, p.intentType ?? intent ?? "category", p.personaDimension ?? persona ?? "buyer");
    sqlite.exec("COMMIT");
  } catch (err) {
    sqlite.exec("ROLLBACK");
    throw err;
  }
  return { added: unique.length, duplicates };
}

export const competitorTracked = (brandId: string, domain: string, exceptId?: string): boolean =>
  Boolean(getRawDb().prepare("SELECT 1 FROM competitors WHERE brand_id = ? AND lower(domain) = ? AND id IS NOT ?").get(brandId, domain, exceptId ?? null));

/** Why this domain cannot be added as a competitor, or null. */
export function competitorProblem(brand: BrandRecord, domain: string, exceptId?: string): { error: string; status: number } | null {
  if (domain === brand.domain) return { error: `${domain} is ${brand.name}'s own domain, not a competitor`, status: 400 };
  return competitorTracked(brand.id, domain, exceptId) ? { error: `${domain} is already tracked`, status: 409 } : null;
}

export function addCompetitor(brand: BrandRecord, c: { name: string; domain: string; aliases?: string[] }): string {
  const id = `cmp-${crypto.randomBytes(6).toString("hex")}`;
  getRawDb().prepare("INSERT INTO competitors (id, brand_id, name, domain, aliases_json) VALUES (?, ?, ?, ?, ?)").run(id, brand.id, c.name, c.domain, JSON.stringify(c.aliases ?? []));
  return id;
}

/** Shown when a change was based on values someone else changed in the meantime. */
export const CHANGED_MEANWHILE = "Someone else changed this in the meantime. Reload the page to see the current version, then try again.";
