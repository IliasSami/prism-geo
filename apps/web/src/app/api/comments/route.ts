import { NextResponse } from "next/server";
import { z } from "zod";
import { addComment, deleteComment, getComment, listComments, listTasks } from "@prismgeo/db";
import { addressesOf, can, currentActor } from "../../../lib/team/actor";
import { findBrand, resolveBrand } from "../_lib/brand";
import { jsonError, parseBody, route } from "../_lib/http";
import { nameOf, ownAddress, peopleFor } from "../_lib/people";
import { resolveTarget, targetSchema } from "../_lib/targets";
import { brandIdSchema, idSchema } from "../_lib/validate";

export const dynamic = "force-dynamic";

const createSchema = z.strictObject({
  brandId: brandIdSchema,
  target: targetSchema,
  body: z.string({ error: "Write a comment first" }).trim().min(1, "Write a comment first").max(4000, "Keep a comment under 4,000 characters"),
});
const deleteSchema = z.strictObject({ id: idSchema("Comment id") });
const GONE = "That item no longer exists for this client. Reload the page.";

/** The discussion of one thing: ?kind=&id= : its comments, its tasks, and who can take one. */
export const GET = route("comments GET", async (request: Request) => {
  const params = new URL(request.url).searchParams;
  const parsed = targetSchema.safeParse({ kind: params.get("kind"), id: params.get("id") });
  if (!parsed.success) return jsonError("Say which item with ?kind= and ?id=", 400);
  const resolved = resolveBrand(request, params.get("brandId"));
  if (!resolved.ok) return resolved.response;
  const actor = currentActor()!;
  const target = resolveTarget(actor, resolved.brand, parsed.data);
  if (!target) return jsonError(GONE, 404);
  const people = peopleFor(resolved.brand.id);
  const mine = addressesOf(actor);
  const anyone = can(actor, "team.manage");
  return NextResponse.json({
    comments: listComments(resolved.brand.id, target).map((c) => ({ id: c.id, body: c.body, author: c.authorName, createdAt: c.createdAt, canDelete: anyone || mine.includes(c.authorEmail) })),
    tasks: listTasks(resolved.brand.id, target).map((t) => ({ ...t, ownerName: nameOf(t.ownerEmail) })),
    people: people.map(({ email, name }) => ({ email, name })),
    me: ownAddress(actor, people),
  });
});

export const POST = route("comments POST", async (request: Request) => {
  const parsed = await parseBody(request, createSchema);
  if (!parsed.ok) return parsed.response;
  const resolved = resolveBrand(request, parsed.data.brandId);
  if (!resolved.ok) return resolved.response;
  const actor = currentActor()!;
  const target = resolveTarget(actor, resolved.brand, parsed.data.target);
  if (!target) return jsonError(GONE, 404);
  const c = addComment({ brandId: resolved.brand.id, target, body: parsed.data.body, authorEmail: actor.email, authorName: actor.name });
  return NextResponse.json({ success: true, id: c.id });
});

export const DELETE = route("comments DELETE", async (request: Request) => {
  const parsed = await parseBody(request, deleteSchema);
  if (!parsed.ok) return parsed.response;
  const actor = currentActor()!;
  const c = getComment(parsed.data.id);
  if (!c || !findBrand(c.brandId)) return jsonError("That comment no longer exists. Reload the page.", 404);
  if (!addressesOf(actor).includes(c.authorEmail) && !can(actor, "team.manage")) return jsonError("Only the person who wrote it, or an admin, can delete a comment.", 403);
  deleteComment(c.id);
  return NextResponse.json({ success: true });
});
