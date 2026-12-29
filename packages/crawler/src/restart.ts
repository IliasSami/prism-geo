/**
 * What has to be forgotten when PrismGEO restarts. On a computer the process ends and takes its
 * memory along. On Cloudflare the Durable Object can restart inside the same process, where flags such
 * as "an audit is running" would stay set for ever; there deploy/cloudflare runs these on every start.
 */
const hooks: Array<() => void> = ((globalThis as { __prismOnRestart?: Array<() => void> }).__prismOnRestart ??= []);

export function onRestart(forget: () => void): void {
  hooks.push(forget);
}
