# Phase 1 progress

| Step                                     | Status                                   | Commit    |
| ---------------------------------------- | ---------------------------------------- | --------- |
| 0. Baseline audit and plan               | Done 2026-11-10                          | `efe4867` |
| Test safety (QA DB guard, tests tracked) | Done, verified                           | `efe4867` |
| 1. Durable worker + database-clock lease | Done, verified locally; **not deployed** | `69da1dd` |
| 2. Idempotent operations and budgets     | Done, verified locally; **not deployed** | `382366e` |
| 3. Structured claim validation           | Done, verified locally; **not deployed** | see below |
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

## Step 3: deterministic financial claim checks

Design: [ARCHITECTURE.md, "Financial claim checks"](ARCHITECTURE.md#financial-claim-checks-step-3).

### Audit: already in place, kept unchanged

Crore/lakh/million/billion/trillion/lakh-crore conversions to the claim's rounding; currency
(₹ vs $); figures checked in the passage the matcher judged; amounts the extractor missed;
negated and future deal stages; standalone vs consolidated; `Qn FYyy` against "quarter ended
<Month> <year>"; derived percents from two values in one row.

### Gaps found and closed

| Gap (confirmed on the real M&M Q2 FY27 rows)                                        | Now                                                                                                                               |
| ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `derivedPercent` used `Math.abs`: "profit **rose** 16%" passed (it fell 15.9% QoQ)  | The change must go the claim's way ("to ₹X" current, "from ₹Y" comparison value)                                                  |
| No YoY/QoQ check: "fell 16% **YoY**" passed (the 16% is QoQ; YoY it rose 25%)       | A stated basis must match the comparison value's column (from the header's column dates); never assumed without them              |
| A printed "declined 12%" confirmed "rose 12%"; "8% q-o-q" confirmed "8% YoY"        | Contradiction (`conflicting_evidence`) when every occurrence says the opposite                                                    |
| "Net loss of Rs 50 crore" / `Profit/(loss) (50.00)` confirmed "profit of ₹50 crore" | Contradiction                                                                                                                     |
| Periods: only `Qn FYyy` vs worded "quarter ended" dates                             | H1/H2, 9M, FY, numeric dates, "quarter and half year ended", every header column date; another kind of period only is unsupported |
| `(50.00)` table cells not read at all                                               | Read as table cells                                                                                                               |
| Excerpts of long filings dropped the column header                                  | `[Columns: …]` stated first, like `[Units stated: …]`                                                                             |

Deal and regulatory stages: no gap found beyond the existing negation and stage checks; unchanged.

Changed: `figures.ts` (new checks; `checkFigure` takes the claim text; `inTableRow` reads bracketed
cells), `verify.ts` (`gate()` runs `movementCheck`; a stated contradiction is
`conflicting_evidence`), `extract.ts` (column header in the excerpt), `vitest.config.mts` (DB test
timeout 30 s). No migration.

### Tests

25 files, 221 tests. 24 new in `financial-checks.test.ts`: correct YoY and QoQ, YoY/QoQ
substitution both ways, a basis with no column dates (not assumed), a change with no stated basis
(still verified, as before), printed basis contradiction, rose/fell contradiction (computed and
printed), "from ₹X" direction, negative values and negated words, silence without a direction,
profit/loss contradictions (prose and `Profit/(loss)` table, both ways, and no false positive from
a neighbouring row), periods (quarter, H1, 9M, FY, numeric and worded dates; same-kind mismatch;
other-kind only; header columns; stacked headers), period mismatch unsupported and not
contradicted, unit conversion and currency, negated deal stage, missing evidence, and the excerpt
keeping column dates. 1 new end-to-end in `verify-run.test.ts`: `verifyStep` with fake Gemini,
Tavily and page fetches on a >6,000-character filing, verifying "rose 52% YoY" and keeping
"rose 15% YoY" (the QoQ change) partially verified with 15% unconfirmed. The live M&M and all
earlier regression fixtures pass unchanged.

Fault injection (each applied, tests run, reverted; all caught):

| Break                                            | Caught by                  |
| ------------------------------------------------ | -------------------------- |
| Computed change ignores direction                | 1 test                     |
| Computed change ignores the stated YoY/QoQ basis | 3 tests (incl. end-to-end) |
| Profit/loss not checked                          | 2 tests                    |
| Printed direction not checked                    | 2 tests                    |
| Period "other kind only" rule off                | 1 test                     |
| `gate()` ignores stated contradictions           | 4 tests                    |
| Excerpt drops the column header                  | 1 test                     |

Full-suite runs on the final code: 1 of 3 passed all 221 tests; Step 3's tests passed in all three.
The other two each failed one different time-sensitive test from earlier work (the scrypt-based
admin set-password test after 168 s; the 600 ms lease-renewal test after 1,048 s, a 1.5 s sleep),
while the machine's load average was 10–26 and its clock jumped two hours between checks; the
suite took up to 1,072 s instead of ~35 s. Treat these two as environmental until rerun on an
idle machine. `next build` (16 min under that load), `tsc` (0 errors), ESLint (clean) and Prettier
pass; `npx pnpm@10.34.7` itself hung for 76 min on the registry, so the tools were run from
`node_modules/.bin`.

Intentional test changes: the `RISK R15` sign test is renamed (checkFigure alone stays sign-blind
by design; the gate now catches the case). DB-backed tests get a 30 s timeout: on this machine
(load average 7–10 from other processes during this step) the Step 2 budget test, whose fake 503s
trigger Tavily's real 1 s + 2 s retry back-off, and the existing scrypt-based auth test exceeded
Vitest's 5 s default. No assertion changed.

### Known limitations and ambiguous cases

- A stated YoY/QoQ with a computed (unprinted) percent is only verified when the passage has the
  table's column dates and the row's cells line up with them. Otherwise it stays partially verified
  (stricter than before, by design).
- Half-year-on-half-year, year-to-date and nine-month comparisons are not basis-checked; only
  12-month and 3-month column gaps are recognised.
- Direction is read from the percent's own clause (nearest word before it, else first after);
  "while"/"but" split clauses. Long or unusual phrasing gives no direction, which is silent, not
  contradicted.
- Profit/loss uses the nearest label in the amount's own row or phrase; amounts with no
  profit/loss label are not judged.
- Numeric dates are read day first (Indian filings). "September quarter" without FY/year, ratios
  ("0.5x") and EPS signs are not interpreted.
- A claim mentioning a full year (FY27) as a target rather than its period may be read as a period
  claim; against a results table without that year it stays partially verified.
