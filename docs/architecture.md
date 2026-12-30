# Architecture

## Purpose

Lemonn News CMS will research financial news, generate article drafts with AI, let an authorized
admin review them, and publish approved articles to the Lemonn public website.

## Current state

The dashboard and the full research pipeline exist as a prototype: discovery, ranking, claim
verification and drafting. Runs live in PostgreSQL (`ResearchRun` table via Prisma,
`run-store.ts`): the run snapshot in `data`, the official evidence passages for drafting in
`evidence` (never returned by the API). `POST /api/research` only creates a run. Every step goes
through `stepOnce` (`pipeline.ts`): take the run's lock, do one bounded piece of work, save it,
release: discover → rank → verify 3 stories per step → draft 2 per step → completed. Who calls it
depends on `RESEARCH_DRIVER`: `browser` (default) — the owner's dashboard calls
`POST /api/research/[runId]/step` in a loop; `worker` — cron-job.org (free) calls
`GET /api/research/tick` every 5 minutes, Monday to Friday 08:00–20:55 IST only, so the database
sleeps the rest of the time (Neon Free: 100 CU-hours a month) (`CRON_SECRET`; a Vercel Pro cron could call it every minute instead), which runs steps of the
active run for up to 2 minutes (`driveRun`). A second cron-job.org job calls `GET /api/research/feeds` (same `CRON_SECRET`) hourly on weekday nights (21:00–07:00 IST): it only reads the official feeds, because NSE's announcements feed keeps just its latest ~185 entries and evening filings had scrolled off by the morning run; it never starts or drives a run, and at about 5 CU-hours a month keeps Neon Free's budget; an open page keeps driving too (the run's lock lets one step run at a time). With no run going, the
tick starts the scheduled run that is due (`schedule.ts`: `RESEARCH_SCHEDULE` times in IST, the
admins' default sources, up to an hour late, once per slot via the `ScheduledRun` table, at most
`RESEARCH_SCHEDULE_MAX_PER_DAY` a day, skipped when someone's run is going) or resumes a
scheduled run that stalled because ticks came late (within 3 hours, at most 3 times; never one a
person stopped). Every authenticated tick is recorded (`WorkerTick`); the Runs page shows admins a
Background card (worker mode, schedule, next and last scheduled run, when the trigger last called,
with a warning after 15 minutes of silence in worker mode) and an API usage card (Tavily and Gemini
attempts today, 7 and 30 days, by step, from the operation journal; `background.ts`). In worker mode
the dashboard says research continues with the page closed and shows the next scheduled run. The lock (`stepLockUntil` +
`stepLockToken`) uses the database clock and a random token, is renewed while a step works and
expires 90 s after its holder dies; every save made during a step (run snapshot, evidence,
off-topic) lands only while the token is still the step's, and a step starts no new story or
draft once the run is cancelled or its lock is taken over. A cut-off step is repeated by the next
one. Every Gemini and Tavily request is an operation in `OperationResult` (`operations.ts`): each
HTTP attempt is reserved against the stage's budget in the database before it is sent, so spend
survives crashes, and a completed request is reused when a step is repeated; drafts are saved as
soon as Gemini returns them. Design and Vercel requirements:
[phase-1/ARCHITECTURE.md](phase-1/ARCHITECTURE.md). A run belongs to the account that started it: only that account's pages (or an admin's) drive, retry or cancel it; everyone else's pages watch it. `/runs` manages runs: admins every run, team members the runs they started (the API enforces the same; only admins delete runs from before accounts). Stop a running one, resume a stopped, cancelled or failed one where it stopped (`prepareResume`), or delete one with its articles. Each page has one job (Dec 2026): a run's pages are `/runs/[runId]` (overview: progress and cancel), `/runs/[runId]/stories`, `/runs/[runId]/verification` and `/runs/[runId]/off-topic` (the old `/research/[runId]` redirects there); its drafts are on `/articles/runs/[runId]` (a card per run on `/articles`), API usage and spending on `/usage`, and Settings (admins) holds `/settings/sources`, `/settings/users` and `/settings/schedule` (the background worker, schedule and trigger); the old `/admin/*` addresses redirect. Closing the tab pauses a run; reopening it within 30 minutes resumes it. After 30 minutes without progress it is stopped for good (`getRun`), so an old run is never resumed on a stale window. Discovery reads
publishers' Google News sitemaps (config in `src/features/research/sitemaps.ts`) or, for sources
without one, searches Tavily. It keeps stories from the last 24 hours on 7 topics (`src/features/research/topics.ts`): a title keyword decides; the publisher's keyword tags or a search excerpt count only in a business section, and non-finance sections are dropped. At most 200 per source; the dropped stories (newest 100 per source) are saved in their own column and listed on the research page when opened. Admins choose which sources are on by default (`/settings/sources`, `SourceSetting`); the dashboard switches change one run. Publisher fetches go through
`src/lib/safe-fetch.ts`. Step 4 (`rank.ts`, weights in `rank-config.ts`) then drops undated and
non-article items, merges duplicate reports, skips stories an earlier run already took through verification (`seen-stories.ts`: the `SeenStory` table, every report's canonical URL for 3 days, or the same headline of 5+ words within a day; a run never skips its own, failed stories are retried, and rows are recorded after each saved step), scores candidates with rules (announcement > topic = coverage, up to 5 publishers > recency, minus noise penalties), keeps each publisher's top 20 and, when
`GEMINI_API_KEY` is set, adds a Gemini relevance screen (`gemini.ts`), falling back to rules
only. The screen comes before each publisher's cap of 20 (`perSourceCap`; since Dec 2026, so the places of stories Gemini rejects go to that publisher's next news): each publisher's best 40 by rules score are screened, at most 200 stories a run. Official feeds (`official-index.ts`): the cron tick reads the SEBI, RBI, NSE and BSE feeds (the exchanges unless `OFFICIAL_FEEDS_EXCHANGES=0`) into the `OfficialDocument` table, each feed at most every 15 minutes (NSE announcements on every tick: the feed holds only its latest ~185 entries, mostly fund NAV notices), kept 10 days; SEBI's date-only `pubDate` ("26 Oct, 2026 +0530") is read as midnight IST (before Dec 2026 every SEBI entry was skipped); `/settings/sources` shows each feed's last read, its error and its entries from the last 24 hours (lookups only reach 3 days back); a lookup table for verification, and since Dec 2026 also a discovery source (`official-discovery.ts`): each run's discovery reads the feeds and adds their important entries in the window as stories (publisher SEBI, RBI, BSE or NSE; routine filings such as trading windows, certificates, newspaper copies, daily RBI market operations and SEBI orders against individuals are listed as off-topic). Verification reads such a story's own document (often a PDF) instead of a news page, and the ranking keeps it although it is a PDF. Sources (Dec 2026): eight news sites (Moneycontrol, ET, Business Standard, CNBC TV18, Mint, Financial Express, Business Today, Bloomberg) and the four official sources, all on by default; admins can switch any off on `/settings/sources`. Reuters was removed as a discovery source (paid search, mostly global news) and Zee Business (its sitemap refuses our server, 403); both Reuters and Bloomberg are searched for independent corroboration. Each verification pass reads the feeds first (so it works without the cron), and a SEBI or RBI claim (a company filing claim too, when the exchange feeds are on) is looked up in the index before any web search: the best entries from 3 days before to 1 day after the story whose subject shares ≥30% of its words with the claim and headline (a filing's subject must name the company) are read, their text cached on the entry; a current official page found there skips the Tavily searches for that claim (`officialIndexHits` in the run counts). If the index misses or fails, the existing search path runs. Company list (`companies.ts`, `Company` table): admins import NSE's equity list (EQUITY_L.csv) on `/settings/sources`; a company's official website, once validated by verification, is saved on it and reused by later runs instead of searching again; and an unlisted subsidiary in `LISTED_PARENTS` (e.g. Jio Platforms → Reliance Industries) is checked against its listed parent's exchange filings (the exchange search asks for the parent; the parent's letterhead counts as the subsidiary's filing). Key claims (Dec 2026, `KEY_CLAIMS`): only the headline's claim and the next 2 most important (never a forecast unless it is the news) are searched for and decide the story's status; the other material claims are marked `supporting`, matched against the evidence those searches found (no searches of their own) and drafted by their own status, but never hold the story (14 Dec 2026: a Carlsberg India IPO story was held by last year's profit figure). On sebi.gov.in, which hosts every issuer's documents, a document counts as a company's official source only if it names the company (any case; the company list's full name counts, e.g. State Bank of India for SBI): another issuer's corrigendum had been shown as Carlsberg India's. Verification report: extraction returns up to 6 claims, each with its basis (fact, attributed, forecast, opinion; opinions are shown but never checked) and event date as written, and the source the story credits (`originalSource`, shown next to the discovery publisher). Each claim keeps `searchPlan` (every place looked: official index, exchange filings, company website, regulator sites, with found / nothing / failed / skipped and why) and `calculations` (the gate's deterministic checks, figure by figure plus deal stage, basis and period, and direction, against the official passage that decided its status); each story keeps the pages it could not read (`retrievalFailures`). All shown in the dashboard's verification details; absent in older runs. Story warnings (`flags.ts`, after the gate; they never change a status): old news (the supporting official source is dated 7+ days before the story), a headline figure or superlative ("record", "biggest") the official passages don't contain, every material claim attributed and none verified, and an order the official source calls only a letter of intent or L1 status. The gate itself checks order vs letter of intent (`orderFirmness`: a won order isn't verified by an LoI or lowest-bidder text; a letter of award or purchase order counts). An unverified attributed claim says to report it as attribution. Independent sources merge reports crediting the same news agency (PTI, Reuters…), and reports crediting the lead story's agency don't count. Known authorities include the major central banks (Fed, ECB, BoE, BoJ, PBoC, SNB, RBA, Bank of Canada), the US BEA and Treasury, the IMF, World Bank, ADB and OPEC. Gold set (`gold.ts`, `tests/gold/`): an admin exports any checked story from its verification details (`GET /api/research/[runId]/gold?candidate=`) as a case holding its claims, the AI's evidence links, the evidence records and the passages the matcher saw; an editor corrects `expected` to the true result and saves it in `tests/gold/cases/`. `gold-set.test.ts` replays every case through the gate and story warnings (no provider calls) and prints story, claim and warning accuracy; a case the code is known to get wrong carries `knownMiss`. Step 5 (`verify.ts`) checks the top candidates' material claims (`verifyOrder`: since Dec 2026 a story Gemini judged unverifiable (a preview, price move or remark; `checkedAutomatically`) is never in the verified places and is checked only to reach DRAFT_MIN or when an editor asks, except a regulator's or exchange's own feed story; verifiable first, then the most trending on Google News (measured at the end of Step 4 for the 30 stories verification may reach, `TREND_BEFORE_VERIFY`; the Gemini screen names each story's `subject` for that lookup; unmeasured stories after), then rank, at most half of the places for results stories; an editor can send any other story with "Verify this story") against
the responsible organisation's official source (exchange filings, company or regulator site;
domains resolved in `official-domains.ts`), reading pages/PDFs through `safe-fetch.ts` (`unpdf`
for PDFs). Exchange filings are found through Tavily (searched again in the filing's own wording
when the first search finds no recent one); filings and pages whose URL dates them long before the
story are not read. A website counts as an organisation's own only if its name matches (one-word
names also need the model's hint; game/media domains never), or it is in the known list of
regulators and market bodies. Figures match across crore/lakh/million/billion to the claim's
rounding (a filing's 633.27 million is the news' ₹63.33 crore). The excerpt the matcher sees includes the document's unit statement, its table's column dates and the table rows where a claim's amounts appear in any unit. A percent change the filing doesn't print must compute in the claim's direction and, when the claim says YoY or QoQ, from that column; the period (quarter, half-year, nine months, year) must match; and a passage that states the opposite (a decline for a rise, a loss for a profit, the other basis) marks the claim conflicting ([phase-1/ARCHITECTURE.md](phase-1/ARCHITECTURE.md), "Financial claim checks"). Share-price moves are not checked.
Claim and story statuses are decided by application code (`gate()`), never by the
AI; "Core verified" means every high-importance claim is verified. Verified stories are queued for drafting by an evidence score (`draft-score.ts`, at most
`DRAFT_TARGET`). While fewer than `DRAFT_MIN` (5) meet the evidence bar, verification continues
down the ranking (up to 8 extra stories), but only when at least a quarter of the stories checked had a claim officially confirmed. Every other partially verified story is queued too:
its draft states verified claims as fact and attributes partially verified ones ("according to
media reports"), lists them for the author, and is never marked ready for review. Step 6 (`draft.ts`) has Gemini write an original article from verified claims
and their official evidence only, then runs deterministic checks (`draft-checks.ts`). The model
also gets each claim's basis (forecasts written as expectations, attributed claims kept attributed)
and event date, and the story's verification warnings with rules to follow them. A story with any
warning is never "ready for review" and its draft lists the warnings; `no_hype` (blocking in the
article editor) fails a superlative ("record", "biggest", "historic") the claims and evidence don't use.
`POST /api/research/[runId]/verify` and `/draft` prepare a retry of only failed or unfinished
stories; the step loop then runs it.
The source list is fixed in `src/features/dashboard/data.ts`; each source's default on/off is the
admins' choice in `SourceSetting` (`source-settings.ts`), else the code default.

Editing: an editor opens a draft from the dashboard (`Edit`), which creates an `Article` row: a
working copy of the AI draft (the run's draft stays untouched). `/articles` lists articles across
runs; `/articles/[id]` is the editor (`src/features/articles/`): headline, summary, a Markdown
subset body (headings, lists, quotes, bold, italic, rendered as React elements, never raw HTML),
SEO fields, category and tags, beside a fact sheet of the story's claims and evidence. Every save
re-runs the draft checks against the story's evidence (`checkArticle`). Status: `draft` →
`ready` (figures, copying, advice and hype checks must pass; a partially verified story also
needs the editor's confirmation, and so does a story with verification warnings) or `rejected`
(with a reason); editing a ready article returns it to `draft`. Saves carry a `version`, so a
stale tab gets 409 instead of overwriting. Every change of text or status writes an
`ArticleEvent` in the same transaction (created, saved, ready, rejected, restored, reopened; who,
when, the version, and the reason or confirmations): the editor shows it as History, and
`/articles` shows who approved each ready article.

Accounts (`src/lib/auth.ts`, `roles.ts`): there is no self sign-up. Admins add accounts on
`/settings/users` (Add user: name, email, role and a temporary password, ≥ 10 characters,
scrypt-hashed, `password.ts`); the first admin of a new deployment is added with
`node scripts/add-user.mjs`. Admins change roles on `/settings/users` (not their own, so an admin always remains): `admin` (everything),
`team` (run, cancel and retry research; edit articles and mark them ready or rejected), `user`
(view only; a read-only page polls a run instead of driving its steps, so it never spends API
credits). A session is a random cookie token whose SHA-256 is the `Session` row id: 7 days idle
(sliding), 30 days at most; signing out deletes the row, and changing the password ends the other
sessions. `proxy.ts` only checks that the cookie exists; every page calls `requireUser` and every
API route `requireApi(permission)` (401 when signed out, 403 when the role lacks the permission).
Sign-in attempts are limited per email and per IP (`LoginAttempt`). Runs record who
started them, articles who last saved them. Forgotten passwords: the app sends no email, so an admin
sets a new password on `/settings/users` (`setPassword`, not their own) and tells the person; that
ends all of the account's sessions. Someone left: an admin deactivates the account on `/settings/users` (`setActive`, never their own, never the last active admin): every session ends at once, sign-in says the account is deactivated (only after the right password), and runs and articles keep their name. Reactivating restores sign-in.

Not built yet: the cron schedule itself (`vercel.json`, needs the Vercel Pro plan; until then runs
advance only while the dashboard is open), adding or removing sources (only their defaults can be changed), publishing and the audit log.

**Database limits (Neon Free: 1 GB storage, 100 CU-hours compute, 5 GB transfer a month).** The
tick runs only in working hours (above). A page watching a run polls `GET /api/research/[runId]`
every 10 s with `?since=<X-Run-Version>`; when nothing was saved since, the answer is 204 from three
small columns instead of the whole run (`unchangedSince` in `run-store.ts`). Every 3 days, on the
first tick of the day, `cleanupOldRuns` (`retention.ts`) deletes the runs from before the most
recent earlier day that had runs (normally yesterday; Friday on a Monday), with their articles and
images; posts already in WordPress stay there, and a run still going is never deleted. Drafts, articles in
editing and approved articles not yet sent go with their run, whatever their state (until 21 Dec
2026 a run with such work was kept up to 14 days, and only opening a draft was enough to keep it). Deleted runs'
provider-call records stay with a null run link (results emptied) so the usage card and the Tavily
monthly budget still count them, until they are 40 days old. The last cleanup is the `cleanup` row
of `WorkerTick`.

**Dashboard.** The cards at the top count, across every run, articles in editing, approved and
still to send, and sent to WordPress since midnight IST (`articleCounts` in
`features/articles/store.ts`); each opens the matching `/articles?view=` filter. Below them,
"Not reviewed yet" lists drafts of runs since yesterday that nobody has opened
(`listUnreviewedDrafts`), so a newer run never hides an older run's drafts. The source switches
fold away under "Sources for this run"; scheduled runs always use the admin defaults.

## System boundaries

```text
┌──────────────────────────┐        ┌──────────────────────┐
│  Lemonn News CMS (web)   │        │  Research worker     │  planned
│  Next.js, cms.lemonn...  │◀──────▶│  separate process    │
└────────────┬─────────────┘ queue  └──────────┬───────────┘
             │                                 │
             ▼                                 ▼
      ┌──────────────────────────────────────────────┐
      │  CMS PostgreSQL (own database, own creds)    │
      └──────────────────────────────────────────────┘
             │
             │ authenticated publishing API (planned, needs approval)
             ▼
      ┌──────────────────────────┐
      │  lemonn.co.in (existing) │   never touched directly
      └──────────────────────────┘
```

- **Separate repo, database, credentials and deployment** from `lemonn.co.in`.
- The CMS never connects to Lemonn's production database. Publishing happens only through an
  approved, authenticated API.
- Long-running work (crawling, AI calls) runs in a separate worker, never in Next.js request handlers.

## Components

| Component       | Responsibility                                 | Status                     |
| --------------- | ---------------------------------------------- | -------------------------- |
| Web app         | Admin UI, server actions, input validation     | Prototype                  |
| Database        | CMS data via Prisma + PostgreSQL               | Runs, articles, users      |
| Authentication  | Email/password accounts, roles                 | Built (own accounts)       |
| Job queue       | The `ResearchRun` row + its lease (PostgreSQL) | Built (no queue service)   |
| Research worker | Fetch approved sources, dedupe, verify, draft  | Cron tick or browser steps |
| Publishing      | Push approved articles to Lemonn via API       | Planned                    |

## Planned data flow

1. Admin manages an allowlist of approved news sources.
2. Admin (or a schedule) enqueues a research job.
3. Worker fetches recent news from approved sources only, deduplicates and ranks stories.
4. Worker verifies claims against primary sources and generates evidence-backed drafts.
5. Admin reviews, edits, approves or rejects drafts in the CMS.
6. Approved drafts are published to the Lemonn website via the publishing API.
7. Significant actions are recorded in an audit log.

## Code layout

```text
src/
  app/            Next.js routes (App Router): dashboard, research, runs, articles, admin
                  (users, sources), account, login; API routes (api/research,
                  api/articles, api/sources)
  components/     Layout and shadcn/ui components (ui/)
  features/
    articles/     Article editor, list, Markdown renderer, article store
    dashboard/    Dashboard UI and the default source list (data.ts)
    research/     Research pipeline: discovery, rank, verify, draft, run store
  lib/            Shared utilities (auth.ts, roles.ts, password.ts, db.ts, env.ts,
                  safe-fetch.ts, pool.ts, utils.ts)
  proxy.ts        Redirects requests without a session cookie to sign-in
  generated/      Prisma client (generated, gitignored)
prisma/           Schema and migrations
tests/unit/       Vitest
tests/e2e/        Playwright
```

## Security principles

- Secrets live only in server environment variables; never `NEXT_PUBLIC_`.
- Validate all external input with Zod at server boundaries.
- Every page and API route checks the session and the role on the server; the proxy is only a
  fast redirect. Only admins add accounts; read-only users can see drafts.
- The worker must treat fetched web content as untrusted: domain allowlist, SSRF protection,
  timeouts and rate limits.

## Verification and drafting toward the goal (Dec 2026)

The 11 Dec 2026 run checked 40 stories and verified none: the first stories used the run's Tavily share and the rest were checked without searches. Since then (`verify.ts`, `event.ts`):

- **Tavily per story.** Each story may use an even share of the pass's searches (since 17 Dec 2026 the pass may use what is left of the month) (`storySearchCap`: the share ÷ `NEWS_RESEARCH_MAX_VERIFY`, 4–10). The headline's claim is searched first, then high-importance claims. The pass verifies more stories only while at least 4 searches are left.
- **One draft per event.** A checked story gets `eventKeys`: company + kind of event for a company event (results, IPO, acquisition, appointment, or a named corporate action such as an OFS, QIP, buyback or dividend), otherwise organisation + kind + each figure of the main claim ("reserve bank of india|regulation|25bps"; 0.25 percentage points is 25bps too). Another report of an event already confirmed in this run, or drafted by a run in the last 3 days (`SeenStory.eventKeys`), is marked `already_covered` before its searches; the draft queue also merges stories sharing a key.
- **AI duplicate check before drafting** (`draft-dedup.ts`). When drafting starts, one Gemini call (reasoning model) sees every story that could be drafted (up to 30, backups included) and the headlines of articles written in the last 3 days (rejected ones left out). It only names pairs reporting the same event; the code keeps the better story in queue order (a drafted one always stays) and drops the other with a `draftBlock` naming it, then rebuilds the queue so backups fill the places. It runs again only for stories it hasn't seen. If the call fails, drafting goes on with the rule-based checks and one warning. When a story's draft fails, a report set aside for it is released: one dropped by the AI check rejoins the queue, and an `already_covered` one becomes "not processed" for "Verify this story".
- **SEBI times.** SEBI's feed gives a day but no time; an entry is dated when first seen within its day (else the end of its day), so the 8:30 run's 24-hour window holds yesterday's entries (at midnight they fell just outside it).
- **Drafts anchored to the headline's news.** `mainClaim` is the claim sharing most words with the headline (extraction also lists it first). A story is not drafted (`draftBlock`, shown on its card) when that claim is a share-price move, was not confirmed, or happened more than 3 days before the story. The draft prompt gets `mainClaimId` and leads with it.
- **Regulator releases.** A SEBI or RBI claim also looks for the regulator's own wording (a repo-rate story for "Monetary Policy Statement … Resolution of the Monetary Policy Committee") and reads up to 3 index entries.
- **Ranking.** "Gemini verifiable" adds no points (it still puts checkable stories first in the verification order). Live blogs are excluded in Step 4.

## Verification speed, official stories and article structure (14 Dec 2026)

From the 11 Dec 2026 evening run (24 of 115 stories checked in 25 minutes, 0 verified, thin drafts):

- **An official story's own document is its evidence.** A story from SEBI's, RBI's or an exchange's feed reads its own page with a 25-second timeout and one retry, else the feed's own text (RBI's carries the whole release, 300+ characters), and that document is the first index entry read for every claim. When every claim then rests on a current official page, the news cross-check search is skipped (news stories keep it: their independent reports count in the draft queue).
- **IPO evidence.** IPO claims also search SEBI, and an offer document under `sebi.gov.in/filings/public-issues/` counts as the company's own filing (the company isn't listed yet). The second search asks for the red herring prospectus and price band.
- **Speed.** Pages time out after 10 seconds (20 before), a host that timed out is not read again in the same pass (`verifyPass.slowHosts`), and the pass may run 35 minutes (25 before).
- **Article structure.** The draft gets the official document behind the main news at up to 6,000 characters. The body is about 500–800 words (checked 500–850): an introduction, What happened, Key details, Background (only when the evidence has earlier steps), Why it matters and What it means for investors (analysis: explanation in conditional words, no new facts, figures or advice; left out of the traceability check), What's next (only when the evidence states it), exactly 5 Key takeaways and exactly 5 FAQs (an FAQ may explain a term in the story in general words when the evidence answers fewer). No quotations or expert opinions. The summary is the subheadline.
- **Sources in WordPress.** The post lists each official document the draft relied on under "Sources" (a link each, from verification's records, never the model), above the credit line and the disclaimer.
- **4 to 5 drafts a run.** A run drafts at most 5 stories, the top of the draft queue (10 before Dec 2026, then 8), with 3 backups, and aims for at least 4: below 4, verification goes on down the list even when nothing checked so far passed, and once the run's searches are used it still checks official stories (verified from their own document). The bar is never lowered: unverified stories are never drafted, so a day with fewer than 4 checkable stories yields fewer.
- **Most trending first.** Since Dec 2026 the 30 stories verification may reach are measured at the end of ranking, so verification checks the most-read first; just before drafting, each story that could be drafted and isn't measured yet is measured once (`trending.ts`): the publishers Google News India shows on it in the last day (a company story asks for the company in quotes; any other for the organisation plus its event's words) and a bonus of 10 when India's daily Google Trends searches name it. The draft queue keeps verified stories first and partially verified ones after; within each, the most trending goes first (then the best evidence). When Google can't be asked, a story's own coverage (the sites that ran it) stands in. The score shows on the queue and the story's card. Google News RSS is the same feed the ranking's trending points read: its terms still need the compliance check.
- **Freshest first** (17 Dec 2026, `freshness.ts`). The 17 Dec 8 am run drafted a story from 16 Dec 9:37 am that the evening run had passed over. Discovery still reads 24 hours, but each run records `window.freshFrom` when discovery starts: an hour before the previous run that completed, scheduled or started by hand (a 12 pm run by hand: the 6:30 pm run's fresh stories are from 11 am); never before the window, so Monday morning is all fresh; if no previous run can be read, the previous scheduled slot (weekdays; a late tick's own slot doesn't count), and without a schedule the last 16 hours. Stories published since then come first at every step, then the older ones the latest first (`byFreshRank`): ranking gives up to +6 for recency (≤3 h +6, ≤6 h +5, ≤10 h +4, else +2) and −2 to a story from before `freshFrom`, and the run's order (the Gemini screen's 200, each publisher's caps, the rank numbers) puts every fresh story by score before any older one; verification checks every fresh story before older ones (fresh, then verifiable, then trending, then rank; older ones the latest first, 3 at a time, only while too few can be drafted); the draft queue takes every fresh story (verified, then partially verified) before any older one, and older ones, the latest first, only fill the places left. Runs from before have no `freshFrom` and are ordered as before.
- **Tavily: the month's budget, not a share per run** (17 Dec 2026). A pass may use what is left of `TAVILY_MONTHLY_LIMIT` this billing month (still at most 260 searches a pass). Before, it got an even share over the runs left in the month, so runs stopped verifying mid-way ("this run's share of the monthly Tavily budget (85 searches) is used").
- **Provider issues** (17 Dec 2026). Google News lookups for trending run 2 at a time (4 before) and a rate-limited one (429) is asked once more after 2 seconds. The run page's provider issues line names the sites refusing our server most (`run.blockedHosts`, e.g. "Blocked by: moneycontrol.com 20").
- **Autopilot** (17 Dec 2026, `articles/autopilot.ts`; switch in Settings → Schedule, stored in the `AppSetting` table). On, the background tick (when no research run is in progress) takes each draft of the completed runs started after it was switched on (at most 2 days old) through what an editor does: Fix with AI on the failing checks (a second try on the next tick; then what there is), approve (partially verified claims, warnings and the allowable checks accepted; investment advice or a body with an empty section or unanswered FAQ holds it for an editor), the banner image (two tries, then published without one), and Send to WordPress from the server (`WORDPRESS_SEND_FROM=server`, not in a dry run; post status `WORDPRESS_POST_STATUS`): the first at once, then one every 5 minutes. A draft an editor has edited, approved or rejected is theirs; an article an editor approved is sent like the others. It acts as the deactivated "Autopilot" account (hidden from the users list), so every action is in the article's history; a WorkerTick row ("autopilot-lock") keeps two ticks from working at once.
- **Choosing on Telegram** (17 Dec 2026, `articles/telegram.ts`, `/api/telegram/webhook`). Autopilot mode "Chosen on Telegram": when a run finishes, the bot sends its drafts numbered, one message each with ✅ Publish / ❌ Skip buttons (once per run, to `TELEGRAM_CHAT_IDS`; kept in AppSetting "telegram-list"). Publish chooses the draft and the message says so; Skip offers "Publish after all"; buttons of an older list do nothing. A reply of numbers ("1 2 5", "1,2 aur 5"), "all" or "none" from an allowed chat marks those drafts chosen (a history note); more can be chosen ("4") until the next run's list replaces it. The autopilot takes only chosen drafts (and those an editor approved), still one every 5 minutes, and tells the chats what was published (with the link) or held. The webhook checks Telegram's secret header (`TELEGRAM_WEBHOOK_SECRET`); Settings → Schedule → the tick registers it by itself (`ensureTelegramWebhook`). /start answers anyone with their chat id.
- **Refusing sites; NSE filings via BSE** (21 Dec 2026). A site that refuses a page (403/401, a redirect loop) isn't read again in the same verification pass (`verifyPass.refusingHosts`, like `slowHosts` for timeouts): perion.com and cmegroup.com had taken 5 reads each. NSE's filing PDFs (nsearchives.nseindia.com) refuse our server while its RSS feed works, so a company filing found in the NSE index whose PDF is refused is looked for on BSE (one `bseindia.com` search with the company and the NSE subject; dual-listed companies file the same document there). The user agent stays honest: the block isn't worked around.
- **Always on, no switch** (22 Dec 2026; before: a switch Off / All drafts / Chosen on Telegram, then Telegram mode on by default). Whenever the bot is set up (token, secret and at least one chat in `TELEGRAM_CHAT_IDS`) the autopilot runs: each finished run's drafts go to the chats and only drafts tapped Publish (or approved by an editor) are published; "All drafts" is gone. It takes up runs since its first tick (`autopilotSince`, the `autopilot` AppSetting row; an older row keeps its time). The bot connects itself: at most hourly the tick checks the webhook (`ensureTelegramWebhook`, WorkerTick "telegram-webhook") and points it at `https://$VERCEL_PROJECT_PRODUCTION_URL/api/telegram/webhook` if it is elsewhere; Settings → Schedule has only Send a test run (Connect Telegram removed), and warns when Vercel doesn't expose the production address the bot connects to.
- **Test run** (21 Dec 2026, `research/test-run.ts`; Settings → Schedule → Send a test run, admins, autopilot on). A finished run of three sample "[TEST]" drafts made with no provider calls (no discovery, Gemini or Tavily), to try the flow for free: in Telegram mode its list comes at once ("[TEST] Drafts of the … test run"), choosing works as usual, and the autopilot approves chosen ones without Fix with AI, makes no banner, and sends them to WordPress as drafts whatever `WORDPRESS_POST_STATUS` says ("Published (test, saved as a WordPress draft)"). `run.test` keeps it out of freshness (it isn't the previous run); cleanup deletes it like any run.
- **WebSub ping** (22 Dec 2026, `articles/websub.ts`, in every tick). lemonn-website serves the news feed (`/news/feed.xml`, cached at most 60 s, with `<atom:link rel="hub" href="https://pubsubhubbub.appspot.com/">`). When an article went live in WordPress (`wpStatus` publish) after the last ping and at least 2 minutes ago, the tick POSTs `hub.mode=publish&hub.url=<feed>` to Google's hub, so Google News fetches the feed at once instead of about hourly. Only the feed URL is sent; a failed ping is retried next tick; WorkerTick "websub" holds the last ping's cut-off. `WEBSUB_FEED_URL` (default `WEBSITE_NEWS_URL/feed.xml`, `off` to stop).
- **The tick calls itself back** (30 Dec 2026, `research/continue.ts`). To stay inside the free Neon plan (100 CU-hours: a tick every 5 minutes kept the database awake all day), cron-job.org calls the tick every 15 minutes (`*/15 8-20 * * *`), and the tick calls itself back while there is work: a run in progress at once (runs no longer wait 5 minutes between steps), the autopilot's next step when it is due (`AutopilotReport.nextInMs`: 0, or when the 5-minute send gap ends). A Telegram tap or reply starts one at once, so a draft tapped Publish goes out at once and the next ones 5 minutes apart, at any hour of the day. A call back is a GET to the tick with `?wait=&hop=`: it answers 202 at once and works in the background (`after()`), waiting at most 200 s (asking again if still early). One chain at a time (WorkerTick "chain" holds when the pending call back wakes); at most 60 hops, then the next cron tick starts a new chain.
- **Database down, app up** (30 Dec 2026, `lib/db-errors.ts`). When Neon suspends the project (a Free plan quota used up: "exceeded the quota", SQLSTATE 53000) or can't be reached: a signed-in page goes to `/unavailable` (a page that needs no database and says so) instead of crashing; sign-in says the database is unavailable; the tick and the night feeds route check with one `SELECT 1` and answer 200 `{status: "database unavailable"}`, so cron-job.org doesn't disable the jobs and they pick up by themselves once the database is back; a Telegram tap is answered with "tap again later".
- **Light autopilot queue** (25 Dec 2026). The free Neon plan's 5 GB monthly network transfer ran out: every 5-minute tick read every kept run's full JSON (`getRun`) and an article for every draft, and since 23 Dec that meant every kept run, every day. The queue now reads light rows only: run ids and times, the articles with a step (drafts chosen on Telegram, approved ones not yet in WordPress) by their run and candidate id, and only the `test` key of those runs' JSON. Drafts no one opened or chose are never read.
- **Runs on weekends too** (23 Dec 2026). `RESEARCH_DAYS` (env.ts) sets the days scheduled runs happen on: `all` by default (it was Monday to Friday, hard-coded), or `mon-fri`, `mon-sat`, `mon,wed,sat`. The tick, the next-run line and freshness's fallback slot use it; cron-job.org must call the tick on those days too.
- **Telegram buttons work any time** (23 Dec 2026). Every list the bot sends is also kept in the AppSetting "telegram-lists" archive (the latest 40, by run key), so a Publish or Skip button under any list works after later runs and test runs too, until cleanup deletes its run; typed replies ("1 2 5") still point into the latest list. The autopilot takes up every kept run since it started; a run older than 2 days only for drafts chosen on Telegram (an article an editor approved long ago isn't sent by itself).
- **Holds and Try again** (22 Dec 2026, `articles/autopilot-retry.ts`). Fix with AI gets 3 tries (a failed call, a body left with holes, or a check it can't allow still failing, e.g. investment advice: rewritten on the next tick rather than held at once). A held article's Telegram message carries a "Try again (Fix with AI)" button: the tap writes a history note after which the autopilot's hold and tries start over, so Fix with AI, approval and the send run again with no one opening the CMS. Investment advice is never allowed: only a rewrite that passes the check goes out.
- **Sending from the server** (22 Dec 2026). The autopilot sends with `WORDPRESS_SEND_FROM=server`, now the default: zing.trade/blog takes Vercel's requests (a test-run draft was sent with no Mac or VPN). The Mac publisher added on 21 Dec for a WordPress only reachable on the company VPN (`scripts/publisher.ts`, `PUBLISHER_TOKEN`) was removed. The chats' "Published" link is the website's (`WEBSITE_NEWS_URL` + `/` + the headline's slug, default https://lemonn.co.in/news): `lemonn_news` is headless, so WordPress's own link is a 404; a test run's draft links to the post in wp-admin.
