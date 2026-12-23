import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";

/**
 * Team login through Cloudflare Access. Access signs people in and adds a signed pass
 * (Cf-Access-Jwt-Assertion) to every request; PrismGEO checks that pass itself and never trusts
 * the plain e-mail header, which anything that reaches the port could send.
 *
 * Off until PRISMGEO_ACCESS_TEAM_DOMAIN and PRISMGEO_ACCESS_AUD are set: without them PrismGEO
 * stays the single-user app it was.
 */
export interface AccessConfig {
  /** Either variable is set, so a login is meant to be required. */
  enabled: boolean;
  /** Host of the Access team, e.g. example.cloudflareaccess.com; null when missing or not valid. */
  issuer: string | null;
  audience: string | null;
}

export function accessConfig(env: Record<string, string | undefined> = process.env): AccessConfig {
  const domain = (env.PRISMGEO_ACCESS_TEAM_DOMAIN || "").trim().toLowerCase().replace(/^https:\/\//, "").replace(/\/+$/, "");
  const audience = (env.PRISMGEO_ACCESS_AUD || "").trim();
  return {
    enabled: Boolean(domain || audience),
    issuer: /^[a-z0-9-]+\.cloudflareaccess\.com$/.test(domain) ? `https://${domain}` : null,
    audience: audience || null,
  };
}

/** E-mail addresses that are always admins (for a server without a local screen, such as Docker). */
export function adminEmails(env: Record<string, string | undefined> = process.env): string[] {
  return (env.PRISMGEO_ADMIN_EMAILS || "").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean);
}

/** Set by the team address (deploy/team-gateway) on every request it passes on. */
export const GATEWAY_HEADER = "x-prismgeo-gateway";

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

function hostOf(value: string): string {
  try {
    return new URL(`http://${value}`).hostname.toLowerCase();
  } catch {
    return "";
  }
}

/**
 * A request made on this computer itself, not one that arrived through a tunnel or proxy.
 * cloudflared also connects from localhost, so any Cloudflare header rules it out, even if the
 * tunnel was set up to rewrite the Host; the team gateway marks its requests as well. When the server listens beyond localhost a Host header
 * proves nothing (anyone on the network can send "localhost"), so nothing counts as local then.
 */
export function isLocalRequest(headers: Headers, env: Record<string, string | undefined> = process.env): boolean {
  if (env.PRISMGEO_HOST && !LOOPBACK.has(env.PRISMGEO_HOST.trim().toLowerCase())) return false;
  for (const [name] of headers) if (name.startsWith("cf-") || name === "cdn-loop" || name === GATEWAY_HEADER) return false;
  const forwardedFor = headers.get("x-forwarded-for");
  if (forwardedFor && !forwardedFor.split(",").every((ip) => /^(127\.\d+\.\d+\.\d+|::1|::ffff:127\.\d+\.\d+\.\d+)$/.test(ip.trim()))) return false;
  const host = headers.get("host");
  const forwardedHost = headers.get("x-forwarded-host");
  return Boolean(host) && LOOPBACK.has(hostOf(host!)) && (!forwardedHost || LOOPBACK.has(hostOf(forwardedHost)));
}

// One key set per issuer: jose caches the keys and fetches them again when Cloudflare rotates them
const g = globalThis as typeof globalThis & { __prismAccessKeys?: Map<string, JWTVerifyGetKey> };
const keySets = (g.__prismAccessKeys ??= new Map());

/** Replaces the published keys of an issuer. For tests, which cannot reach Cloudflare. */
export function setAccessKeys(issuer: string, keys: JWTVerifyGetKey): void {
  keySets.set(issuer, keys);
}

/** The signed-in e-mail address, or null when the pass is missing, forged, expired or for another app. */
export async function verifiedEmail(headers: Headers, config: AccessConfig = accessConfig()): Promise<string | null> {
  const token = headers.get("cf-access-jwt-assertion");
  if (!token || !config.issuer || !config.audience) return null;
  let keys = keySets.get(config.issuer);
  if (!keys) keySets.set(config.issuer, (keys = createRemoteJWKSet(new URL(`${config.issuer}/cdn-cgi/access/certs`))));
  try {
    const { payload } = await jwtVerify(token, keys, { issuer: config.issuer, audience: config.audience, algorithms: ["RS256"], requiredClaims: ["exp", "email"] });
    return typeof payload.email === "string" && payload.email.includes("@") ? payload.email.trim().toLowerCase() : null;
  } catch (err) {
    console.warn(`[team] A sign-in pass was refused: ${(err as Error).message}`);
    return null;
  }
}
