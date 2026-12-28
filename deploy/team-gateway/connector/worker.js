/**
 * Passes signed-in requests from the team address through a Cloudflare Tunnel to PrismGEO.
 * It has no address of its own: only the Pages project can call it, through a service binding.
 *
 * PrismGEO trusts requests made on its own computer. What comes out of the tunnel looks local, so
 * every request is marked here; the marks a client could have sent are replaced, never kept.
 */
const NOT_REACHABLE = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>PrismGEO is not reachable</title>
<body style="font:16px/1.5 system-ui;max-width:32rem;margin:15vh auto;padding:0 1rem;color:#18181b"><h1 style="font-size:1.25rem">PrismGEO is not reachable right now</h1>
<p>The computer it runs on is off, asleep or offline. Nothing is lost: try again in a few minutes.</p></body></html>`;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const headers = new Headers(request.headers);
    for (const name of [...headers.keys()]) if (name.startsWith("x-forwarded-") || name === "forwarded" || name === "x-real-ip") headers.delete(name);
    headers.set("x-prismgeo-gateway", "1");
    headers.set("x-forwarded-host", url.host);
    headers.set("x-forwarded-proto", "https");
    const ip = request.headers.get("cf-connecting-ip");
    if (ip) headers.set("x-forwarded-for", ip);

    let response;
    try {
      // The host and port of the VPC service decide where this goes; the URL only sets Host
      // PrismGEO on Cloudflare itself (deploy/cloudflare) is reached at its own address, which checks the sign-in too
      const cloud = env.CLOUD_ADDRESS && ((request) => fetch(request));
      const base = env.CLOUD_ADDRESS || "http://localhost";
      response = await (cloud || ((request) => env.PRISMGEO.fetch(request)))(new Request(`${base}${url.pathname}${url.search}`, { method: request.method, headers, body: request.body, redirect: "manual", ...(request.body && { duplex: "half" }) }));
    } catch (err) {
      console.error(`PrismGEO did not answer: ${err?.message ?? err}`);
      return unreachable(request);
    }
    // What the tunnel itself answers when the app behind it is not running
    const fromApp = response.headers.get("content-type")?.includes("json");
    if ((response.status === 502 || response.status === 530) && !fromApp) return unreachable(request);

    const location = response.headers.get("location");
    if (!location) return response;
    const target = new URL(location, url);
    if (!["localhost", "127.0.0.1"].includes(target.hostname)) return response;
    const out = new Response(response.body, response);
    out.headers.set("location", `${url.origin}${target.pathname}${target.search}${target.hash}`);
    return out;
  },
};

function unreachable(request) {
  const headers = { "cache-control": "no-store", "retry-after": "60" };
  if (new URL(request.url).pathname.startsWith("/api/")) return Response.json({ error: "PrismGEO is not reachable right now. Its computer may be off or offline." }, { status: 503, headers });
  return new Response(NOT_REACHABLE, { status: 503, headers: { ...headers, "content-type": "text/html; charset=utf-8" } });
}
