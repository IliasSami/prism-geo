import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { createPrismMcpServer, getConnectorToken, type StartCrawlArgs } from "@prismgeo/mcp";
import crypto from "node:crypto";
import { recordActivity, type AuditPayload } from "@prismgeo/db";
import { findBrand } from "../_lib/brand";
import { requestAudit } from "../_lib/requests";
import { startCrawl } from "../_lib/crawl";
import { sameOrigin } from "../../../middleware";
import { accessConfig, isLocalRequest } from "../../../lib/team/access";
import { can, currentActor, resolveActor, runAs, type Actor } from "../../../lib/team/actor";

export const dynamic = "force-dynamic";

let warnedAboutQueryToken = false;

/**
 * Constant-time check of the connector token, sent as "Authorization: Bearer <token>" (Claude Code,
 * and claude.ai custom connectors with a request header). ?token= still works for connectors set up
 * before, with a one-time warning: a token in the URL ends up in reverse-proxy and tunnel logs.
 */
function authorized(request: Request): boolean {
  const expected = Buffer.from(getConnectorToken());
  const header = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") || "";
  const query = new URL(request.url).searchParams.get("token") || "";
  if (!header && query && !warnedAboutQueryToken) {
    warnedAboutQueryToken = true;
    console.warn(
      "[mcp] The connector token was sent in the URL (?token=). URLs are written to proxy and tunnel access logs; prefer the Authorization header where the client supports it.",
    );
  }
  const given = Buffer.from(header || query);
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

/** start_crawl from this endpoint runs in this server process, not over HTTP to PRISMGEO_URL. */
function startCrawlInProcess(args: StartCrawlArgs): unknown {
  const brand = findBrand(args.brandId);
  if (!brand) throw new Error("That client does not exist");
  const actor = currentActor();
  if (actor?.kind === "member") {
    const asked = requestAudit(actor, brand, { engines: args.engines, promptLimit: args.promptLimit });
    if (!asked.ok) throw new Error(asked.error);
    const { request, merged, leftOut } = asked.body;
    return { queued: true, merged, requestId: request.id, questions: (request.payload as AuditPayload).total, leftOut, note: "It waits for its turn: after the daily audit and within the free limits. Progress is on the Requests page." };
  }
  const result = startCrawl(brand, { engines: args.engines, sampleSize: args.sampleSize, promptLimit: args.promptLimit });
  if (!result.ok) throw new Error(result.body.error);
  return result.body;
}

const refused = (status: number, message: string) => Response.json({ jsonrpc: "2.0", error: { code: -32001, message }, id: null }, { status });

/**
 * Who is connecting. On this computer (or without team login) the connector token decides, as
 * always. Through the team address it never does: the person's own sign-in does, and Claude then
 * gets exactly that person's rights.
 */
async function identify(request: Request): Promise<{ actor: Actor } | { response: Response }> {
  const throughTeamAddress = accessConfig().enabled && !isLocalRequest(request.headers);
  if (!throughTeamAddress) {
    if (!authorized(request)) return { response: refused(401, "Missing or invalid PrismGEO connector token") };
    return { actor: { kind: "owner", email: "this computer", name: "This computer", role: "admin", realRole: "admin", brandIds: null } };
  }
  // The middleware lets this path through, so a web page must not be able to use the person's sign-in here
  if (!sameOrigin(request.headers.get("sec-fetch-site"), request.headers.get("origin"), request.headers.get("x-forwarded-host") || request.headers.get("host") || "")) return { response: refused(403, "Cross-origin requests are not allowed") };
  const actor = await resolveActor(request.headers);
  return actor ? { actor } : { response: refused(401, "Sign in with an address on the PrismGEO team list") };
}

/**
 * PrismGEO's MCP endpoint (Streamable HTTP, stateless) for Claude Code and claude.ai custom
 * connectors. Each request gets its own server instance, so no session state is kept here.
 */
export async function POST(request: Request) {
  const who = await identify(request);
  if ("response" in who) return who.response;
  const { actor } = who;
  return runAs({ actor, brandId: null }, async () => {
    const server = createPrismMcpServer({
      startCrawl: startCrawlInProcess,
      access: { can: (p) => can(actor, p), brandIds: actor.brandIds },
      onChange: (tool, brandId, ok) => {
        try {
          recordActivity({ actorEmail: actor.email, actorRole: actor.role, action: "Used Claude", brandId, detail: tool, status: ok ? 200 : 400 });
        } catch (err) {
          console.error("[team] Could not write the activity log:", err);
        }
      },
    });
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    await server.connect(transport);
    return transport.handleRequest(request);
  });
}

// Stateless mode has no server-initiated stream or session to delete
const notAllowed = () =>
  Response.json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed" }, id: null }, { status: 405, headers: { allow: "POST" } });
export const GET = notAllowed;
export const DELETE = notAllowed;
