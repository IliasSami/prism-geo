import fs from "node:fs";
import { getDbPath } from "@prismgeo/db";
import { notifyDesktop } from "./engines/notify";
import { checkHealth, sendAlert } from "./health";
import { postToSlack, slackSettings } from "./slack";

/** `pnpm health [--backups=<folder>] [--notify]` (see health.ts). */
async function main() {
  const args = process.argv.slice(2);
  // Never create an empty database just to look at it
  if (!fs.existsSync(getDbPath())) {
    console.error(`No PrismGEO database at ${getDbPath()}`);
    process.exitCode = 1;
    return;
  }
  const { problems, notes } = await checkHealth({
    url: `http://127.0.0.1:${Number(process.env.PRISMGEO_PORT) || 3333}`,
    backupDir: args.find((a) => a.startsWith("--backups="))?.slice("--backups=".length) || process.env.PRISMGEO_BACKUP_DIR,
  });
  console.log(`${new Date().toISOString()} ${problems.length ? `${problems.length} problem(s)` : "All running"}`);
  for (const p of problems) console.log(`  ! ${p}`);
  for (const n of notes) console.log(`    ${n}`);
  if (problems.length === 0) return;
  process.exitCode = 1;
  if (args.includes("--notify")) {
    notifyDesktop("PrismGEO needs attention", problems.join(" "));
    const webhook = process.env.PRISMGEO_ALERT_WEBHOOK;
    // A running PrismGEO tells Slack by itself; one that is down cannot
    const saved = slackSettings();
    const down = problems.filter((p) => p.startsWith("The server "));
    if (!webhook && saved.alerts && saved.problems !== false && down.length) {
      const error = await postToSlack(saved.alerts.webhook, `PrismGEO needs attention:\n${down.map((p) => `• ${p}`).join("\n")}`);
      if (error) console.log(`  ! Slack: ${error}`);
    }
    if (webhook && !(await sendAlert(webhook, problems))) console.log("  ! The alert could not be sent (PRISMGEO_ALERT_WEBHOOK).");
  }
}

main().catch((err) => {
  console.error("[health]", (err as Error).message);
  process.exitCode = 1;
});
