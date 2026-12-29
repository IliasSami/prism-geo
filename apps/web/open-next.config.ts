import { defineCloudflareConfig } from "@opennextjs/cloudflare";

/** Only used by deploy/cloudflare. Pages are always rendered fresh, so nothing is cached. */
export default { ...defineCloudflareConfig(), buildCommand: "pnpm exec next build" };
