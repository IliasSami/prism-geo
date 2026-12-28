import { getSettings } from "@prismgeo/db";

/** A server that cannot run a browser at all (deploy/cloudflare sets PRISMGEO_NO_BROWSER=1). */
export const noBrowserHere = (): boolean => process.env.PRISMGEO_NO_BROWSER === "1";

/**
 * Settings → Engines & access. Without a browser on this server every engine is asked through its
 * keys, whatever was chosen on the computer the data came from.
 */
export function engineSettingsHere<T extends object>(): T {
  const saved = getSettings<T>("engine_settings", {} as T);
  return noBrowserHere() ? { ...saved, mode: "byok", keysFirst: [], browserOnly: [] } : saved;
}
