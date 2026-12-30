# Changelog

All notable changes to PrismGEO are listed here. Versions follow [Semantic Versioning](https://semver.org/).

## 1.1.0 (2026-12-31)

### Added
- **PrismGEO as an app on phones and computers.** Install it from the menu: its own icon and window, a page of its own without a connection, and no results saved on the device. The Guide shows a code to open it on your phone. The README has two free ways to get the secure address a phone needs.
- **Main pages in a bar at the bottom of a phone's screen**, chosen for the person's role, with the menu next to them.

### Fixed
- An iPhone zoomed into every field that was tapped and stayed zoomed.

## 1.0.0 (2026-12-31)

The first stable release. Upgrading from a beta: get the new version and start PrismGEO; your data is kept and updated by itself. Make a backup first (Settings, Data).

### Added
- **Claude through the team address.** Settings → Claude connector now shows the address everyone can connect their own Claude to, the steps, and which role gets which tools; the Guide shows the same to the team. The gateway guide explains how the Cloudflare login accepts Claude (Managed OAuth).
- **Slack connection** (Settings, Slack): paste an incoming webhook for a private channel to hear about problems within a quarter of an hour (each once, then daily while it lasts), and one for the team to get a daily summary. The page has the steps in Slack; an address is saved only after Slack accepted a test message, and is never shown again. With a standby, only the PrismGEO in charge posts.
- **PrismGEO can run on Cloudflare's free plan**, without a computer that has to stay on (`deploy/cloudflare`): the dashboard, the API, MCP and the daily audits run in one Durable Object with its own SQLite database. There is no browser there, so engines are asked through keys and data providers. Includes scripts that copy the data there and back and compare every row.
- **A standby on Cloudflare** (`CHECKS=standby`, `deploy/cloudflare/standby.mjs`): it receives every change within minutes, asks the daily questions only after the computer was silent for 6 hours, and hands its answers back when the computer returns. Computer and standby never ask at the same time (`PRISMGEO_STANDBY_FILE`).
- `PRISMGEO_NO_BROWSER=1` for servers that cannot run a browser: engines are asked through their keys, whatever mode is saved.

### Changed
- The Claude page gives the shared connector token and local paths only to the PrismGEO computer itself, no longer to an admin who opens it through the team address.
- For claude.ai through a tunnel, the token is sent as a request header instead of in the address. Existing connectors keep working.

### Fixed
- Settings said that no cloud service holds the data, also with a standby on Cloudflare. Storage, keys and schedule now say where the data is and what runs when, and the backup names the Slack addresses it contains.
- **An engine with room for only part of its questions is asked the rest later the same day.** When a follow-up had room for one question and got its answer, the engine's other questions of that day were dropped.

## 1.0.0-beta.10 (2026-12-28)

### Added
- **`pnpm health`** checks that PrismGEO does its daily work: the server answers, the daily audit ran, every engine answered within 48 hours, no human check or sign-in waits, no key is refused, the DataForSEO balance is not used up and, with `--backups=<folder>`, the backups are recent. It asks no engine and uses no AI model. With `--notify` it reports only problems, on the desktop and to a chat webhook (`PRISMGEO_ALERT_WEBHOOK`).

### Fixed
- **An interrupted daily audit carries on.** When the computer restarted or its user was logged out during the daily audit, the rest of that day's questions were dropped. The next start on the same day now asks the questions still open, and only those. An audit that fails after it started is followed up the same way, two hours later. Both count towards the day's four follow-ups.
- **Percentages are no longer shown next to counts that do not divide to them.** A rate is the average of each question's own share, but it was followed by "377 of 3,044". Overview and Today now say how many questions the average covers, Competitors shows the answer counts on their own line. The numbers themselves are unchanged.
- **The Engines page names the routes an audit really uses**: no key for an engine set to its browser only, keys first where that is chosen, every key route in its order, and no route whose key is refused.
- SECURITY.md, `.env.example` and the README describe the team login, the current default OpenAI model and how tailored answers are treated.

## 1.0.0-beta.9 (2026-12-27)

### Fixed
- **Questions held back although the free browser had room.** When the key allowances ran out while several questions were running side by side, only the first was handed to the free browser and the rest were dropped. All of them now go to the browser.
- **Follow-up audits that could not answer anything.** Free Gemini keys were counted as 50 available answers, but Google gives them no quota for answers with web search on current models. A refused key is now remembered and not planned with until it has answered again.
- **Follow-ups ask only the day's missing questions.** Each one used to ask a whole new set, which used up the free budget the next day's audit needed and pushed it to paid answers.
- **Provider errors no longer lose a question.** When DataForSEO fails on a question twice, the free browser asks it, or a follow-up does later that day.
- An engine that only has its free browser is asked as many questions as its limits allow, instead of listing the rest as held back every day.
- **The message says what was used up**, with the numbers, instead of listing every possible cause (among them an empty DataForSEO balance that was not empty). It no longer covers every page on a day that did bring answers.
- Texts that recommended a free Gemini key now say it needs billing.

## 1.0.0-beta.8 (2026-12-25)

### Fixed
- **Human checks from a phone or another computer.** "Open window" opened a window on the computer PrismGEO runs on, out of sight, and then asked for it to be closed. The bell now says where the window opens. From another device **Check again** looks there and reports whether the check is still shown; if it is gone, the window closes and the held questions can be resumed.
- **Windows close by themselves**: a check window once the check is gone, a sign-in window once the sign-in worked, and both after 15 minutes. A forgotten window held the engine's saved browser and could block later audits. Both can also be closed from any device.
- An expired sign-in under the bell can be checked again without opening a window.
- Connecting an account from another device says first that the window opens on the PrismGEO computer.
- Texts that said "this computer" while meaning the one PrismGEO runs on now say so, and the capture extension shows the address that works instead of the team address.
- Desktop alerts are no longer offered on phones, where they do not work, and one browser refusing them no longer stops the bell from updating.
- The guide names the task status "In progress" as the Tasks page does.

## 1.0.0-beta.7 (2026-12-24)

### Security
- **Only company addresses can sign in.** PrismGEO refuses any address that does not end in `PRISMGEO_TEAM_DOMAINS` (default: the domains of `PRISMGEO_ADMIN_EMAILS`), even with a valid pass and an entry under People. Public mail services never count, and with no domain known nobody can sign in. **If your admins sign in with a public mail address, or people come from several domains, set `PRISMGEO_TEAM_DOMAINS` before upgrading.**
- The Claude setup page no longer offers the shared token for use through the team address, where it never worked.

### Added
- **Guided setup.** The first client's wizard says what PrismGEO does and asks which country the buyers are in (until now the United States was used without saying so). A checklist on Overview and Today then leads to the first audit and the daily one, and goes away when all is done.
- **Guide**: every page, the words used and where to start, for the reader's own role. The **?** in the header explains the page you are on. New teammates get a welcome with three first steps.

### Fixed
- The wizard let you leave "What you do" empty and then refused at the last step without a field to fill in. It now asks there.
- People without access to settings no longer see setup steps they cannot do.
- Claude Desktop's settings path is shown for Windows and Linux too, not only for macOS.
- CI: jobs that GitHub gave up on because no machine was free are started again; a job that really failed never is.

## 1.0.0-beta.6 (2026-12-24)

### New

- **Team login, roles and an activity log.** With Cloudflare Access in front (`PRISMGEO_ACCESS_TEAM_DOMAIN`, `PRISMGEO_ACCESS_AUD`), several people can share one PrismGEO. The new **People** page gives each person one of eight roles and, optionally, only some clients; an admin can preview any role. The server checks the role on every page, API route and MCP tool, and changes, exports and refused attempts are logged. Without these variables PrismGEO stays a single-user app with no login. People are kept in `data/team.db`; the main database is unchanged.
- **Shared work.** **Today**, **Tasks**, **Requests** and **Reports**, comments on questions, answers and sources, and pages that update by themselves. Two people changing the same question or task are told instead of overwriting each other.
- **A queue for audits the team asks for.** They run one at a time, after the daily audit and only with what it does not need; questions answered in the last 24 hours or already asked for are left out.
- **A free address for the team** without a domain of your own: [deploy/team-gateway](deploy/team-gateway/README.md).
- "Prompts" are called **Questions** everywhere in the dashboard. Addresses, the API and MCP tools keep their names.
- **A monthly limit for SerpApi.** **Settings → Schedule → Spending → SerpApi searches, at most per month** caps searches across all pooled keys for the calendar month (0 = no limit). What is left is spread evenly over the days left, so the month never runs short; the dashboard shows today's share.
- **Per-engine routes in Hybrid mode.** Under the mode cards: **Use keys first for** sends chosen engines to their key routes (free quotas, then paid within the daily limit) before the browser; **Browser only for** keeps chosen engines in the browser and never spends a key on them. Useful to keep one capture method per engine across a reporting period.

### Fixed

- A cited page nested thousands of levels deep, made to hang a parser, is skipped instead of slowing PrismGEO down.
- Dependencies: Next.js 15.5.31, patched `hono` and `@hono/node-server`. Cited pages are read with `parse5` directly instead of cheerio, whose `domutils` has two high-severity advisories and no compatible fix.
- Follow-ups of the daily audit no longer start empty audits, listed as failed, while an engine's allowance for the day is used up. They look again two hours later, and engines with room are still asked.
- Other websites can no longer show the dashboard inside a frame (clickjacking).
- Stopping an audit takes effect during its pauses and waits, not only at the next question.
- Gemini answers are read again. Gemini now serves a second page layout (`section[data-test-id="model-response"]`) without the old `message-content` element; since mid-December every answer in that layout failed as "no readable answer" and fell back to paid routes. Both layouts are read.
- Gemini answers that "think" for more than two minutes are no longer cut off: while the stop button is still showing, the wait gets two more minutes.
- Look-alike warnings no longer count source links printed side by side ("brand.aiwww.rival.com") or a domain run into the next word ("brand.aiWhat it does") as another company's domain. Use **Re-check past answers** to apply it to stored answers.
- The "answers tailored to where PrismGEO runs" warning looks at the last 7 days, so an engine whose route was fixed stops being flagged for its old answers.
- parse5 (used through cheerio to read cited pages) is pinned to 8.1.1 or later, which fixes a high-severity denial-of-service advisory (GHSA-wp8c-jm64-5g84).
- A paid key whose account has no credit (OpenAI's 429 "insufficient_quota", or a 402 from OpenAI, Perplexity or Apify) is a spent allowance ("top it up"), remembered for 6 hours like an empty DataForSEO balance, instead of an unexpected error sent for every question. An answer, or saving a changed key, clears it.
- A model the provider has retired stops that route at once and names the setting to change (`PRISMGEO_OPENAI_MODEL`, `PRISMGEO_GEMINI_MODEL`, `PRISMGEO_PERPLEXITY_MODEL`). The default OpenAI model is now `gpt-5.4-mini` (`gpt-5-mini` was retired).
- A "verify you are human" check is shown under the bell even when every key route behind the browser is refused too; a "429" in a key's reason no longer reads as a rate limit.
- An ordinary word used as a competitor's domain name (for example "respond" from respond.io) no longer counts as a mention of that competitor; prose like "if you can respond promptly" was being counted. Use **Re-check past answers** to apply it to stored answers.

## 1.0.0-beta.5 (2026-12-10)

### New

- **Cost ladder: free first, paid last.** In Hybrid mode every question goes to the cheapest route that can answer it now: the browser on this computer within its safe budgets, then free key allowances (SerpApi's free plan, a Gemini AI Studio key), then paid routes cheapest first (DataForSEO, OpenAI, a Perplexity key, Apify), at most **Settings → Schedule → Spending → Paid answers, at most per day** (default $0.50; 0 = never pay). Each answer records what it cost.
- **Several keys per service.** Every key field in Settings → Engines & access is a list: add free accounts or extra logins one by one. Each key is its own route, tried in order; a refused, rate-limited or empty key hands over to the next.
- **Pooled SerpApi plans.** Each SerpApi key's searches are spread up to that account's own renewal date (SerpApi renews each account on the day it was opened); the key renewing soonest is spent first so nothing lapses; one small reserve is kept for the whole pool. Optional **Use up SerpApi's searches by day** (1–28) spends them before a monthly report.
- **Accounts and keys at a glance.** Settings → Engines & access opens with a table of every engine: the signed-in browser account in use, how many keys work, and the order an audit tries them. Each saved key shows its status: SerpApi plan, searches left, renewal date and today's share; DataForSEO balance; Gemini, OpenAI and Apify keys checked free of charge. The signed-in accounts panel is on the same tab.
- **Several DataForSEO logins.** An empty balance on one login moves to the next; an empty balance is remembered for 6 hours, so audits stop sending questions that would be refused.

### Fixed

- Google AI Overviews and AI Mode use SerpApi before DataForSEO, so the paid balance goes to ChatGPT and Gemini.
- An empty DataForSEO balance is a spent allowance ("top it up"), not a rejected key; in Hybrid mode the browser takes the engine back and the question is asked there.
- Questions held back because today's allowances are used are shown as **waiting**, not as failed audits; engines left out of recent audits say when they last answered instead of "not run yet".
- When every key route is spent, the reason names each of them (for example SerpApi's share for today and an empty DataForSEO balance), not only the last one tried.
- A browser block followed by spent key routes is recorded as a block (counted, shown in engine health, followed up later the same day).
- The daily schedule follows up engines held back by their limits instead of losing the day.
- Gemini's "I seem to be encountering an error" reply is rejected instead of stored as an answer; Google's "[Highlight start]" markers are removed from stored answers.
- ChatGPT's new chat markup (30 November) is read again; every question had been reported as not accepted.
- The autopilot and calibration are no longer held by an audit left "running" by a process that stopped; the autopilot waits only for human checks, not for expired-sign-in notices.
- The background service keeps its port after a restart.
- Forgetting a signed-in account asks first; Connect is disabled on a server without a screen; wording for modes, keys and capture methods is the same on every page.

### Maintenance

- Dependencies updated (Next.js 15.5.29, React 19.3, Playwright 1.65.1); the Docker image uses Playwright 1.65.1.
- `cross-spawn` is pinned to 7.1.1 or later (Windows command-injection advisories in the MCP SDK's dependency).
- GitHub Actions moved to their current majors, all on Node 24.

## 1.0.0-beta.4 (2026-11-03)

### New

- **Autopilot** (Settings → Schedule): keeps auditing by itself for days or weeks until every engine has answered every active question, within each engine's safe limits; skips engines resting, waiting in the bell or refusing questions and retries them later; survives restarts; reports when coverage is complete.
- **SerpApi's monthly searches are rationed**: the plan's remaining searches come from SerpApi's account endpoint (free), 10% is kept in reserve, the rest is shared out per day over the month, and every request is metered (new reason `api_budget_reached`). SerpApi is spent only where no free route exists (Google AI Mode) or when Google's browser route is blocked.
- **Approximate location for Google** (as valentin.app does it): browser searches carry Google's location signal (uule, gl, hl) and count as in your market, labelled `locationApproximate`. Calibration now measures how close they are instead of gating them (except for "Only search from here").
- **Stop audit** in the audit dialog (and `POST /api/crawl/stop`).
- **Desktop notifications** on macOS and Linux when an engine needs you and when coverage is complete (Settings → Schedule, or `PRISMGEO_NO_NOTIFY=1`).
- **Keeps running by itself**: `pnpm service:install` runs PrismGEO in the background, starts it at login and restarts it if it stops (macOS, Linux, Windows).
- **Engine switches** in Settings → Engines & access; a switched-off engine never runs, from the audit dialog, the bell's Resume, the schedule, the autopilot or Claude (MCP).
- **"Unanswered" audits show the real gap counts** per engine before starting.

### Fixed

- **Calibration** no longer wastes searches: its repeat search skips SerpApi's cache (a cached copy made the noise floor a meaningless 100%) and both reference searches come from the reserve.
- ChatGPT goes straight to a logged-out page for 24 hours after its signed-in session ignores a question (one visit per question instead of two).
- Markdown escapes ("e\-commerce") no longer appear in SerpApi AI Mode answers.
- SerpApi metering: parallel requests can no longer overspend; a renewed plan starts a fresh share; calibration spends from the reserve, not the day's audit share.
- Autopilot: never reports "complete" with every engine off; never overlaps the schedule or a calibration; an engine whose browser rests is sized by its key route's allowance; an engine that got no answer in a step waits an hour (no empty audits in a loop).
- "No AI Overview" counts as covered; questions that failed recently go to the back of the queue.
- Budgets check the daily cap first, count only browser attempts, and include calibration's Google searches.
- The dashboard no longer turns into a browser error page when PrismGEO is unreachable; Settings warns before leaving with unsaved edits and never saves half a form; wizard competitor errors appear on the right step in plain words; validation messages read naturally; length limits are checked as you type; API requests with unknown fields are refused.
- Engines page fits a phone screen; Answers has a Search button; persona labels read "CRO", "Head of growth".
- Generated capability questions read correctly ("…that is HIPAA ready?").
- The Claude connector (stdio) answers malformed input with JSON-RPC errors; Windows gets a working Claude Desktop config; install.ps1 keeps its window open on errors.
- Reports: accurate wording for questions not asked; clearer export errors.
- Quieter install: no lint or SQLite warnings during the build.

## 1.0.0-beta.3 (2026-11-02)

### New

- **One-command install.** `install.sh` / `install.ps1` (or `pnpm bootstrap` in a clone) checks Node.js, installs dependencies and the crawler's browser (with system libraries on Linux), creates `.env`, builds, and prints the dashboard URL and the Claude (MCP) configuration. `pnpm start` loads `.env`, builds or installs the browser when missing and moves to the next free port. Docker images are published for amd64 and arm64 (`ghcr.io/iliassami/prism-geo`), and compose uses a named volume (no permission changes on any OS).
- **Notification bell for steps only a person can take.** When an engine shows a "verify you are human" check or needs a sign-in, that engine waits (15 minutes by default, `PRISMGEO_PERSON_WAIT_MIN`) while the others keep running, and the bell shows the request. **Open window** opens the crawler's own saved profile so you complete the step yourself; the waiting question is then asked again and the audit finishes without errors. Questions not asked in time stay on the request and **Resume** asks exactly those. PrismGEO never answers a check itself. Optional desktop alerts. A completed check is kept in a logged-out "visitor" profile for later logged-out runs.
- **Free engines are never exhausted.** Researched per-engine limits for free browser use: pauses of 1–5 minutes, hourly and daily caps per engine (e.g. Google 8 an hour and 30 a day) counting every question sent from this computer, and longer rests after blocks where blocks last longer (Google 6 → 48 h). Over the hourly cap an engine waits inside the audit; at the daily cap the rest is asked later. **Settings → Schedule → Pacing → Fast** keeps the old pace for your own proxy or paid accounts.
- **"Unanswered" audits** ask each engine only the questions it has never answered (also `scope: "gaps"` on `/api/crawl/start`), so coverage gaps between engines close.
- New failure reasons: `waiting_for_person`, `not_accepted` (the engine's page ignored the question), `budget_reached` (paused to protect free access).
- `/api/health` reports the version, Node.js and database schema.

### Fixed

- **ChatGPT signed in** ignored questions from the automated browser (and a first-use "Temporary chat" dialog covered the composer): the dialog is closed and, when the session still does not take the question, it is asked logged out and stored as a logged-out capture.
- **Copilot** moved to copilot.com with a new composer; the landing page's own Sign in resumes the saved session. Runs where its page keeps the question unsent are reported as `not_accepted` (stopping after two in a row) instead of "no readable answer".
- **Measurement:** a tracked name inside another tracked name ("Acme" in "Big Acme") no longer counts for both; "Acme-powered", "Acme/Shopify" and "@Acme" are counted; short or everyday-word names ("Front", "Loop") must match their capitalisation; look-alike domains are matched at label boundaries and the brand's own country domains are not flagged; marketplace listings no longer mark every page of the marketplace as a competitor; percentages say whether they are per-question averages; engine averages skip engines without answers; passage reuse no longer drops short product paragraphs that mention "sign up".
- **Reliability:** saved browser profiles are never opened by two things at once; one engine's error no longer ends the whole audit; a rejected key stops that engine instead of failing every question; check windows count as cleared only after a real page load and a few clean seconds; calibration cannot start twice; sign-in windows use the proxy.
- **Dashboard:** Calibrate works again (it was refused by the JSON check); Settings never saves empty keys after a failed load; API requests from other sites are refused for every method; the proxy password is kept only for the same proxy host; one shared poll for the bell; local times without hydration errors; clearer error states on Settings, Engines, Competitors and the client switcher.
- **Claude connector:** slow SQL queries are really stopped; report filters (engine, batch) apply to every number; audits of more than 50 runs need confirmation; answer text is marked as untrusted content; ids from another client are refused.
- Test fixtures and examples use fictional companies only.

## 1.0.0-beta.2 (2026-10-31)

### New

- **Search location**: every route asks from one chosen country (then a language spoken there), checked before each audit. Each answer records where it was asked from. Google routes can use a city, state or postal code from Google's own geotargets list, with Google's `uule` location signal in the browser.
- **Calibration**: checks whether this computer's Google answers match answers asked from inside the chosen country. It starts by itself once DataForSEO or a large SerpApi plan is saved (on a small SerpApi plan, when you ask).
- **Google AI Mode** as an engine, through SerpApi or Apify's AI Mode actor. One engine registry now drives the whole app.
- **Signed-in personas**: several signed-in accounts per engine, each labelled; ChatGPT answers come from Temporary Chats.
- **Untracked companies**: Competitors → "Also named by the engines" suggests companies the answers name that you don't track yet.
- **Answers tailored to the wrong market** are flagged when an engine localises to where PrismGEO runs instead of the market you measure.
- **Reports** compare the sites AI Overviews cite with Google's organic top 10 from the same search.
- Paid routes run in parallel; browsers stay one page at a time.
- **DataForSEO as a capture provider** (Settings → Engines & access → Data provider): one `login:password` credential answers ChatGPT and Gemini with what their interfaces showed, Google AI Overviews from the results page (asynchronous Overviews included), and Perplexity through the Sonar API, in the market and language you choose. Answers are stored as `provider` (Perplexity: `api`) with their cost and model; provider errors map to the usual failure reasons.
- **PrismGEO Capture browser extension** (`apps/extension`): save the answer you are looking at in your own ChatGPT, Gemini, Perplexity, Copilot or Google account, matched to a tracked question or added as a new one. Read only on click, previewed before sending, sent only to your server with its own token (Settings → Engines & access → Capture by hand). Stored as `manual` and excluded from engine health.
- **Download report** on Overview: a shareable Markdown summary with results by engine and by buyer stage, failures, brand-confusion warnings, the biggest gaps and the method.
- **Re-check past answers** (Settings → Competitors): re-derive mentions and stance for stored answers with the current competitors, aliases and rules.

### Fixed

- Generated questions no longer repeat the audience ("for online shops for small online shops", "a small small online shop").
- `pnpm start` and `pnpm dev` work in Windows' default shell.
- Engine blocks are remembered across audits: the browser route rests for 1, 3, 6, 12, then 24 hours after repeated blocks instead of searching straight into an active block, and a key or provider answers meanwhile.
- A signed-in account's usage-limit dialog counts as a block, not a missing answer. A signed-in session counts only when the service's own sign-in check confirms it.
- Failures are grouped with the fix that works for each engine.
- Gemini's "I encountered an error" reply is recorded as an engine error instead of stored; a domain written inside a sentence stays in the answer text; stance no longer credits the product being replaced ("Best X alternatives") and recognises more recommendation phrasings.

## 1.0.0-beta.1

The first public beta. PrismGEO is usable for day-to-day tracking, but expect rough edges: engines change their pages often, and the database schema may still change between beta releases (migrations back up the database first).

### What it does

- Asks ChatGPT, Gemini, Perplexity and Google AI Overviews (and Microsoft Copilot with a signed-in session) the buyer questions you track, through logged-out or signed-in browser sessions or official APIs, and stores the answers they actually return.
- Measures how often each engine names and cites your brand and your competitors, with 95% ranges for small samples, and lists the prompts you lose and the sources engines rely on.
- Records failures (blocks, rate limits, no AI Overview) with a reason instead of counting them as answers.
- Rolling daily audits, a command-line crawler for cron, CSV and JSON exports, database backup.
- An MCP connector so Claude (Desktop, Code, claude.ai) can read the data and start audits.

### Measurement accuracy

Tested against realistic answers in each engine's style, labelled by hand: entity-level errors dropped from 28 of 37 checks to 1 (by design: a brand named in the question gets no rank).

- Vendor names that an engine links are kept in the answer text; citation labels and raw URLs no longer count as mentions.
- One shared matcher for the crawler and the reports: dash and space variants of names ("Hoop – AI" = "Hoop - AI"), accents and case ("Équipe Délice" = "equipe delice"), no matches inside URLs, and marketplace or review hosts (App Store listings, G2) never turn into names.
- Stance reads every mention in its own clause, handles negation ("not expensive", "no major drawbacks") and lets an explicit recommendation outweigh a caveat.
- Engine error and rate-limit pages are rejected instead of stored as answers; answers cut off mid-stream are retried.
- A company named in the question is excluded from its own mention rate, and questions that name your brand are reported separately and never shown as a loss.
- Ranges are computed per question (answers to the same question are correlated), so small samples get honestly wide ranges.
- New: brand accuracy (answers that confuse you with a look-alike domain), question coverage per engine, the AI Overview rate, and a warning when an engine's answers mix capture methods.
- Reused passages are only stored when the answer shares phrases with the page, with the answer sentence kept alongside.
- Blocked engines no longer bias results toward the first questions: each engine asks in its own shuffled order, the daily schedule picks the stalest questions per engine, and an audit no longer waits on engines that are all cooling down.
- The question generator writes grammatical, natural questions from a short category, covers capabilities, pricing and buyer symptoms, and never puts your domain in branded questions.
- Entities are tracked by id, so renaming a competitor keeps its history; paused competitors and questions are left out.

### Product and design

- New brand: logo, favicon, social preview image and a violet palette, with one colour meaning per role (you, competitor, third party) and red, amber and green reserved for status.
- Pages agree with each other, navigation names match page titles, and every failure is explained in plain words with the next step, the same way in the header, Overview, Engines and the audit dialog.
- Accessible by default: text at least 12px with WCAG contrast, 36px controls (44px on touch screens), named controls, focus management in dialogs and the mobile menu.
- Phone and tablet layouts, a full-screen answer drawer, readable markdown answers, Sources grouped by page or site, loading, error and not-found pages.
- Each browser keeps its own selected client; edits always name their client.
- Category and "what makes you different" are editable; the daily schedule runs in your time zone.
- Database upgrades are versioned and automatic, take a backup first, and keep existing history visible; database and log files are private to their owner.

### Security and operations

- Next.js 15.5.28, which fixes the image optimizer remote code execution and the Server Actions denial of service in earlier 15.5 releases. The image optimizer is also turned off, since PrismGEO serves no optimized images.
- The Host allowlist now also covers `/_next/image`; only `/api/mcp` itself is exempt (not `/api/mcpx` and similar), and `0.0.0.0` is no longer an allowed host name.
- MCP `query_database` runs in a worker thread with a 500-row cap and a time budget, accepts a single SELECT/WITH statement, and refuses any query that would read the settings table (API keys, connector token), however it is written.
- The MCP `start_crawl` tool runs in the server that receives the call; the stdio connector's default URL follows `PRISMGEO_PORT`.
- API keys are shown as their last 4 characters at most, and the proxy password is never sent back to the browser.
- Every API route validates its input and answers errors as `{ "error": "..." }` without database messages or file paths. Invalid prompts or competitor domains are refused with the field at fault instead of being dropped silently; the setup wizard accepts prompts as text or as objects.
- API routes act on the client named in the request (`brandId`), else the client selected in that browser, else the server-wide default, and refuse a client that no longer exists.
- Backups are streamed (no size limit), made with `VACUUM INTO` next to the database, and flagged as containing secrets. CSV exports include the engine and the question, contain every row, and open correctly in Excel.
- Docker: multi-stage image running as the unprivileged `pwuser`, health check, init process, production dependencies only; secrets and local data are excluded from the build context.
- CI: lint, type check, tests, build, a dependency audit, Node 22.13.0 and 24, a Docker build and a Playwright version drift check.
- Removed unused dependencies with known advisories (`drizzle-orm`; `zod` from core) and moved to patched `undici`, `postcss` and `zod`.

### Known limitations

- No login: run it on localhost or behind your own authentication.
- Secrets are stored unencrypted in `data/`.
- Signed-in sessions (required for Copilot) need a desktop with a screen; they are not available in Docker.
- Browser capture depends on each engine's current page layout and can break when it changes.
