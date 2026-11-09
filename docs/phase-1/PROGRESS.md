# Phase 1 progress

| Step                                     | Status                                   | Commit    |
| ---------------------------------------- | ---------------------------------------- | --------- |
| 0. Baseline audit and plan               | Done 2026-11-10                          | `efe4867` |
| Test safety (QA DB guard, tests tracked) | Done, verified                           | `efe4867` |
| 1. Durable worker + database-clock lease | Done, verified locally; **not deployed** | `69da1dd` |
| 2. Idempotent operations and budgets     | Done, verified locally; **not deployed** | see below |
| 3. Structured claim validation           | Not started                              |           |
| 4. Sentence traceability                 | Not started                              |           |
| 5. Headline / SEO validation             | Not started                              |           |
| 6. Concurrency and crash tests           | Partly (Steps 1 and 2 tests)             |           |

## Test safety

- `tests/setup/env.ts` removes `DATABASE_URL` in every worker and uses `TEST_DATABASE_URL`, which
  must end in `_qa`. `tests/setup/migrate-qa.ts` checks `current_database()` on the live
  connection, then runs `prisma migrate deploy` on QA. `tests/unit/qa-db.ts` checks the connection
  again in each DB-backed file.
- Evidence: a URL naming the dev database stops the run ("Refusing to migrate
  "lemonn_news_cms""). An empty URL skips the 2 DB files (12 tests) and never falls back to dev.
- Intentional test changes: the four DB files import `qa-db.ts` instead of reading `.env`. All
  test files were Prettier-formatted (whitespace only).

## Step 1: durable worker and lease

Changed: `prisma/schema.prisma`, migration `20261110120000_step_lock_token` (adds nullable
`stepLockToken uuid`), `run-store.ts` (claim/renew/release on the database clock in UTC, token
fencing of `saveRun`, `saveEvidence`, `saveOffTopic`, `saveReopenedRun`, `stepInterrupted`),
`pipeline.ts` (`stepOnce`, `driveRun`), `step/route.ts` (uses `stepOnce`; 409 in worker mode),
new `tick/route.ts`, `proxy.ts` (tick exempt from the cookie check), `env.ts` (`workerEnv`),
`verify.ts` and `draft.ts` (stop before each story or draft when cancelled or the lock is lost).

Migrations applied: QA (by the test setup) and the local dev database (`prisma migrate deploy`,
so the running dev server keeps working). Not applied to Vercel's database.

Tests: 23 files, 181 tests pass (12 new in `worker.test.ts` and `tick.test.ts`). Two deliberate
breaks were caught by the new tests: dropping `AT TIME ZONE 'UTC'` (the local DB is `Asia/Kolkata`)
and dropping the evidence fence. `pnpm typecheck`, `lint` and `build` pass. `format:check` passes
except for the untracked `docs/pipeline-explained.md`, which is not part of this work.

Smoke test (production build on port 3005, QA database, invalid API keys):

| Request                               | Result                                             |
| ------------------------------------- | -------------------------------------------------- |
| No auth / wrong secret                | 401                                                |
| Correct secret, no active run         | 200 `idle`                                         |
| Correct secret, a run in `processing` | 200 `done`, `completed` in one tick; lock released |
| `/api/research` without a session     | 401 (proxy still guards everything else)           |

Intentional test changes: lock tokens are UUID strings instead of `Date`s in `run-store.test.ts`
(4 assertions). The run-store mocks gain `stepInterrupted`.

Remaining risks:

- `vercel.json` is not committed: a per-minute cron fails deployment on the Hobby plan. Needs the
  Vercel Pro plan, `CRON_SECRET`, then `RESEARCH_DRIVER=worker`.
- In worker mode the page still shows "It moves while their page is open" to non-owners, and the
  owner's page stops polling after 30 min with "taking too long" (the run keeps going; a reload
  shows it). Copy fixes only.
- Discovery (up to 20 Tavily calls) is one step, with no cancellation check inside it.
- Provider spend after a crash is still not counted (Step 2).

