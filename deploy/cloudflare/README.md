# PrismGEO on Cloudflare

Runs the whole of PrismGEO in one small Cloudflare container, so no computer of yours has to be on.

```
browser or Claude → Cloudflare Access (login) → Worker → Durable Object → container (dashboard, scheduler, MCP)
                                                                              ⇅ Litestream
                                                                            R2 (both databases)
```

- **One container, one writer.** The Durable Object starts it, checks it every minute and replaces it after five minutes without an answer. A cron trigger wakes the Durable Object as a second safety net.
- **The container's disk is temporary.** Both databases are copied to R2 within seconds of a change and restored at every start. After a sudden stop the last few seconds can be missing; an interrupted daily audit asks what is still open. If the copy cannot be read, PrismGEO does not start, rather than starting empty.
- **No browser engines.** Signed-in sessions stay on a computer; answers come through your keys and data provider. Set Settings → Engines & access to keys only. Copilot needs a browser, so it is not available. Answers captured another way are not directly comparable with earlier ones.

## What you need

Workers Paid, R2 and Zero Trust (Access) switched on in the Cloudflare account. Costs when this was written (December 2026, check the current prices): about $13 to $15 a month for ¼ vCPU, 1 GiB and 4 GB running all the time, the $5 plan included.

The container scheduling used here (`durable_object`) is a Cloudflare beta.

## Set up

1. Create an R2 bucket and an R2 token that may read and write **only this bucket**.
2. In Zero Trust add a self-hosted Access application for the Worker's address: Include and Require your company's email domain. For Claude, switch on **Managed OAuth** in its advanced settings.
3. Fill in `vars` in `wrangler.jsonc`, then `npx wrangler secret put R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY` (optional: `ALERT_WEBHOOK`, a Slack-type webhook).
4. Bring your data: stop PrismGEO on the computer, then copy `prismgeo.db` and `team.db` to the bucket with `litestream replicate` and this folder's `litestream.yml`. For a new workspace set the variable `NEW_WORKSPACE` to `1` for the first start only.
5. `npx wrangler deploy`. Deploy while no audit runs: the new version replaces the container within two minutes.

Never let the computer and the cloud run the daily audit at the same time: both would spend the same keys.

## Go back to an earlier moment

`litestream restore -timestamp 2026-12-28T08:00:00Z -o old.db -config litestream.yml /app/data/prismgeo.db` (any moment of the last 30 days for which a copy exists).
