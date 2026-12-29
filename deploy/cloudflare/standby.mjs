/**
 * Keeps the PrismGEO on Cloudflare ready to stand in for this computer. Run it every 10 minutes
 * (launchd, cron, Task Scheduler):
 *   DATA_KEY=… node deploy/cloudflare/standby.mjs <https://address> <folder with prismgeo.db and team.db> <folder for its own files> [http://127.0.0.1:3333]
 *
 * Each run reports that this computer works and sends what changed since the last run. When the
 * standby has taken over in the meantime, its answers are brought here first and only then does this
 * computer ask questions again. <own files>/state.json tells PrismGEO who is in charge: set
 * PRISMGEO_STANDBY_FILE to it.
 */
import fs from "node:fs";
import path from "node:path";
import { client, merge, send, snapshot } from "./data.mjs";

const HOUR = 3_600_000;
/** Leaves room in the 100,000 written rows a day for the standby itself. */
const WRITES_PER_DAY = 80_000;
/** Compares every row once a day, instead of only what changed here. */
const FULL_CHECK_MS = 24 * HOUR;

/** The standby counts its watch anew after it could not run for this long (GAP_MS in src/standby.js), plus one run. */
const SURELY_BLOCKED_MS = 55 * 60_000;

/**
 * The standby says that its free allowance is used up. It cannot ask questions then, so this computer
 * may go on, if the standby had not taken over before and will count the silence anew afterwards.
 * Returns what to remember.
 */
export function whileBlocked(state, now) {
  const blockedSince = state.blockedSince && now - state.blockedAt < 25 * 60_000 ? state.blockedSince : now;
  const next = { blockedSince, blockedAt: now };
  const agreed = state.main === "computer" && now - state.checkedAt < 5 * HOUR;
  const restarts = now - blockedSince >= SURELY_BLOCKED_MS || now - (state.contactAt ?? 0) < 45 * 60_000;
  return agreed && restarts ? { ...next, checkedAt: now } : next;
}

export async function run({ address, key, data, own, app, now = Date.now(), log = console.log }) {
  fs.mkdirSync(own, { recursive: true, mode: 0o700 });
  const at = (name) => path.join(own, name);
  const lock = at("running");
  try {
    fs.mkdirSync(lock);
  } catch {
    if (now - fs.statSync(lock).mtimeMs < HOUR) return "busy";
    fs.utimesSync(lock, new Date(now), new Date(now)); // left by a run that was cut off
  }
  try {
    const file = at("state.json");
    let state = {};
    try {
      state = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      // first run
    }
    const save = (more) => {
      state = { ...state, ...more };
      fs.writeFileSync(`${file}.new`, JSON.stringify(state), { mode: 0o600 });
      fs.renameSync(`${file}.new`, file);
    };
    const call = client(address, key);
    const tell = (action) => call("standby", { action });

    // A PrismGEO that does not answer asks no questions: silence lets the standby take over
    const works = await fetch(new URL("/api/health", app), { signal: AbortSignal.timeout(20_000) }).then((r) => r.ok, () => false);
    if (!works) {
      log("PrismGEO on this computer does not answer; nothing reported");
      return "app-down";
    }
    let answer;
    try {
      answer = await tell("report");
    } catch (error) {
      // With its allowance used up the standby cannot ask questions either, so going on is safe.
      // After any other failure this computer stops by itself after some hours (in-charge.ts)
      if (error.allowanceUsed) save(whileBlocked(state, now));
      log(`The standby did not answer: ${error.message}`);
      return "unreachable";
    }

    if (answer.main !== "computer") {
      save({ main: "cloud", checkedAt: now });
      if (answer.busy || !(await tell("begin")).ok) {
        log("The standby is in charge and finishes an audit first");
        return "waiting";
      }
      snapshot(data, at("before-hand-back"));
      const counts = await merge(call, data, fs.existsSync(at("base")) ? at("base") : null);
      if (!(await tell("finish")).ok) throw new Error("The standby went on by itself; the next run tries again");
      fs.rmSync(at("base"), { recursive: true, force: true }); // compare everything next time
      save({ main: "computer", checkedAt: now, contactAt: now });
      log(`In charge again: ${counts.taken} rows taken over from the standby, ${counts.removed} removed, ${counts.kept} newer ones kept`);
    } else save({ main: "computer", checkedAt: now, contactAt: now });

    const day = new Date(now).toISOString().slice(0, 10);
    const used = state.day === day ? (state.written ?? 0) : 0;
    if (used >= WRITES_PER_DAY) {
      log("Today's share of written rows is used; the rest follows tomorrow");
      return "allowance";
    }
    const next = at("next");
    snapshot(data, next);
    const full = !fs.existsSync(at("base")) || now - (state.fullAt ?? 0) > FULL_CHECK_MS;
    // What a failed run did send is not counted, so it is counted as one large part
    save({ day, written: used + 1_000 });
    const { written, open } = await send(call, next, { base: full ? null : at("base"), maxWrites: WRITES_PER_DAY - used });
    save({ written: used + written, ...(full && !open && { fullAt: now }) });
    if (open) {
      save({ fullAt: 0 });
      log(`${written} rows written, ${open} rows follow tomorrow`);
      return "partly";
    }
    fs.rmSync(at("base"), { recursive: true, force: true });
    fs.renameSync(next, at("base"));
    await tell("synced");
    save({ syncedAt: now });
    log(`${full ? "Every row compared" : "Up to date"}: ${written} rows written, ${used + written} today`);
    return "synced";
  } finally {
    fs.rmSync(at("next"), { recursive: true, force: true });
    fs.rmSync(lock, { recursive: true, force: true });
  }
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(new URL(import.meta.url).pathname)) {
  const [address, data, own, app = "http://127.0.0.1:3333"] = process.argv.slice(2);
  const key = process.env.DATA_KEY;
  if (!address || !data || !own || !key) throw new Error("Usage: DATA_KEY=… node standby.mjs <address> <data folder> <own folder> [app address]");
  await run({ address, key, data, own, app, log: (text) => console.log(`${new Date().toISOString()} ${text}`) });
}
