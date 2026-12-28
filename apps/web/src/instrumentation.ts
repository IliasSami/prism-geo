/** Server start hook: persistent logging and the rolling daily audit scheduler (Node.js runtime). */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { installFileLogging, getTeamDb } = await import("@prismgeo/db");
    installFileLogging("server");
    const { startScheduler } = await import("@prismgeo/crawler");
    startScheduler();
    // On Cloudflare every table has to exist before data is copied in (deploy/cloudflare)
    if ("__prismStorage" in globalThis) getTeamDb();
  }
}
