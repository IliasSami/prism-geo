import { NextResponse } from "next/server";
import { z } from "zod";
import { addMember, getAllBrands, getMember, getMemberByEmail, listActivity, listMembers, removeMember, updateMember } from "@prismgeo/db";
import { ROLE_IDS, ROLES } from "@prismgeo/core";
import { accessConfig, companyDomains, isCompanyEmail } from "../../../../lib/team/access";
import { currentActor, noteDetail } from "../../../../lib/team/actor";
import { jsonError, parseBody, route } from "../../_lib/http";
import { idSchema, nameSchema } from "../../_lib/validate";

export const dynamic = "force-dynamic";

const roleSchema = z.enum(ROLE_IDS, { error: "Choose a role from the list" });
/** null = every client, including ones added later. */
const brandIdsSchema = z.array(z.string().min(1).max(100)).max(500).nullable();

const createSchema = z.strictObject({
  email: z.string({ error: "Enter an e-mail address" }).trim().toLowerCase().max(254).pipe(z.email("Enter an e-mail address like name@example.com")),
  name: nameSchema("name"),
  role: roleSchema,
  brandIds: brandIdsSchema.default(null),
});
const patchSchema = z.strictObject({
  id: idSchema("Person id"),
  name: nameSchema("name").optional(),
  role: roleSchema.optional(),
  brandIds: brandIdsSchema.optional(),
  active: z.boolean({ error: "active must be true or false" }).optional(),
});
const deleteSchema = z.strictObject({ id: idSchema("Person id") });

/** Why a role and client list do not go together, or null. */
function clientsProblem(role: string, brandIds: string[] | null): string | null {
  if (role === "client_guest" && !brandIds?.length) return "Choose at least one client for a client guest";
  if (role !== "admin" && brandIds && brandIds.length === 0) return "Choose at least one client, or give access to all clients";
  const known = new Set(getAllBrands().map((b) => b.id));
  return brandIds?.some((id) => !known.has(id)) ? "One of the chosen clients no longer exists. Reload the page." : null;
}

/** Why an address cannot be on the team, or null. Without team login or named domains there is no rule yet. */
function addressProblem(email: string): string | null {
  const domains = companyDomains();
  if (!domains.length && !accessConfig().enabled) return null;
  if (!domains.length) return "Set your company domain first (PRISMGEO_TEAM_DOMAINS in .env), then restart PrismGEO";
  return isCompanyEmail(email) ? null : `Use a company address ending in ${domains.map((d) => `@${d}`).join(" or ")}. Other addresses cannot sign in.`;
}

const isSelf = (email: string) => currentActor()?.kind === "member" && currentActor()?.email === email;
const SELF = "You cannot change your own access. Ask another admin, or do it on the computer PrismGEO runs on.";

export const GET = route("team/members GET", async () => {
  return NextResponse.json({
    members: listMembers().map((m) => ({ ...m, outsideCompany: Boolean(addressProblem(m.email)) })),
    domains: companyDomains(),
    activity: listActivity(100),
    clients: getAllBrands().map((b) => ({ id: b.id, name: b.name })),
  });
});

export const POST = route("team/members POST", async (request: Request) => {
  const parsed = await parseBody(request, createSchema);
  if (!parsed.ok) return parsed.response;
  const { email, name, role, brandIds } = parsed.data;
  noteDetail(`${email}: ${ROLES[role].label}`);
  const wrongAddress = addressProblem(email);
  if (wrongAddress) return jsonError(wrongAddress, 400);
  if (getMemberByEmail(email)) return jsonError(`${email} is already on the list`, 409);
  const problem = clientsProblem(role, brandIds);
  if (problem) return jsonError(problem, 400);
  return NextResponse.json({ success: true, member: addMember({ email, name, role, brandIds: role === "admin" ? null : brandIds }) });
});

export const PATCH = route("team/members PATCH", async (request: Request) => {
  const parsed = await parseBody(request, patchSchema);
  if (!parsed.ok) return parsed.response;
  const { id, ...patch } = parsed.data;
  const current = getMember(id);
  if (!current) return jsonError("That person is no longer on the list. Reload the page.", 404);
  if (isSelf(current.email)) return jsonError(SELF, 409);
  const wrongAddress = patch.active === true ? addressProblem(current.email) : null;
  if (wrongAddress) return jsonError(wrongAddress, 400);
  const role = patch.role ?? current.role;
  const changes = [
    patch.role && patch.role !== current.role && ROLES[patch.role].label,
    patch.brandIds !== undefined && (patch.brandIds ? `${patch.brandIds.length} client(s)` : "all clients"),
    patch.active !== undefined && (patch.active ? "switched on" : "switched off"),
  ].filter(Boolean);
  noteDetail(`${current.email}: ${changes.join(", ") || "name"}`);
  const brandIds = role === "admin" ? null : patch.brandIds === undefined ? current.brandIds : patch.brandIds;
  const problem = clientsProblem(role, brandIds);
  // Switching someone off must always work, also when their client was deleted meanwhile
  if (problem && patch.active !== false) return jsonError(problem, 400);
  return NextResponse.json({ success: true, member: updateMember(id, { ...patch, brandIds }) });
});

export const DELETE = route("team/members DELETE", async (request: Request) => {
  const parsed = await parseBody(request, deleteSchema);
  if (!parsed.ok) return parsed.response;
  const current = getMember(parsed.data.id);
  if (!current) return jsonError("That person is no longer on the list. Reload the page.", 404);
  noteDetail(current.email);
  if (isSelf(current.email)) return jsonError(SELF, 409);
  removeMember(current.id);
  return NextResponse.json({ success: true });
});
