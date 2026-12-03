# Phase 1 implementation plan

Based on [BASELINE_AUDIT.md](BASELINE_AUDIT.md). Principle: extend what exists. The run snapshot,
`gate()`, the draft checks, ownership rules and API contracts stay. No Redis and no queue library:
PostgreSQL already provides leases, conditional updates and advisory locks.

Order: 0 test safety → 1 worker → 2 idempotency → 3 claims → 4 sentences → 5 metadata → 6
concurrency tests → docs. Each step ends with `pnpm check`, `pnpm build`, and a PROGRESS.md entry.

## Decisions needed before Step 1

| #   | Question                                 | Recommendation                                                                                                                                                                                                                                                                                                                                               |
| --- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| D1  | Where does the worker run in production? | **Both runners, one code path.** (a) `/api/research/tick` called every minute by Vercel Cron (paid plan) or any external scheduler, protected by `CRON_SECRET`. (b) An in-process worker loop started from `instrumentation.ts` when `RESEARCH_WORKER=1`, for `next start` on a long-lived host and for local dev. Pick (a) if the app stays on Vercel only. |
| D2  | Keep the browser step loop?              | Keep it **behind a flag** (`RESEARCH_DRIVER=browser\|worker`, default `browser` until the worker is deployed). Removing it before a worker exists would stop all research.                                                                                                                                                                                   |
| D3  | Track tests in git?                      | **Yes.** Remove `/tests/`, `/vitest.config.mts`, `/playwright.config.ts` from `.gitignore`. The "tested" claims in this phase mean nothing otherwise.                                                                                                                                                                                                        |
| D4  | QA database                              | Create `lemonn_news_cms_qa` locally (the CMS role has CREATEDB). DB-backed tests refuse to run unless the database name ends in `_qa`. Needs your OK because it creates a database.                                                                                                                                                                          |

## Step 0: test safety (before any behaviour change)

- `tests/unit/db-guard.ts`: shared `hasDb` that is true only when `DATABASE_URL`'s database ends in
  `_qa` (read from `TEST_DATABASE_URL`, falling back to skip). The four DB-backed files use it.
- Un-ignore tests (D3). No behaviour change; the 169 tests must still pass.

## Step 1: durable worker

The `ResearchRun` row already **is** a durable job: `stage` is the checkpoint, `data` the state,
`stepLockUntil` the lease. A separate job table would duplicate it. Changes:

1. **Lease with a real token and the DB clock.** New column `stepLockToken uuid?`.
   `claimStep` becomes one SQL `UPDATE … SET stepLockUntil = now() + interval, stepLockToken =
gen_random_uuid() WHERE id = $1 AND (stepLockUntil IS NULL OR stepLockUntil < now())
RETURNING stepLockToken`. Fencing compares the token, not a timestamp, so clocks don't matter.
2. **Lease renewal.** While a step runs, a timer extends `stepLockUntil` every 60 s
   (`WHERE stepLockToken = $token`). If renewal fails (0 rows), the step aborts its remaining work
   (an `AbortSignal` passed down to `pool` and provider calls).
3. **`driveRun(runId, { until })`** in `run-store.ts`/`pipeline.ts`: claim → `runStep` → fenced save
   → release, repeated until the run is finished, cancelled, or `until` is reached. The step
   route, the tick route and the worker all call this. Ownership is checked at the API edge; the
   worker acts as the run's owner, so permissions and budgets are unchanged.
4. **Picking work.** `nextRunnableRun()`: unfinished stage, lease free, ordered by `updatedAt`. One
   run at a time stays the rule (`createRunIfIdle`).
5. **Abandonment.** In worker mode, "30 min with no save" means the worker died. Instead of
   stopping such runs, the next tick resumes them (same stage, same checkpoint). The 30-min stop is
   kept only in browser mode.
6. **Cancellation inside a step.** `pool` checks a fresh `stage` (cheap read) before starting each
   story/draft, so cancel stops new API calls within one unit, not one step.
7. **Dashboard.** In worker mode `use-research-run` only polls (the read-only path that exists
   today). Start, cancel and retry routes unchanged; after preparing a run they return 202 and the
   worker picks it up.

