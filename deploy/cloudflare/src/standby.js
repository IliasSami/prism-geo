/**
 * Who is in charge: the computer, or this standby. Exactly one of them asks questions.
 *
 * The computer reports every few minutes (standby.mjs). It stops asking by itself after 5 hours
 * without an answer from here (packages/crawler/src/queue/in-charge.ts); this side takes over after
 * 6 hours of silence it has watched itself. Time in which this side did not run (the free daily
 * allowance was used up, or Cloudflare had a fault) does not count: the computer could not report then.
 *
 * state: { main: "computer" | "cloud" | "handing", seenAt, watchedSince, checkedAt, syncedAt, since }
 */
export const TAKE_OVER_MS = 6 * 3_600_000;
/** Checks further apart than this mean that this side was not running. */
export const GAP_MS = 45 * 60_000;
/** A hand-back that was begun and never finished ends after this long. */
export const HANDING_MS = 30 * 60_000;

/** The state after a check at `now`. */
export function check(state, now, takeOverMs = TAKE_OVER_MS) {
  const next = { ...state, checkedAt: now };
  if (!state.checkedAt || now - state.checkedAt > GAP_MS) next.watchedSince = now;
  if (state.main === "handing" && now - state.since > HANDING_MS) return { ...next, main: "cloud", since: now };
  // Never without a complete copy of the data, and never before the computer reported once
  if (state.main === "computer" && state.syncedAt && now - Math.max(state.seenAt, next.watchedSince ?? now) > takeOverMs) return { ...next, main: "cloud", since: now };
  return next;
}

/**
 * What the computer asks for: "report" (it is alive), "synced" (all its data is here), "begin" and
 * "finish" (it takes over again). Returns the new state and whether that was granted.
 */
export function ask(state, action, now, busy = false) {
  const main = state.main ?? "computer";
  if (action === "report" && main === "computer") return { ok: true, state: { ...state, main, seenAt: now } };
  if (action === "synced" && main === "computer") return { ok: true, state: { ...state, main, seenAt: now, syncedAt: now } };
  // An audit that is running here is finished first; its answers are paid for
  if (action === "begin" && main !== "computer" && !busy) return { ok: true, state: { ...state, main: "handing", since: now } };
  if (action === "finish" && main === "handing" && !busy) return { ok: true, state: { ...state, main: "computer", seenAt: now, since: now } };
  return { ok: false, state };
}
