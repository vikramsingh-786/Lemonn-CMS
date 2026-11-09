# Phase 1 baseline audit

Date: 2026-11-10 · Branch: `password-reset-links` (HEAD `88bdb9c`) · No source code changed.

Labels used for each finding:

- **BUG**: confirmed bug (follows from the code; reproduction noted where done).
- **LIMIT**: confirmed architectural limitation.
- **RISK**: potential risk (plausible from the code; not reproduced).
- **DONE**: already implemented. Phase 1 must not rebuild it.

Earlier QA work lives in `qa-audit/` (risk register R01–R40, fix report). Where a finding repeats a
QA item, its id is given.

## 1. Architecture as built

| Layer               | Where                                                                               | Notes                                                                 |
| ------------------- | ----------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Web + API           | Next.js 16 App Router, `src/app/api/research/**`                                    | Route handlers, `maxDuration = 300` on `/step`                        |
| Pipeline            | `src/features/research/pipeline.ts`                                                 | `runStep(run, env)`: one bounded step, mutates the snapshot in memory |
| Persistence         | `src/features/research/run-store.ts`, Prisma 7, PostgreSQL                          | The whole run is one JSON snapshot (`ResearchRun.data`)               |
| Providers           | `gemini.ts` (extract, match, rank screen, draft), `tavily.ts`                       | Zod-validated outputs; no provider idempotency keys                   |
| Fetching            | `src/lib/safe-fetch.ts`                                                             | SSRF controls, domain allowlists                                      |
| Deterministic rules | `verify.ts` `gate()`/`rollUp()`, `figures.ts`, `draft-checks.ts`, `draft-score.ts`  | Statuses are decided by code, never by the model                      |
| Driver              | `src/features/dashboard/use-research-run.ts`                                        | **The browser** calls `POST /step` in a loop                          |
| Deployment          | Vercel (`lemonn-cms.vercel.app`, per `qa-audit/ENVIRONMENT_EXPOSURE_ASSESSMENT.md`) | No `vercel.json`, no cron, no worker host, no Dockerfile              |

## 2. Execution lifecycle

1. `POST /api/research` validates source ids (Zod), builds the run (`newRun`) and calls
   `createRunIfIdle`, which serialises "is a run going?" with `pg_advisory_xact_lock`. One run at a
   time, system-wide. Returns 202 with `runId`.
2. The owner's page loops `POST /api/research/[runId]/step`:
   - `getRun` → `ownerBlock` (owner or admin only) → `claimStep(runId, 330 s)`.
   - Under `runWithLock` (AsyncLocalStorage carries the lock), it re-reads the run, calls
     `runStep`, then `saveRun`, and finally `releaseStep`.
   - 409 if busy or if the save was discarded, 500 (retryable) if the save threw.
3. Stage machine (`runStep`):
   `discovering → ranking → processing (verifyStep: 3 stories per step) → drafting (draftStep: 2 per step) → completed`.
   An exception inside a step sets `failed`.
4. Pages of non-owners and read-only users only poll `GET /api/research/[runId]`.
5. The client stops driving after 30 min (`MAX_RUN_MS`) or 3 consecutive failures.

## 3. Database models

| Model                             | Purpose                                                                              | Concurrency fields                           |
| --------------------------------- | ------------------------------------------------------------------------------------ | -------------------------------------------- |
| `ResearchRun`                     | `stage`, `data` (snapshot JSON), `evidence` (passages JSON, server only), `offTopic` | `stepLockUntil` (lease + token), `updatedAt` |
| `Article`                         | Editor working copy per `(runId, candidateId)` (unique)                              | `version` (optimistic concurrency)           |
| `User`, `Session`, `LoginAttempt` | Accounts and auth                                                                    | none relevant                                |
| `SourceSetting`                   | Default on/off per source                                                            | none relevant                                |

There is no job table, no operation journal, no per-story rows: candidates, claims, evidence
records and drafts all live inside `ResearchRun.data`.

## 4. Locking (`stepLockUntil`)

