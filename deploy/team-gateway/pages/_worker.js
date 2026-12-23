/**
 * The team address (https://<project>.pages.dev). Cloudflare Access signs people in before a
 * request gets here and adds a signed pass; without one nothing is passed on, so a missing or
 * switched-off Access rule closes the address instead of opening it. PrismGEO checks the pass
 * itself as well (apps/web/src/lib/team/access.ts).
 */
export default {
  async fetch(request, env) {
    if (!env.CONNECTOR || !env.TEAM_HOST) return refuse(500, "The team address is not set up completely.");
    // Preview deployments have addresses of their own; only the one everybody knows works
    if (new URL(request.url).hostname !== env.TEAM_HOST) return refuse(403, "Use the main address.");
    if (!request.headers.get("cf-access-jwt-assertion")) return refuse(403, "Sign-in is required.");
    return env.CONNECTOR.fetch(request);
  },
};

function refuse(status, text) {
  return new Response(text, { status, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex" } });
}
