import { NextResponse } from "next/server";
import { z } from "zod";
import { addTask, deleteTask, findTwinTask, getTask, TASK_STATUSES, updateTask, type TeamTask } from "@prismgeo/db";
import { addressesOf, can, currentActor, noteBrand, noteDetail } from "../../../lib/team/actor";
import { findBrand, resolveBrand } from "../_lib/brand";
import { jsonError, parseBody, route } from "../_lib/http";
import { nameOf, peopleFor } from "../_lib/people";
import { maySeeTarget, resolveTarget, targetSchema } from "../_lib/targets";
import { CHANGED_MEANWHILE } from "../_lib/tracking";
import { brandIdSchema, idSchema } from "../_lib/validate";

export const dynamic = "force-dynamic";

const title = z.string({ error: "Say what has to be done" }).trim().transform((t) => t.replace(/\s+/g, " ")).pipe(z.string().min(3, "Say what has to be done").max(200, "Keep a task under 200 characters"));
const owner = z.string().trim().toLowerCase().max(254).nullable();
const due = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Give the date as YYYY-MM-DD")
  .refine((d) => !Number.isNaN(Date.parse(d)) && new Date(d).toISOString().startsWith(d), "That date does not exist")
  .nullable();
const createSchema = z.strictObject({ brandId: brandIdSchema, target: targetSchema.optional(), title, ownerEmail: owner.default(null), due: due.default(null) });
const patchSchema = z.strictObject({
  id: idSchema("Task id"),
  version: z.number({ error: "version is required" }).int(),
  title: title.optional(),
  status: z.enum(TASK_STATUSES, { error: "Choose open, doing or done" }).optional(),
  ownerEmail: owner.optional(),
  due: due.optional(),
});
const deleteSchema = z.strictObject({ id: idSchema("Task id") });

const twin = (t: TeamTask) => `This task already exists${t.ownerEmail ? ` and ${nameOf(t.ownerEmail)} has it` : ""}.`;
const NOT_ON_TEAM = "That person cannot work on this client. Choose someone from the list.";

export const POST = route("tasks POST", async (request: Request) => {
  const parsed = await parseBody(request, createSchema);
  if (!parsed.ok) return parsed.response;
  const d = parsed.data;
  const resolved = resolveBrand(request, d.brandId);
  if (!resolved.ok) return resolved.response;
  const { brand } = resolved;
  const actor = currentActor()!;
  const target = resolveTarget(actor, brand, d.target ?? { kind: "client", id: brand.id });
  if (!target) return jsonError("That item no longer exists for this client. Reload the page.", 404);
  if (d.ownerEmail && !peopleFor(brand.id).some((p) => p.email === d.ownerEmail)) return jsonError(NOT_ON_TEAM, 400);
  noteDetail(d.title);
  const same = findTwinTask(brand.id, target, d.title);
  if (same) return jsonError(twin(same), 409);
  return NextResponse.json({ success: true, task: addTask({ brandId: brand.id, target, title: d.title, ownerEmail: d.ownerEmail, due: d.due, createdBy: actor.email }) });
});

/** The task, when it exists and this person may see it. */
function visibleTask(id: string): TeamTask | null {
  const t = getTask(id);
  if (!t || !findBrand(t.brandId) || !maySeeTarget(currentActor()!, t.target)) return null;
  noteBrand(t.brandId);
  noteDetail(t.title);
  return t;
}
const GONE = "That task no longer exists. Reload the page.";

export const PATCH = route("tasks PATCH", async (request: Request) => {
  const parsed = await parseBody(request, patchSchema);
  if (!parsed.ok) return parsed.response;
  const { id, version, ...patch } = parsed.data;
  const t = visibleTask(id);
  if (!t) return jsonError(GONE, 404);
  if (t.version !== version) return jsonError(CHANGED_MEANWHILE, 409);
  if (patch.ownerEmail && patch.ownerEmail !== t.ownerEmail && !peopleFor(t.brandId).some((p) => p.email === patch.ownerEmail)) return jsonError(NOT_ON_TEAM, 400);
  // Reopening or renaming must not create a second copy of an unfinished task
  if ((patch.status ?? t.status) !== "done") {
    const same = findTwinTask(t.brandId, t.target, patch.title ?? t.title, t.id);
    if (same) return jsonError(twin(same), 409);
  }
  const saved = updateTask(id, version, patch, currentActor()!.email);
  return saved ? NextResponse.json({ success: true, task: saved }) : jsonError(CHANGED_MEANWHILE, 409);
});

export const DELETE = route("tasks DELETE", async (request: Request) => {
  const parsed = await parseBody(request, deleteSchema);
  if (!parsed.ok) return parsed.response;
  const actor = currentActor()!;
  const t = visibleTask(parsed.data.id);
  if (!t) return jsonError(GONE, 404);
  if (!addressesOf(actor).includes(t.createdBy) && !can(actor, "team.manage")) return jsonError("Only the person who made it, or an admin, can delete a task. You can mark it done instead.", 403);
  deleteTask(t.id);
  return NextResponse.json({ success: true });
});
