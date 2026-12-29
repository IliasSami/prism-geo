/**
 * Brings PrismGEO's data on Cloudflare up to date with this computer's, row by row:
 *   DATA_KEY=… node deploy/cloudflare/copy-data.mjs <https://address> [folder with prismgeo.db and team.db] [--max-writes=80000] [--check]
 *
 * Every row there is compared with the one here; only new and changed rows are sent, and rows that no
 * longer exist here are removed. The free plan allows 100,000 written rows a day (each index counts as
 * one more), and refuses everything until midnight UTC once they are used. So this stops at
 * --max-writes; run it again the next day to go on. --check only compares.
 */
import { client, send } from "./data.mjs";

const flags = process.argv.slice(2).filter((a) => a.startsWith("--"));
const [address, folder = "data"] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const key = process.env.DATA_KEY;
if (!address || !key) throw new Error("Usage: DATA_KEY=… node copy-data.mjs <address> [folder] [--max-writes=80000] [--check]");
const maxWrites = Number(flags.find((f) => f.startsWith("--max-writes="))?.split("=")[1] ?? 80_000);
const checkOnly = flags.includes("--check");

const { written, open } = await send(client(address, key), folder, { maxWrites, checkOnly, log: console.log });
console.log(`${written} rows written of ${maxWrites} allowed in this run. ${open ? `${open} rows are still different${checkOnly ? "" : ": run this again tomorrow"}.` : "Everything is the same."}`);
process.exitCode = open ? 1 : 0;
