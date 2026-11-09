# Phase 1 progress

| Step                                     | Status                                    | Commit    |
| ---------------------------------------- | ----------------------------------------- | --------- |
| 0. Baseline audit and plan               | Done 2026-11-10                           | `efe4867` |
| Test safety (QA DB guard, tests tracked) | Done, verified                            | `efe4867` |
| 1. Durable worker + database-clock lease | Done, verified locally; **not deployed**  | see below |
| 2. Idempotent operations and budgets     | Not started                               |           |
| 3. Structured claim validation           | Not started                               |           |
| 4. Sentence traceability                 | Not started                               |           |
| 5. Headline / SEO validation             | Not started                               |           |
| 6. Concurrency and crash tests           | Partly (lease and driver tests in Step 1) |           |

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
