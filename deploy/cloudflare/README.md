# PrismGEO on Cloudflare's free plan

Runs all of PrismGEO (dashboard, API, MCP and the daily audits) on Cloudflare, without a computer of your own and without a payment card.

A free Worker may compute for only 10 ms per request, too little to draw a page. A free Durable Object may compute for 30 seconds and has its own SQLite database. So a small Worker checks each request and passes it to one Durable Object, which runs the whole app.

| Part on a computer | Here |
| --- | --- |
| `node:sqlite` file | The Durable Object's SQLite (`stubs/sqlite.ts`), with answers of repeated queries kept in memory |
| Check every minute | An alarm every 5 minutes; every 15 seconds while an audit runs |
| Browsers | None. Engines are asked through keys and data providers only |
| Log file | Workers Logs in the Cloudflare dashboard |
| Backup button | `pull-data.mjs`; Cloudflare also keeps every state of the last 30 days |

## What the missing browser means

Engines you measured through the free browser are asked through a data provider here. That is another way of capturing answers, so compare trends from the day of the move, not across it, and check that your daily cap for paid answers covers your questions. An engine without a key or provider is not asked.

## The free allowance

Per day, over the whole Cloudflare account: 100,000 requests, 5 million rows read, 100,000 rows written, 13,000 GB-s. Measured with about 25,000 rows of data: an audit of 150 answers reads about 150,000 rows and writes about 3,500. Once an allowance is used, **every** request fails until midnight UTC (measured once: it lasted 30 to 60 minutes longer), so do not copy the data in repeatedly, and do not keep a second copy in the same account.

## Set it up

1. Copy `wrangler.jsonc` to a private file (for example `wrangler.private.jsonc`, ignored by git) and fill in the names. Leave `CHECKS` off. `TEAM_HOST` and `PRISMGEO_URL` are the address people use; `PRISMGEO_TIME_ZONE` is the zone times are shown in.
2. Build and deploy:

   ```bash
   cd apps/web
   PRISMGEO_TARGET=cloudflare PRISMGEO_DB_PATH=/tmp/build.db pnpm exec opennextjs-cloudflare build --config ../../deploy/cloudflare/wrangler.private.jsonc
   pnpm exec wrangler deploy --config ../../deploy/cloudflare/wrangler.private.jsonc
   pnpm exec wrangler secret put DATA_KEY --config ../../deploy/cloudflare/wrangler.private.jsonc   # 32 random characters or more
   ```

3. Sign-in: every page needs a valid Cloudflare Access pass, which the app checks itself. Point the team address (`deploy/team-gateway`) here by setting `CLOUD_ADDRESS` on its connector to this Worker's address. Claude connects through the team address too, with the person's own sign-in ([how](../team-gateway/README.md#let-claude-sign-in)).
4. Copy the data. More than about 20,000 rows take two days, because of the allowance; the script stops in time and goes on when you run it again:

   ```bash
   DATA_KEY=… node deploy/cloudflare/copy-data.mjs https://prismgeo.<your-subdomain>.workers.dev data
   ```

5. Move over: turn the schedule and the autopilot off on the computer, run `copy-data.mjs` a last time until it says "Everything is the same", then set `CHECKS` to `on` and deploy. **Never let both run audits on the same day**: every question would be asked, and paid for, twice.

To go back, turn `CHECKS` off, save the data with `pull-data.mjs` and start PrismGEO on the computer with those files.

## As a standby for your computer

The computer keeps asking the questions, with its browsers and at the same cost, and Cloudflare takes over only when the computer is silent. Set `CHECKS` to `standby` instead of `on`, and on the computer:

1. Run this every 10 minutes (launchd, cron, Task Scheduler). It reports that PrismGEO works and sends what changed:

   ```bash
   DATA_KEY=… node deploy/cloudflare/standby.mjs https://prismgeo.<your-subdomain>.workers.dev data <folder for its own files>
   ```

2. When it has run once, start PrismGEO with `PRISMGEO_STANDBY_FILE=<folder for its own files>/state.json`.
3. Set `STANDBY_ADDRESS` on the team gateway's connector to the Worker's address: the team address then uses the standby whenever the computer does not answer.

Only one of the two asks questions:

- A computer that has not reached the standby for 5 hours stops asking. The standby takes over after 6 hours of silence it has watched itself. Until then its copy can be read but not changed.
- The standby goes on with the day's open questions, within the same daily cap. `PRISMGEO_PAUSED_ENGINES` (for example `perplexity`) names engines it leaves out, because a provider would measure something else than the browser did.
- When the computer is back, the standby finishes a running audit, its answers and changes are brought to the computer, and only then does the computer ask again. The data from before is kept in `before-hand-back`.
- Changes made on the computer in the last minutes before it stopped are kept when it returns, unless the standby changed the same row.

After an update of PrismGEO on the computer, deploy the Worker too, so both have the same tables.

## Updates and restarts

A new version waits up to 5 minutes for a running audit, then restarts. An audit that is cut off is closed and the questions still open are asked again within seconds. `POST /__data/restart` (with `DATA_KEY`) restarts at once.