| Aspect                | Status                | Detail                                                                                                                                                                                                                                                                                               |
| --------------------- | --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Exclusive claim       | **DONE**              | `claimStep`: conditional `updateMany` where lock is null or expired; one caller wins. Tested in `run-store.test.ts`.                                                                                                                                                                                 |
| Owner token           | **DONE** (R07)        | The expiry `Date` is the token. `releaseStep` clears only its own lock.                                                                                                                                                                                                                              |
| Fenced snapshot saves | **DONE** (R07/R08)    | `saveRun` inside a step adds `stepLockUntil = lock`, so a stale step's save writes 0 rows → 409.                                                                                                                                                                                                     |
| Cancel wins           | **DONE**              | `saveRun` never writes over `stage = cancelled`.                                                                                                                                                                                                                                                     |
| Short action lock     | **DONE** (R18)        | `withRunLock` (30 s) for verify, draft, verify-story and resume.                                                                                                                                                                                                                                     |
| Resume vs late step   | **DONE** (R08)        | `saveReopenedRun` requires the lock and a cancelled/failed stage, under the start advisory lock.                                                                                                                                                                                                     |
| Fenced side tables    | **BUG**               | `saveEvidence` and `saveOffTopic` are **not** fenced. A stale step can still merge evidence passages (`evidence                                                                                                                                                                                      |     | …`). Evidence ids are `c<N>-e<M>`, so a stale re-verification can replace a passage that the newer verification's claim links point at. |
| Clock source          | **RISK**              | Lock times use the app server's clock (`new Date()`), not the database's `now()`. This is fine with one Vercel region. With several worker hosts, clock skew lets a host whose clock runs ahead take an unexpired lock.                                                                              |
| Lease renewal         | **LIMIT**             | There is none. The lease is fixed at `maxDuration + 30 s` and relies on Vercel killing the request at 300 s. A long-lived worker has no such hard stop, so a slow step can outlive its lease. Its saves are then discarded (safe), but the work is wasted and runs concurrently with the new holder. |
| Save ordering         | **DONE** (in-process) | A `globalThis` promise chain orders saves of one run within one process. Across processes, only the fence protects.                                                                                                                                                                                  |

## 5. Retry, resume, cancel, recovery

| Mechanism                                 | Status               | Detail                                                                                                                                                                                                                                      |
| ----------------------------------------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cut-off step repeated                     | **DONE**             | Lock expires; the next `/step` repeats the stage from the last saved snapshot.                                                                                                                                                              |
| Per-story checkpoint (verify)             | **DONE (partial)**   | Each finished story fires `void saveRun(run)`, fenced. Stories in `queued/pending_evidence/verifying` are re-done.                                                                                                                          |
| Per-draft checkpoint                      | **LIMIT**            | Drafts are saved only at the end of the step (≤ 2 drafts). A crash after Gemini returns loses them and repeats the call.                                                                                                                    |
| Retry verification / drafting / one story | **DONE**             | `prepareVerificationRetry`, `prepareDraftRetry`, `prepareStoryVerification`, each under `withRunLock`.                                                                                                                                      |
| Resume                                    | **DONE**             | `prepareResume` restarts at discovery, ranking or verification. Only for cancelled/failed runs.                                                                                                                                             |
| Abandonment                               | **LIMIT**            | A run with no save for 30 min is shown as stopped (`getRun`) and stopped in the DB by the next action. This is tied to the browser driver: closing the tab pauses the run, and after 30 min it is stopped.                                  |
| Cancellation                              | **DONE**             | Cancel writes `cancelled`; a running step finishes its piece, but its save is ignored. Cancellation is **not observed inside a step**: an in-flight step keeps spending API calls (≤ 3 stories / 2 drafts) until it ends.                   |
| Budgets                                   | **DONE (in memory)** | Per pass: Tavily 100, Gemini 50 (verify), 12 (draft); 12 / 10 min time limits. Counters live in the snapshot.                                                                                                                               |
| Budget survives crash                     | **BUG**              | Calls spent in a step that never saves are not counted. A repeated step spends again from the old counter, so a crash loop can exceed the pass cap. Bounded by the per-step work and the 30-min client limit, but not by the budget itself. |
| Fresh budget per retry                    | **RISK** (R28)       | Each retry/resume starts a new pass with a new budget. There is no per-run ceiling.                                                                                                                                                         |
| Resume window                             | **RISK** (R28)       | Resume keeps the original 24 h window, possibly days old.                                                                                                                                                                                   |