New: `src/app/api/research/tick/route.ts`, `src/instrumentation.ts`, env `CRON_SECRET`,
`RESEARCH_DRIVER`, `RESEARCH_WORKER`. Migration: one additive nullable column.

## Step 2: idempotent operations

Problem: provider calls whose results were not saved are repeated and re-spend credits.

- New table `OperationResult { key text primary key, runId uuid (FK, cascade), kind text, result
jsonb, createdAt }`.
- **Key** = `sha256(runId, passId, stage, kind, candidateId, input-hash)`. `passId` is the
  verify/draft pass's `startedAt`: crash redelivery inside a pass reuses results; a deliberate new
  retry by an editor (new pass) calls again, as it does today.
- `once(key, fn)`: return the stored result if present; else call `fn`, then `INSERT … ON CONFLICT
DO NOTHING` and return the row that won. Wrap: `extractClaims`, `matchEvidence`, `draftArticle`,
  `searchOfficial`/`searchWeb`, the rank screen. Fetched pages stay in the existing cache.
- **Budgets from the journal.** A call counts when its result is journaled, so spend survives
  crashes. Calls made but never journaled (crash inside the provider round-trip) are the
  remaining uncertainty: providers have no idempotency keys, so **at-least-once external calls,
  exactly-once persisted results**. Documented in FAILURE_SCENARIOS.md.
- **Draft checkpoint.** Save the snapshot after each draft (as verification already does per story).
- The journal is never trusted for status: `gate()` still recomputes from journaled model output.
- Cleanup: rows are deleted with their run (cascade). No TTL needed for now.

Tests: the same step delivered twice (in sequence and in parallel) calls each mocked provider once
and persists one result. Crash injection: throw after `fn` resolves but before the snapshot save;
the rerun reads the journal and makes 0 provider calls.

## Step 3: structured claim validation

Keep `gate()` as the only decider. Add fields **optionally** (old snapshots still load):

- Extraction schema adds `comparison: "yoy" | "qoq" | "none"`, `period: string | null` (as written),
  `direction: "up" | "down" | "none"`, `basis: "standalone" | "consolidated" | null`. These are
  model _hints_: each is re-derived from the claim text by code, and when the hint and the text
  disagree, the text wins.
- New pure checks in `figures.ts`, used by `gate()` exactly where `basisAndPeriod` is used today:
  - `periodMatches`: add H1/H2, full-year FY, "nine months ended", "September quarter".
  - `comparisonMatches`: a YoY claim fails if the passage's matching comparison column is the
    previous quarter (and the reverse). Silent when the passage doesn't say.
  - `directionMatches`: "rose 20%" fails when both values are present and the change is negative.
  - **Proximity:** a claimed amount must appear within the same sentence or table row as the
    entity or event term, not merely anywhere in the 6,000-char excerpt. **Risk of over-strictness**:
    run it against every fixture in `verification-regression` and `live-fixes-regression`
    first. If it rejects a legitimate case, it records a `partially_verified` note instead of failing.
- A rounding-tolerance table in `docs/pipeline-explained.md` (rule exists, not written down).
- Every new check yields `partially_verified` with a reason, never `verified` by default and never
  a new status.

Tests: ₹500 vs ₹300 crore, lakh crore vs crore, 633.27 mn vs ₹63.33 cr (must pass), proposed vs
completed, YoY vs QoQ, standalone vs consolidated, Q2 vs H1, "rose" vs a decline, coincidental
₹500 crore elsewhere in the passage.

## Step 4: sentence-to-claim traceability

- Draft output adds `sentences: { text: string; claimIds: string[] }[]` covering summary and body.
  Evidence ids are **not** taken from the model: code derives them from each claim's `supports`
  links.
