import { AsyncLocalStorage } from "node:async_hooks";
import { getMemberByEmail, touchMember } from "@prismgeo/db";
import { isRole, roleCan, PERMISSION_IDS, type Permission, type Role } from "@prismgeo/core";
import { GATEWAY_HEADER, accessConfig, adminEmails, isCompanyEmail, isLocalRequest, verifiedEmail } from "./access";

/** Who a request is from. Every page, API route and MCP call is decided from this. */
export interface Actor {
  /** "owner": this computer (or a single-user install); "member": a person on the team list. */
  kind: "owner" | "member";
  email: string;
  name: string;
  /** The role in force; differs from realRole only while an admin previews another role. */
  role: Role;
  realRole: Role;
  /** Clients the person may see; null = all. Admins always see all. */
  brandIds: string[] | null;
}

export const PREVIEW_COOKIE = "prism_preview_role";

export const can = (actor: Actor | null, permission: Permission): boolean => Boolean(actor) && roleCan(actor!.role, permission);
export const permissionsOf = (actor: Actor | null): Permission[] => PERMISSION_IDS.filter((p) => can(actor, p));

function readCookie(header: string | null, name: string): string | undefined {
  return header?.split(";").map((p) => p.trim()).find((p) => p.startsWith(`${name}=`))?.slice(name.length + 1);
}

/** Admins can look at the app as another role. It only ever takes rights away. */
function withPreview(actor: Actor, headers: Headers): Actor {
  if (actor.realRole !== "admin") return actor;
  const wanted = readCookie(headers.get("cookie"), PREVIEW_COOKIE);
  return isRole(wanted) ? { ...actor, role: wanted } : actor;
}

/** The addresses a person's tasks may be under: on this computer that is also the listed admins. */
export const addressesOf = (actor: Actor): string[] => (actor.kind === "owner" ? [actor.email, ...adminEmails()] : [actor.email]);

const OWNER: Actor = { kind: "owner", email: "this computer", name: "This computer", role: "admin", realRole: "admin", brandIds: null };

/** The person behind a request, or null when nobody allowed is signed in. */
export async function resolveActor(headers: Headers): Promise<Actor | null> {
  const config = accessConfig();
  // The team address is in use but its login is not configured here: closed, never open to everyone
  if (!config.enabled && headers.has(GATEWAY_HEADER)) return null;
  // No login configured: the single-user app as it always was
  if (!config.enabled || isLocalRequest(headers)) return withPreview(OWNER, headers);

  const email = await verifiedEmail(headers, config);
  if (!email) return null;
  // Checked here too, so a login policy that lets in too many people still opens nothing
  if (!isCompanyEmail(email)) return null;
  // Read on every request, so removing or changing a person takes effect at once
  const m = getMemberByEmail(email);
  if (adminEmails().includes(email)) {
    if (m) touchMember(m);
    return withPreview({ kind: "member", email, name: m?.name ?? "Admin", role: "admin", realRole: "admin", brandIds: null }, headers);
  }
  if (!m || !m.active || !isRole(m.role)) return null;
  touchMember(m);
  // A guest without a client list sees no client, never all of them
  const brandIds = m.role === "admin" ? null : m.role === "client_guest" ? (m.brandIds ?? []) : m.brandIds;
  return withPreview({ kind: "member", email, name: m.name, role: m.role, realRole: m.role, brandIds }, headers);
}

export interface RequestStore {
  actor: Actor;
  /** The client the request acted on, for the activity log. */
  brandId: string | null;
  /** What exactly was changed, when the action name alone does not say. Never secrets. */
  detail?: string;
}

// On globalThis: Next.js evaluates this module once per route bundle, and they must share one store
const g = globalThis as typeof globalThis & { __prismActorStore?: AsyncLocalStorage<RequestStore> };
const storage = (g.__prismActorStore ??= new AsyncLocalStorage<RequestStore>());

export function runAs<T>(store: RequestStore, fn: () => T): T {
  return storage.run(store, fn);
}
/** The actor of the API request being handled; undefined outside one (scheduler, CLI). */
export const currentActor = (): Actor | undefined => storage.getStore()?.actor;

export function noteBrand(brandId: string): void {
  const store = storage.getStore();
  if (store) store.brandId = brandId;
}

export function noteDetail(detail: string): void {
  const store = storage.getStore();
  if (store) store.detail = detail;
}

export const maySeeBrand = (actor: Actor | null | undefined, brandId: string): boolean => !actor?.brandIds || actor.brandIds.includes(brandId);