## 6. External providers

- **Gemini** (`gemini.ts`): four calls (rank screen, extract, match, draft). Outputs Zod-validated.
  Errors become `FetchError` kinds (`timeout`, `rate_limited`, `unavailable`, `budget`, …).
  There is no retry/backoff inside a call; the story is marked `verification_failed` or `draftError`,
  and the editor retries.
- **Tavily** (`tavily.ts`): search for discovery fallback, official evidence and news. Same error
  model. Neither provider offers idempotency keys, so **exactly-once external execution is not
  achievable**. At best: at-most-once _per persisted result_, with replay from a journal.
- Page fetches: an in-memory 24 h page cache (`globalThis.__evidencePages`) lost on restart and
  not shared between processes.

## 7. Claim validation today (Step 3 baseline)

Much of Step 3 already exists. Phase 1 must extend it, not rebuild it.

| Requirement                                                               | Status              | Where                                                                                                                                                                                                                                           |
| ------------------------------------------------------------------------- | ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Gate decides statuses, never the model                                    | **DONE**            | `gate()`, `rollUp()`                                                                                                                                                                                                                            |
| Exact figures, crore/lakh/million/billion/trillion/lakh crore conversions | **DONE** (R01, R15) | `figures.ts` `amountConversions`, `amountFound`                                                                                                                                                                                                 |
| Rounding tolerance                                                        | **DONE**, implicit  | ±half a unit of the claim's last decimal, in the claim's unit (`amountConversions`). Not documented as a table; tested in `figures.test.ts`.                                                                                                    |
| Currency mismatch ($ vs ₹)                                                | **DONE** (R02)      | `currencyOf`, `sameCurrency`, declared table units                                                                                                                                                                                              |
| Figures checked in the judged passage, not anywhere                       | **DONE** (R16)      | `gate()` uses `excerpts`                                                                                                                                                                                                                        |
| Numbers the extractor left out                                            | **DONE** (R04)      | `figuresToCheck`                                                                                                                                                                                                                                |
| Deal stage with negation/future tense                                     | **DONE** (R14)      | `stageSupported`; only for `STAGED_TYPES`                                                                                                                                                                                                       |
| Standalone vs consolidated                                                | **DONE**            | `basisAndPeriod`: only when the claim says so and the text says only the other                                                                                                                                                                  |
| Reporting period                                                          | **DONE (narrow)**   | Only `Q[1-4] FY..` against "quarter ended <month> <year>". `H1/H2`, `FY27` full-year, "September quarter", "nine months" are not checked.                                                                                                       |
| YoY vs QoQ                                                                | **LIMIT**           | Prompt rule only (`matchEvidence`). No deterministic check.                                                                                                                                                                                     |
| Direction/sign ("profit rose" vs fell)                                    | **LIMIT** (R15)     | Not checked. `derivedPercent` uses `Math.abs`.                                                                                                                                                                                                  |
| Entity                                                                    | **DONE**            | Official domain + exact name (`namesOrganisationExactly`), exchange filings `filedBy`                                                                                                                                                           |
| Amount bound to the event                                                 | **RISK**            | A figure is "found" if it appears anywhere in the 6,000-char passage. A ₹500 crore claim passes if the passage mentions some other ₹500 crore. The ₹500 vs ₹300 example in the brief is already caught; the residual is a _coincidental_ match. |
| Event date                                                                | **DONE (partial)**  | Dates listed in `figures` are matched via `datePatterns`. Docs older than the event can't confirm it (stale rules).                                                                                                                             |
| Structured claim fields                                                   | **LIMIT**           | Extraction returns `text, type, materiality, authority, authorityKind, figures[], websiteHint, stage`. Basis, period and comparison basis are re-parsed from free text with regexes.                                                            |
| `low` / `market_movement` never checked                                   | **RISK** (R05)      | Model chooses materiality. Low claims never reach drafting as verified, so impact is limited.                                                                                                                                                   |