- New check `sentence_support` (replaces nothing; `traceable` stays as a second net):
  1. Code splits summary and body into sentences itself and aligns each to a model entry by
     normalised text. A factual sentence (has a number, a date, a proper name, or ≥ 4 content words)
     with no entry or no ids fails.
  2. Ids must be ones given for this story (K…/P…).
  3. **Scoped figures:** each number in the sentence must be found (`checkFigure`) in the cited
     claims' facts (`claimFacts`) or their own supporting passages, not anywhere in the story.
  4. **Scoped overlap:** content words must overlap the cited claims plus their passages (same 50 %
     rule, scoped).
  5. P-claims need an attribution phrase in the same sentence.
- Any failure → `needs_recheck` with the sentence quoted.
- Saved on the draft as `sentenceMap: { sentence, claimIds, evidenceIds }[]`.
- **Editor:** the fact sheet highlights a sentence's claims and evidence on hover/click. When an
  editor rewrites text, the map can't be trusted for changed sentences. Those sentences are matched
  to claims by code (best scoped figure+overlap match) and shown as "matched by text, not by the
  drafter". `ready` still needs figures/copying/advice, as today.

## Step 5: headline and SEO validation

New check `metadata` on headline, summary, SEO title and SEO description, reusing Step 3/4 pieces:

- Figures scoped to **verified** claims (or partial claims only with attribution such as ": report").
- **Stage words** (`STAGES` from `figures.ts`): "completes/acquires/approved" in the headline must
  not exceed the strongest stage among the cited claims ("proposes" ≠ "completes").
- **Regulatory outcome:** approve/reject/bar/fine/propose verbs must match a claim's stage or type.
- **Entities:** capitalised name runs in the headline must appear in a claim's text or authority.
  To avoid false positives, the check uses only names longer than one word or present in
  `c.entities`.
- **Dates:** via `checkFigure`, already there; now scoped.
- Same rules run on editor saves. Blocking for `ready`: yes for figures, stage and outcome; entity
  mismatch is a warning, because its heuristic can misfire.

Tests: an accurate body with headlines carrying a wrong amount, "completes" for a proposed deal,
an unconfirmed %, a wrong company, a wrong date, and "SEBI approves" for a proposal.

## Step 6: concurrency and crash-recovery tests

Against the QA database with mocked providers (`vi.mock`, as `verify-run.test.ts` does):

| Scenario                          | How                                                                                             |
| --------------------------------- | ----------------------------------------------------------------------------------------------- |
| Two workers, one run              | Two `driveRun` calls in parallel; one claims, provider mocks called once per unit               |
| Crash mid-verification            | Mock throws after story 2; rerun finishes 3 without redoing 1–2                                 |
| Crash after response, before save | Make `saveRun` throw once; rerun hits the journal, 0 provider calls                             |
| DB unavailable                    | Prisma client stubbed to reject; step reports retryable, nothing marked done                    |
| Gemini timeout / Tavily 429       | `FetchError("timeout" / "rate_limited")`; status `verification_failed`, budget unchanged        |
| Cancel while running              | Cancel between units; no further provider calls; snapshot stays cancelled                       |
| Restart with unfinished run       | New `driveRun` picks it up from the saved stage                                                 |
| Duplicate delivery                | Same tick twice, sequential and parallel                                                        |
| Lease expires while running       | Lease 1 s, slow mock; renewal fails → abort; old holder's snapshot and evidence writes rejected |
| Stale save after takeover         | Holder A, expire, B claims; A's `saveRun`/`saveEvidence`/`saveOffTopic` write 0 rows            |
| Two editors, one article          | Exists; extended to the PATCH route                                                             |

Plus a Playwright smoke test (new `playwright.config.ts`, QA DB, providers off): start a run in
worker mode, close the page, reopen it, and check that progress continued.

## Migrations (all additive, backward-compatible)

1. `ResearchRun.stepLockToken uuid NULL`.
2. `OperationResult` table.

Rollback: revert the code. Both migrations can stay in place (the old code ignores them) or be
dropped with `DROP TABLE "OperationResult"; ALTER TABLE "ResearchRun" DROP COLUMN "stepLockToken";`.

## New dependencies

None planned. Playwright is already a dev dependency.

## Out of scope

Publishing, audit log, source management, cross-run de-duplication (R21), and the self-signup
exposure (R26/R36) are not reliability items.
