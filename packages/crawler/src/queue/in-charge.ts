import fs from "node:fs";

/**
 * With a standby (deploy/cloudflare), PrismGEO's data lives in two places, but only one of them may
 * ask questions: every question asked twice is also paid for twice.
 *
 * On the computer, PRISMGEO_STANDBY_FILE is kept up to date by standby.mjs. A computer that has not
 * heard from its standby for STOP_AFTER_MS stops asking, well before the standby takes over
 * (deploy/cloudflare/src/standby.js, 6 hours). Without a standby nothing changes.
 */
export const STOP_AFTER_MS = 5 * 3_600_000;

export function inCharge(now = Date.now()): boolean {
  const there = (globalThis as { __prismInCharge?: () => boolean }).__prismInCharge;
  if (there) return there();
  const file = process.env.PRISMGEO_STANDBY_FILE;
  if (!file) return true;
  try {
    const { main, checkedAt } = JSON.parse(fs.readFileSync(file, "utf8")) as { main?: string; checkedAt?: number };
    return main === "computer" && now - Number(checkedAt) < STOP_AFTER_MS;
  } catch {
    return false; // not agreed yet
  }
}
