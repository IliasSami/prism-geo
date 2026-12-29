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

3. Sign-in: every page needs a valid Cloudflare Access pass, which the app checks itself. Point the team address (`deploy/team-gateway`) here by setting `CLOUD_ADDRESS` on its connector to this Worker's address. `/api/mcp` is reached with the connector token instead.
4. Copy the data. More than about 20,000 rows take two days, because of the allowance; the script stops in time and goes on when you run it again:

   ```bash
   DATA_KEY=… node deploy/cloudflare/copy-data.mjs https://prismgeo.<your-subdomain>.workers.dev data
   ```

5. Move over: turn the schedule and the autopilot off on the computer, run `copy-data.mjs` a last time until it says "Everything is the same", then set `CHECKS` to `on` and deploy. **Never let both run audits on the same day**: every question would be asked, and paid for, twice.

To go back, turn `CHECKS` off, save the data with `pull-data.mjs` and start PrismGEO on the computer with those files.

## Updates and restarts

A new version waits up to 5 minutes for a running audit, then restarts. An audit that is cut off is closed and the questions still open are asked again within seconds. `POST /__data/restart` (with `DATA_KEY`) restarts at once.
