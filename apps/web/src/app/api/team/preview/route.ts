import { NextResponse } from "next/server";
import { z } from "zod";
import { ROLE_IDS } from "@prismgeo/core";
import { PREVIEW_COOKIE } from "../../../../lib/team/actor";
import { parseBody, route } from "../../_lib/http";

export const dynamic = "force-dynamic";

const schema = z.strictObject({ role: z.enum(ROLE_IDS, { error: "Choose a role from the list" }).nullable() });

/** { role }: shows an admin the app as that role, in this browser only. { role: null } ends it. */
export const POST = route("team/preview", async (request: Request) => {
  const parsed = await parseBody(request, schema);
  if (!parsed.ok) return parsed.response;
  const response = NextResponse.json({ success: true });
  const { role } = parsed.data;
  if (role && role !== "admin") response.cookies.set(PREVIEW_COOKIE, role, { path: "/", sameSite: "lax", httpOnly: true });
  else response.cookies.delete(PREVIEW_COOKIE);
  return response;
});
