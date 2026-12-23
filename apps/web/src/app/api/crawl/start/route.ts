import { NextResponse } from "next/server";
import { currentActor } from "../../../../lib/team/actor";
import { jsonError, parseBody, route } from "../../_lib/http";
import { resolveBrand } from "../../_lib/brand";
import { requestAudit } from "../../_lib/requests";
import { crawlStartSchema, startCrawl } from "../../_lib/crawl";

export const dynamic = "force-dynamic";

/**
 * Starts an audit: { brandId?, engines?, sampleSize?, promptLimit? }. Without engines, the engines
 * enabled in Settings run; without sampleSize, the saved default is used. Unknown engines and
 * out-of-range numbers are refused with 400; 409 while an audit runs for the same client.
 * From a team member it is not started but put in the team's queue (202).
 */
export const POST = route("crawl/start", async (request: Request) => {
  const parsed = await parseBody(request, crawlStartSchema);
  if (!parsed.ok) return parsed.response;
  const resolved = resolveBrand(request, parsed.data.brandId);
  if (!resolved.ok) return resolved.response;
  // Audits from the team wait their turn, so none runs next to the daily one or spends its share
  const actor = currentActor();
  if (actor?.kind === "member") {
    const asked = requestAudit(actor, resolved.brand, parsed.data);
    return asked.ok ? NextResponse.json(asked.body, { status: 202 }) : jsonError(asked.error, asked.status);
  }
  const result = startCrawl(resolved.brand, parsed.data);
  return NextResponse.json(result.body, { status: result.ok ? 200 : result.status });
});