## 8. Drafting checks today (Steps 4–5 baseline)

| Check                                                                | Status                                                                            | Gap                                                                                                                                                     |
| -------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `figures`                                                            | **DONE** for **all** fields (headline, summary, body, SEO title, SEO description) | Checked against **one global `allowedText`** (all claims + all passages). A figure from a passage, or from claim A, passes in a sentence about claim B. |
| `claim_ids`                                                          | **DONE**                                                                          | Only "non-empty and known". Per-draft, not per-sentence.                                                                                                |
| `traceable`                                                          | **DONE (weak)**                                                                   | ≥ 50 % content-word overlap with the global allowed text, **summary and body only**. Headline and SEO are not checked for traceability.                 |
| `no_copying`, `no_advice`, `lengths`                                 | **DONE**                                                                          | Keep as they are.                                                                                                                                       |
| Unconfirmed figures masked                                           | **DONE**                                                                          | `claimFacts`                                                                                                                                            |
| Partial claims attributed                                            | **LIMIT**                                                                         | Prompt rule only. No check that a sentence using a P-claim carries attribution, or that a headline does not state it as fact.                           |
| Stage words in headline/SEO ("completes", "acquires") vs claim stage | **LIMIT**                                                                         | Not checked.                                                                                                                                            |
| Company names in headline                                            | **LIMIT**                                                                         | Not checked (any capitalised name passes if words overlap elsewhere; headline is not traceability-checked at all).                                      |
| Regulatory outcome ("SEBI approves" vs "proposes")                   | **LIMIT**                                                                         | Not checked.                                                                                                                                            |
| Editor saves                                                         | **DONE**                                                                          | `checkArticle` re-runs the same checks (minus `claim_ids`).                                                                                             |
| Article concurrency                                                  | **DONE**                                                                          | `version` check plus a conditional update; 409 to the stale tab.                                                                                        |

## 9. Tests

Baseline run (2026-11-10, `pnpm test`): **21 files, 169 tests, all pass, 3.7 s.**

| Area                                    | Files                                                                                       | Notes                                                                                |
| --------------------------------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Gate, figures, verification regressions | `gate`, `figures`, `verification-*`, `live-fixes-regression`, `evidence-association`        | Strong. Real filing passages as fixtures.                                            |
| Pipeline with mocked providers          | `verify-run`, `draft`, `cancel`                                                             | `vi.mock` of gemini, tavily, run-store, safe-fetch. Good base for failure injection. |
| Ranking, topics, domains, providers     | `rank`, `topics`, `official-domains`, `providers`, `verify-order`, `draft-score`, `extract` | Pure.                                                                                |
| DB-backed                               | `run-store`, `article-store`, `auth`, `source-settings`                                     | Use `DATABASE_URL` from `.env`.                                                      |

Gaps and problems:

- **BUG (R10, still open):** DB-backed tests run against whatever `DATABASE_URL` points to. Today
  that is the local **dev** database. The baseline run above wrote to it (each file cleans up its
  own rows; `source-settings` deletes all `SourceSetting` rows and restores them). There is no
  `_qa` guard.
- **BUG (R34, still open):** `/tests/`, `/vitest.config.mts` and `/playwright.config.ts` are in
  `.gitignore`. **No test is in version control.** Nobody else can run them, and CI cannot.
- **LIMIT:** No Playwright config and no `tests/e2e/` exist, though `pnpm test:e2e` is defined.
- **LIMIT:** No test of two concurrent steps across processes, lock expiry during a step, a stale
  `saveEvidence`, a crash between a provider response and the save, DB outage mid-step, or
  duplicate delivery.
- **DONE:** Lock exclusivity, release-only-own-lock, cancel-wins, and article version conflicts
  have tests.

## 10. Failure scenarios today

