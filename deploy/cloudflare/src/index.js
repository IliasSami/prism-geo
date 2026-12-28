import { DurableObject } from "cloudflare:workers";

const PORT = 3333;
const CHECK_MS = 60_000;
/** Checks in a row without an answer before the container is replaced (its start is not counted). */
const MAX_MISSES = 5;
const START_GRACE_MS = 3 * 60_000;

/**
 * PrismGEO on Cloudflare. The Worker lets in only requests that Cloudflare Access signed in, and
 * PrismGEO checks the signature and the person's role itself. One Durable Object owns the one
 * container (the databases must have a single writer), keeps it running and replaces it when it
 * stops answering. A cron trigger wakes the Durable Object in case its own alarm was lost.
 */
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.hostname !== env.TEAM_HOST) return refuse(403, "Use the main address.");
    if (!request.headers.get("cf-access-jwt-assertion")) return refuse(403, "Sign-in is required.");
    return hub(env).fetch(request);
  },
  async scheduled(_event, env) {
    await hub(env).keepRunning();
  },
};

const hub = (env) => env.HUB.getByName("main");

export class PrismGeo extends DurableObject {
  async fetch(request) {
    await this.keepRunning();
    const url = new URL(request.url);
    const headers = new Headers(request.headers);
    // Marks a client could have sent are replaced, never kept
    for (const name of [...headers.keys()]) if (name.startsWith("x-forwarded-") || name === "forwarded" || name === "x-real-ip") headers.delete(name);
    headers.set("x-prismgeo-gateway", "1");
    headers.set("x-forwarded-host", url.host);
    headers.set("x-forwarded-proto", "https");
    const ip = request.headers.get("cf-connecting-ip");
    if (ip) headers.set("x-forwarded-for", ip);
    let response;
    try {
      response = await this.ctx.container.getTcpPort(PORT).fetch(`http://localhost${url.pathname}${url.search}`, { method: request.method, headers, body: request.body, redirect: "manual" });
    } catch (err) {
      console.error(`PrismGEO did not answer: ${err?.message ?? err}`);
      return starting(url);
    }
    const location = response.headers.get("location");
    if (!location) return response;
    const target = new URL(location, url);
    if (!["localhost", "127.0.0.1", "0.0.0.0"].includes(target.hostname)) return response;
    const out = new Response(response.body, response);
    out.headers.set("location", `${url.origin}${target.pathname}${target.search}${target.hash}`);
    return out;
  }

  /** Starts the container when it is not running, and makes sure the next check is planned. */
  async keepRunning() {
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now() + CHECK_MS);
    if (!this.ctx.container.running) await this.start();
  }

  async start() {
    const { env } = this;
    await this.ctx.storage.put({ startedAt: Date.now(), misses: 0, image: this.ctx.container.images.app });
    // Another request may have started it while the line above was saved
    if (this.ctx.container.running) return;
    this.ctx.container.start({
      image: this.ctx.container.images.app,
      instance: { vcpu: Number(env.VCPU || 0.25), memoryMib: Number(env.MEMORY_MIB || 1024), diskMb: Number(env.DISK_MB || 4000) },
      enableInternet: true,
      env: {
        TZ: env.TZ_NAME || "UTC",
        PRISMGEO_URL: `https://${env.TEAM_HOST}`,
        PRISMGEO_ACCESS_TEAM_DOMAIN: env.ACCESS_TEAM_DOMAIN,
        PRISMGEO_ACCESS_AUD: env.ACCESS_AUD,
        PRISMGEO_TEAM_DOMAINS: env.TEAM_DOMAINS,
        PRISMGEO_ADMIN_EMAILS: env.ADMIN_EMAILS,
        PRISMGEO_CONNECTION_COUNTRY: env.CONNECTION_COUNTRY || "us",
        PRISMGEO_NEW_WORKSPACE: env.NEW_WORKSPACE || "",
        REPLICA_BUCKET: env.REPLICA_BUCKET,
        REPLICA_ENDPOINT: env.REPLICA_ENDPOINT,
        LITESTREAM_ACCESS_KEY_ID: env.R2_ACCESS_KEY_ID,
        LITESTREAM_SECRET_ACCESS_KEY: env.R2_SECRET_ACCESS_KEY,
      },
    });
    this.ctx.container.monitor().then(
      () => console.warn("The container stopped"),
      (err) => console.error(`The container stopped: ${err?.message ?? err}`),
    );
  }

  /** Once a minute: is it running the deployed version, and does it answer? */
  async alarm() {
    await this.ctx.storage.setAlarm(Date.now() + CHECK_MS);
    const { container } = this.ctx;
    if (!container.running) return this.start();
    const { startedAt = 0, misses = 0, image } = Object.fromEntries(await this.ctx.storage.get(["startedAt", "misses", "image"]));
    if (image !== container.images.app) {
      // A new version was deployed. The stop is clean (last changes are copied out), the next check starts it
      console.log("New version: stopping the old container");
      return container.signal(15);
    }
    let ok = false;
    try {
      const res = await container.getTcpPort(PORT).fetch("http://localhost/api/health", { signal: AbortSignal.timeout(20_000) });
      ok = res.ok;
      await res.body?.cancel();
    } catch {}
    if (ok) {
      if (misses) await this.ctx.storage.put("misses", 0);
      if (misses >= MAX_MISSES) await this.alert("PrismGEO answers again.");
      return;
    }
    if (Date.now() - startedAt < START_GRACE_MS) return;
    await this.ctx.storage.put("misses", misses + 1);
    if (misses + 1 < MAX_MISSES) return;
    await this.alert("PrismGEO stopped answering and is being restarted.");
    await container.destroy();
    await this.start();
  }

  async alert(text) {
    console.error(text);
    if (!this.env.ALERT_WEBHOOK) return;
    await fetch(this.env.ALERT_WEBHOOK, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }) }).catch(() => undefined);
  }
}

function refuse(status, text) {
  return new Response(text, { status, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex" } });
}

function starting(url) {
  const headers = { "cache-control": "no-store", "retry-after": "10" };
  if (url.pathname.startsWith("/api/")) return Response.json({ error: "PrismGEO is starting. Try again in a moment." }, { status: 503, headers });
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta http-equiv="refresh" content="8"><meta name="viewport" content="width=device-width"><title>PrismGEO is starting</title><body style="font:16px/1.5 system-ui;max-width:32rem;margin:15vh auto;padding:0 1rem;color:#18181b"><h1 style="font-size:1.25rem">PrismGEO is starting</h1><p>This takes up to a minute. The page reloads by itself.</p></body></html>`, { status: 503, headers: { ...headers, "content-type": "text/html; charset=utf-8" } });
}
