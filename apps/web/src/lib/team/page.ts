import { cache } from "react";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import type { Permission } from "@prismgeo/core";
import { can, resolveActor, type Actor } from "./actor";

/** The person opening this page (checked once per request); null when nobody allowed is signed in. */
export const pageActor = cache(async (): Promise<Actor | null> => resolveActor(new Headers(await headers())));

/**
 * First line of every page. The layout cannot do this: Next.js renders a page's data separately
 * from its layout, so a page guarded only by the layout would still send its contents.
 */
export async function requirePage(permission: Permission): Promise<Actor> {
  const actor = await pageActor();
  if (!can(actor, permission)) redirect("/no-access");
  return actor!;
}
