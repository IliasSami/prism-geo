import { NextResponse } from "next/server";
import { z } from "zod";
import { deleteFrozenReport, freezeReport, getFrozenReport } from "@prismgeo/db";
import { currentActor, noteBrand, noteDetail } from "../../../lib/team/actor";
import { reportMarkdown } from "../../../lib/report";
import { findBrand, resolveBrand } from "../_lib/brand";
import { jsonError, parseBody, route } from "../_lib/http";
import { brandIdSchema, idSchema } from "../_lib/validate";

export const dynamic = "force-dynamic";

const createSchema = z.strictObject({
  brandId: brandIdSchema,
  title: z.string({ error: "Give the report a title" }).trim().min(3, "Give the report a title").max(120, "Keep the title under 120 characters"),
});
const deleteSchema = z.strictObject({ id: idSchema("Report id") });
const GONE = "That report no longer exists. Reload the page.";

/** One frozen report as a Markdown file: ?id= */
export const GET = route("reports GET", async (request: Request) => {
  const r = getFrozenReport(new URL(request.url).searchParams.get("id") || "");
  if (!r || !findBrand(r.brandId)) return jsonError(GONE, 404);
  const name = r.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "report";
  return new NextResponse(r.markdown, { headers: { "Content-Type": "text/markdown; charset=utf-8", "Content-Disposition": `attachment; filename="${name}-${r.createdAt.slice(0, 10)}.md"` } });
});

/** Keeps today's summary report exactly as it is now. */
export const POST = route("reports POST", async (request: Request) => {
  const parsed = await parseBody(request, createSchema);
  if (!parsed.ok) return parsed.response;
  const resolved = resolveBrand(request, parsed.data.brandId);
  if (!resolved.ok) return resolved.response;
  const { markdown, answers } = reportMarkdown(resolved.brand);
  if (!answers) return jsonError("There are no answers to report on yet.", 409);
  noteDetail(parsed.data.title);
  const actor = currentActor()!;
  return NextResponse.json({ success: true, report: freezeReport({ brandId: resolved.brand.id, title: parsed.data.title, markdown, answers, createdBy: actor.email, createdName: actor.name }) });
});

export const DELETE = route("reports DELETE", async (request: Request) => {
  const parsed = await parseBody(request, deleteSchema);
  if (!parsed.ok) return parsed.response;
  const r = getFrozenReport(parsed.data.id);
  if (!r || !findBrand(r.brandId)) return jsonError(GONE, 404);
  noteBrand(r.brandId);
  noteDetail(r.title);
  deleteFrozenReport(r.id);
  return NextResponse.json({ success: true });
});
