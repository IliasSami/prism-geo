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

    // PrismGEO on Cloudflare (deploy/cloudflare) has its own address, which checks the sign-in too:
    // CLOUD_ADDRESS sends everything there, STANDBY_ADDRESS only what the computer cannot answer
    const standby = env.STANDBY_ADDRESS;
    // A body can be read once; it is kept while a second place may have to answer
    const body = standby && request.body ? await request.arrayBuffer() : request.body;
    const send = (base, ask) => ask(new Request(`${base}${url.pathname}${url.search}`, { method: request.method, headers, body, redirect: "manual", ...(body && !standby && { duplex: "half" }) }));
    const cloud = (address) => send(address, (request) => fetch(request));

    let response;
    try {
      if (env.CLOUD_ADDRESS) response = await cloud(env.CLOUD_ADDRESS);
      else if (standby && (await inCharge(standby, headers)) === "cloud") response = await cloud(standby);
      // The host and port of the VPC service decide where this goes; the URL only sets Host
      else response = await send("http://localhost", (request) => env.PRISMGEO.fetch(request));
    } catch (err) {
      console.error(`PrismGEO did not answer: ${err?.message ?? err}`);
    }
    // What the tunnel itself answers when the app behind it is not running
    const down = (r) => !r || ((r.status === 502 || r.status === 530) && !r.headers.get("content-type")?.includes("json"));
    if (down(response) && standby) response = await cloud(standby).catch(() => undefined);
    if (down(response)) return unreachable(request);

    const location = response.headers.get("location");
    if (!location) return response;
    const target = new URL(location, url);
    if (!["localhost", "127.0.0.1"].includes(target.hostname)) return response;
    const out = new Response(response.body, response);
    out.headers.set("location", `${url.origin}${target.pathname}${target.search}${target.hash}`);
    return out;
  },
};

let known = { main: "computer", until: 0 };

/** Who is in charge, asked at most once a minute. A computer that is back is not used before it has the standby's data. */
async function inCharge(standby, headers) {
  if (Date.now() < known.until) return known.main;
  try {
    const pass = headers.get("cf-access-jwt-assertion") ?? "";
    const answer = await fetch(`${standby}/__standby`, { headers: { "cf-access-jwt-assertion": pass }, signal: AbortSignal.timeout(3_000) });
    if (answer.ok) known.main = (await answer.json()).main;
  } catch {
    // The last answer stands
  }
  known.until = Date.now() + 60_000;
  return known.main;
}

function unreachable(request) {
  const headers = { "cache-control": "no-store", "retry-after": "60" };
  if (new URL(request.url).pathname.startsWith("/api/")) return Response.json({ error: "PrismGEO is not reachable right now. Its computer may be off or offline." }, { status: 503, headers });
  return new Response(NOT_REACHABLE, { status: 503, headers: { ...headers, "content-type": "text/html; charset=utf-8" } });
}
