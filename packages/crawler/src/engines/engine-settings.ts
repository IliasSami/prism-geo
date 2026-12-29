import { getSettings } from "@prismgeo/db";

/** A server that cannot run a browser at all (deploy/cloudflare sets PRISMGEO_NO_BROWSER=1). */
export const noBrowserHere = (): boolean => process.env.PRISMGEO_NO_BROWSER === "1";

/**
 * Settings → Engines & access. Without a browser on this server every engine is asked through its
 * keys, whatever was chosen on the computer the data came from. PRISMGEO_PAUSED_ENGINES names engines
 * that are not asked here at all, because their keys would measure something else than the browser did
 * (Perplexity's providers only offer the model API, not perplexity.ai).
 */
export function engineSettingsHere<T extends object>(): T {
  const saved = getSettings<T>("engine_settings", {} as T);
  if (!noBrowserHere()) return saved;
  const paused = (process.env.PRISMGEO_PAUSED_ENGINES || "").split(",").map((e) => e.trim()).filter(Boolean);
  return { ...saved, mode: "byok", keysFirst: [], browserOnly: [], ...Object.fromEntries(paused.map((e) => [e, false])) };
}