## Step 2: operation journal, durable budgets, immediate drafts

Design: [ARCHITECTURE.md, "Operations and budgets"](ARCHITECTURE.md#operations-and-budgets-step-2).

Changed: `prisma/schema.prisma`, migration `20261110140000_operation_results` (new table
`OperationResult`, FK to `ResearchRun` with cascade delete), new `operations.ts` (identity,
reservation, completion, reuse, `passIdFor`, `reservedAttempts`), `gemini.ts` and `tavily.ts`
(every request runs as an operation when a ledger is given; Gemini token usage recorded),
`discovery.ts`, `rank.ts`, `verify.ts`, `draft.ts` (ledgers with the existing limits; the in-memory
budget closures now only count for the dashboard; drafts saved as soon as they are made),
`pipeline.ts` (dashboard counters raised to the journal's totals; resume restarts discovery in a
new pass), `types.ts` (`passIds`), `run-store.ts` (`heldLock` exported), `vitest.config.mts`.

Migration applied to QA (test setup). `prisma migrate diff` from the migrated QA database to the
schema is empty, so the hand-written migration matches the schema. Also applied to the local dev
database (`prisma migrate deploy`), so the running dev server keeps working. Not applied anywhere
else.
Rollback: `DROP TABLE "OperationResult";` and revert the code.

Tests: 24 files, 196 tests pass, 4 consecutive full runs. 15 new in `operations.test.ts`: duplicate
delivery, changed input and identity, concurrent identical calls, completion by another holder
between check and reservation, budget exhaustion with retries counted and no refunds, parallel
calls never exceeding the budget, failed-then-retried operations, crash after reservation, crash
after the provider answered (uncertain attempt counted), crash after recording (reuse),
cancellation and lock loss (nothing reserved or sent), token usage recorded with no key stored, a
draft saved before the step ends, a journaled draft reused after a crash with editors' articles
untouched, and a new drafting pass calling fresh. Fake providers stub `fetch`; nothing leaves the
machine.

Fault injection (each applied, the tests run, then reverted):

| Break                                          | Result                                                                                                                                               |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Refund an attempt when it fails                | Caught: "records a failed operation…"                                                                                                                |
| Drop `FOR UPDATE` from the budget transaction  | Caught: "never lets parallel calls… take more than the budget"                                                                                       |
| Drop the immediate draft save                  | Caught: 2 draft tests                                                                                                                                |
| Let a reservation reopen a completed operation | Caught: "returns another holder's result…"                                                                                                           |
| Skip only the fast-path reuse read             | Not caught, as expected: the reservation's `WHERE status <> 'completed'` still returns the stored result. Behaviour is unchanged (a redundant read). |
| Remove both reuse paths                        | Caught: 4 tests                                                                                                                                      |

Intentional test change: the six DB-backed files now run one file at a time (`DB_TESTS` in
`vitest.config.mts`). In parallel, `run-store.test.ts` (which cancels every other unfinished run to
test the one-active-run rule) cancelled other files' runs, and their runs made its resume "busy":
2 of 3 full runs failed. The suite now takes ~13 s instead of ~5 s.

`pnpm typecheck`, `lint`, `build` pass; `format:check` passes except the untracked
`docs/pipeline-explained.md`.

Remaining risks:

- The uncertainty window: a provider call that completed but was not recorded is called again
  (counted twice, `uncertain` incremented). Bounded by the budget; cannot be closed without
  provider-side idempotency.
- Re-fetched article text that changed (ads, timestamps) is a new input, so extraction after a
  crash may be called again rather than reused. Correct by design; it costs a call.
- Old runs in progress during the upgrade start journaling mid-pass: their earlier spend in that
  pass is not in the journal, so that pass may spend up to the limit again (one time only).
- A stale holder whose lock was lost can still record a completed result for an identical input
  (by design, it is a valid result). It cannot reserve new attempts or save snapshots.
