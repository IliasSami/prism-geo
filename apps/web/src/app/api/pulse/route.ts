import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { getRawDb, listTasks, teamWorkVersion } from "@prismgeo/db";
import { addressesOf, can, currentActor } from "../../../lib/team/actor";
import { resolveBrand } from "../_lib/brand";
import { route } from "../_lib/http";
import { waitingFor } from "../_lib/requests";
import { maySeeTarget } from "../_lib/targets";

export const dynamic = "force-dynamic";

/**
 * A small answer open pages ask for every few seconds. `v` changes when there is something new to
 * show: an audit started or finished, tracking changed, or the team's work changed. Single answers
 * of a running audit do not change it, so pages are not recalculated all day long.
 */
export const GET = route("pulse", async (request: Request) => {
  const resolved = resolveBrand(request, new URL(request.url).searchParams.get("brandId"));
  if (!resolved.ok) return resolved.response;
  const { id } = resolved.brand;
  const actor = currentActor()!;
  const data = getRawDb()
    .prepare(
      `SELECT COALESCE((SELECT id || status FROM crawl_batches WHERE brand_id = ? ORDER BY created_at DESC, id LIMIT 1), '') || '|' ||
              COALESCE((SELECT group_concat(id || active || query_text || intent_type, '|') FROM prompts WHERE brand_id = ?), '') || '|' ||
              COALESCE((SELECT group_concat(id || active || name || domain, '|') FROM competitors WHERE brand_id = ?), '') AS v`
    )
    .get(id, id, id) as { v: string };
  const collab = can(actor, "collab");
  const mine = addressesOf(actor);
  return NextResponse.json({
    v: `${createHash("sha256").update(data.v).digest("base64url").slice(0, 16)}${collab ? `|${teamWorkVersion(id)}` : ""}`,
    decisions: collab ? waitingFor(actor, id) : 0,
    tasks: collab ? listTasks(id).filter((t) => t.status !== "done" && t.ownerEmail && mine.includes(t.ownerEmail) && maySeeTarget(actor, t.target)).length : 0,
  });
});