| #   | Scenario                              | Today                                                                                                     | Label                |
| --- | ------------------------------------- | --------------------------------------------------------------------------------------------------------- | -------------------- |
| 1   | Two drivers on one run                | Second gets 409 (`claimStep`).                                                                            | DONE                 |
| 2   | Crash during verification             | Finished stories kept (per-story save); in-flight stories redone and their API calls repeated.            | DONE / LIMIT         |
| 3   | Crash after API response, before save | Call repeated on the next step; spend not counted in the budget.                                          | BUG (budget) / LIMIT |
| 4   | DB temporarily down                   | Step save throws → 500 retryable; client retries 3× then stops. Fire-and-forget per-story saves only log. | DONE (step)          |
| 5   | Gemini timeout                        | Story → `verification_failed` / draft → `draftError`; no automatic retry.                                 | DONE (no backoff)    |
| 6   | Tavily 429                            | Same as 5; counted in `errorCounts`. Discovery continues with other sources.                              | DONE (no backoff)    |
| 7   | Cancel mid-step                       | Cancel saved immediately; step's save discarded; in-flight calls still run to the end of the step.        | DONE / LIMIT         |
| 8   | Restart with unfinished runs          | Nothing resumes them. After 30 min they are stopped; a human must press Resume.                           | LIMIT                |
| 9   | Duplicate delivery                    | No queue. The nearest equivalent (two tabs) is blocked by the lock.                                       | n/a                  |
| 10  | Lock expires while the holder runs    | Holder's saves discarded (fenced), but **its `saveEvidence` writes still land**.                          | BUG                  |
| 11  | Stale worker saves after takeover     | Snapshot: blocked. Evidence/off-topic: not blocked.                                                       | BUG                  |
| 12  | Two editors, one article              | 409 via `version`.                                                                                        | DONE                 |

## 11. Deployment constraints

- Production is on **Vercel** (serverless). There is no long-lived process, so a polling worker
  cannot run there. Options on Vercel are Vercel Cron (per-minute schedules need a paid plan) or
  an external scheduler hitting a protected endpoint. A real worker needs a host that keeps a Node
  process alive (VM, Fly.io, Railway, Render, an internal server).
- **Unknown, needs the owner:** the Vercel plan (cron frequency), which database Vercel uses, and
  whether a worker host is allowed. See IMPLEMENTATION_PLAN.md, "Decisions needed".
- PostgreSQL is the only infrastructure. Nothing in Phase 1 requires Redis: row leases, `SKIP
LOCKED` and advisory locks cover a single-digit number of concurrent runs.

## 12. Files that will change

| File                                                                        | Why                                                                                                  |
| --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `prisma/schema.prisma` + one new migration                                  | Lock token column; `OperationResult` journal table                                                   |
| `src/features/research/run-store.ts`                                        | DB-clock leases, token fencing, lease renewal, fenced `saveEvidence`/`saveOffTopic`, `driveRun` loop |
| `src/features/research/pipeline.ts`                                         | Cancellation check between units; worker entry                                                       |
| `src/features/research/verify.ts`                                           | Journal-wrapped provider calls; budget from journal; structured checks in `gate()`                   |
| `src/features/research/draft.ts`                                            | Per-draft checkpoint; sentence map; scoped checks                                                    |
| `src/features/research/gemini.ts`                                           | Extraction fields (comparison basis, period, direction); draft output `sentences[]`                  |
| `src/features/research/figures.ts`                                          | Period (H1/FY/9M), YoY/QoQ, direction checks                                                         |
| `src/features/research/draft-checks.ts`                                     | Sentence traceability, metadata (headline/SEO) checks                                                |
| `src/features/research/types.ts`                                            | New fields (optional, so old snapshots still load)                                                   |
| `src/features/articles/store.ts`, `article-editor.tsx`                      | Sentence → evidence view; scoped checks on save                                                      |
| `src/features/dashboard/use-research-run.ts`                                | Watch-only when the worker is on                                                                     |
| `src/app/api/research/route.ts`, `[runId]/step/route.ts`                    | Worker mode; new `tick` route for cron                                                               |
| `src/instrumentation.ts` (new)                                              | Starts the in-process worker on long-lived hosts                                                     |
| `.gitignore`, `vitest.config.mts`, `tests/**`                               | Track tests; `_qa` DB guard                                                                          |
| `docs/architecture.md`, `docs/development.md`, `docs/pipeline-explained.md` | Documentation                                                                                        |
