# A free address for the team

Gives a PrismGEO that runs on your computer the address `https://<your-project>.pages.dev`, without a domain, an open port or a paid plan.

```
browser → Cloudflare Access (login) → Pages project → connector Worker → VPC service → Tunnel → PrismGEO on your computer
```

- Only people your Access policy lets in get past the first step; PrismGEO then checks their signed pass and role itself.
- The connector has no address of its own, and the Pages project refuses anything without a pass.
- Data stays on your computer. When it is off, asleep or offline, people see a page that says so.

Free limits when this was written (December 2026, check the current ones): 100,000 Worker requests a day, Access for up to 50 people. Workers VPC is in beta. One open page asks for changes about three times a minute while it is visible.

## Set up

You need a Cloudflare account, `cloudflared` and `npx wrangler login`. **Do the login (step 1) first**, so the address is never open.

1. **Address and login.** `npx wrangler pages project create <your-project> --production-branch main`. In Zero Trust → Access → Applications add a self-hosted application for **both** `<your-project>.pages.dev` and `*.<your-project>.pages.dev` (the preview addresses), with an Allow policy: **Include** your team's e-mail addresses, and **Require** *Emails ending in* your company domain, so a private address can never be let in by mistake. One-time PIN works without any identity provider. Note the application's audience tag and your team domain.
2. **Tunnel and service.** In Zero Trust → Networks create a tunnel and run it with `cloudflared` as a service on the computer. It must use QUIC (outgoing UDP 7844). In Workers → Workers VPC add an HTTP service on that tunnel: host `127.0.0.1`, port `3333`. Note the service id.
3. **Connector.** Put the service id into `connector/wrangler.jsonc`, then `npx wrangler deploy` in `connector/`. With PrismGEO on Cloudflare (`deploy/cloudflare`), the variable `STANDBY_ADDRESS` is used when the computer does not answer, and `CLOUD_ADDRESS` always.
4. **Pages.** Put your project's name into `pages/wrangler.jsonc`, then `npx wrangler pages deploy --branch main` in `pages/`. In the project's settings set requests to **fail closed**, so nothing is served without the login check once a daily limit is reached.
5. **PrismGEO.** In `.env`, then restart:

   ```
   PRISMGEO_URL=https://<your-project>.pages.dev
   PRISMGEO_ACCESS_TEAM_DOMAIN=<team>.cloudflareaccess.com
   PRISMGEO_ACCESS_AUD=<audience tag>
   PRISMGEO_TEAM_DOMAINS=<your company domain, e.g. example.com>
   ```

6. Open **People** on the computer itself and add everyone with a role. A person needs both: the Access policy and an entry here.

## Let Claude sign in

The login page only works in a browser. To let people use PrismGEO from claude.ai and the Claude apps, switch on **Managed OAuth** for the same Access application (Zero Trust → Access → Applications → your application → Advanced settings):

- Allowed redirect URIs: `https://claude.ai/api/mcp/auth_callback` and `https://claude.com/api/mcp/auth_callback`. Leave localhost and loopback clients off, unless people should also connect Claude Code from their own computers.
- Access token lifetime 15 minutes; grant session for example 2 weeks, after which people sign in again.

Who may sign in does not change: the same Access policy and the same list under **People** apply, and a person's role decides which tools Claude gets. Settings → **Claude connector** shows the address and the steps for the team.

Programs that are not browsers now get status 401 with sign-in details instead of a redirect (302). Adjust a monitor that expects 302.

## Check it

- In a private window the address shows the Cloudflare login, also `https://anything.<your-project>.pages.dev`.
- Someone allowed by Access but not in **People** gets "No access", and so does any address outside your company domain.
- The login page says "a code has been emailed" for every address, but only allowed ones get a code. Seeing that message does not mean the address can sign in.
- **No code arrives?** Cloudflare sends one only to addresses the Access policy allows, and shows "a code has been emailed" either way. Check the policy first, then spam (sender `noreply@notify.cloudflare.com`). The first e-mails can take several minutes; use the newest code.
- With PrismGEO stopped, the address says it is not reachable.

To take the address offline at once, stop the tunnel or remove the Access policy. PrismGEO on the computer keeps working.

Keep the computer awake: on a Mac, System Settings → Energy → "Prevent automatic sleeping when the display is off".
