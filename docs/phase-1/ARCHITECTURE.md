# Phase 1 architecture: background execution

## Before and after

```text
Before                                   After (RESEARCH_DRIVER=worker)
Browser ──POST /step (loop)──▶ step      Vercel Cron (every minute)
                               │           └─GET /api/research/tick (Bearer CRON_SECRET)
                               ▼                    │ driveRun(activeRunId)
                         runStep + save             ▼
                               │              stepOnce: claim lease → runStep → fenced save → release
                               ▼                    │  (repeated while time is left)
                          PostgreSQL ◀──────────────┘
Browser: polls GET /api/research/[runId] (POST /step answers 409 "the worker runs this")
```

The `ResearchRun` row is the job. `stage` is the checkpoint, `data` the state, and the lease
(`stepLockUntil` and `stepLockToken`) decides who may work on it. There is no separate queue table
or queue service. One run at a time stays the rule, so "which job next" is `activeRunId()`.

`RESEARCH_DRIVER=browser` (the default) keeps today's behaviour exactly: the owner's page drives
`POST /step`. Both modes use the same `stepOnce`, so the lease, fencing, cancellation and save rules
are identical.

## Lease and fencing

| Operation             | SQL (all times from PostgreSQL, `now() AT TIME ZONE 'UTC'`)                                                                                                            |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Claim                 | `UPDATE … SET stepLockToken = gen_random_uuid(), stepLockUntil = now + lease WHERE id = $1 AND (stepLockUntil IS NULL OR stepLockUntil < now) RETURNING stepLockToken` |
| Renew (every lease/3) | `UPDATE … SET stepLockUntil = now + lease WHERE id = $1 AND stepLockToken = $token`                                                                                    |
| Release               | `UPDATE … SET stepLockUntil = NULL, stepLockToken = NULL WHERE id = $1 AND stepLockToken = $token`                                                                     |
| Fenced writes         | `saveRun`, `saveEvidence`, `saveOffTopic` and `saveReopenedRun` add `stepLockToken = $token` while a step holds the run                                                |

- The token is a random UUID, so the holder's identity doesn't depend on any clock. Expiry uses the
  database clock only. App servers with skewed clocks can't take a lease early.
- The database stores `TIMESTAMP` without a time zone in UTC (Prisma's convention), and its session
  time zone may not be UTC (the local server is `Asia/Kolkata`), so every expression uses
  `now() AT TIME ZONE 'UTC'`.
- Step lease: 90 s, renewed every 30 s. If a function is killed, its run is free again within 90 s.
- Before each story (verification) and each draft, the step checks the run once: if it was
  cancelled, or the token is no longer this step's, it starts no new API work.

## Vercel requirements

| Item      | Requirement                                                                                                                                                                                   |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Plan      | **Pro** (or Enterprise). Hobby allows cron at most once a day, and a per-minute expression **fails the deployment**.                                                                          |
| Cron      | `vercel.json`: `{"crons":[{"path":"/api/research/tick","schedule":"* * * * *"}]}`. Not committed yet (see below).                                                                             |
| Secret    | `CRON_SECRET` (≥ 16 letters/digits) in the Production environment. Vercel sends `Authorization: Bearer <secret>`. The route returns 401 when it's unset or wrong. Redeploy after changing it. |
| Driver    | `RESEARCH_DRIVER=worker` in Production. Leave it unset (browser) until the cron is verified.                                                                                                  |
| Duration  | `maxDuration = 300` on the tick route (Pro default; allowed up to 800). The tick starts no new step after 120 s, so the last step has ≥ 180 s.                                                |
| Proxy     | `/api/research/tick` is exempt from the session-cookie check in `src/proxy.ts`. The route checks the secret itself.                                                                           |
| Redirects | Cron doesn't follow redirects. The path has no trailing slash and `trailingSlash` is off.                                                                                                     |

Vercel's documented behaviour, and how this design handles it:

- **No retry on failure:** the next minute's tick continues from the last saved checkpoint.
- **Duplicate delivery:** the second tick finds the lease taken and returns `busy`.
- **Overlap** (a tick runs up to 300 s while a new one starts every minute): same as duplicates.
  Only the lease holder works.
- **Production only:** preview deployments never tick. Use `RESEARCH_DRIVER=browser` there.
- **Cron Jobs are marked legacy** in favour of Vercel "Schedules". The route needs no change to move.

Throughput: a run took ~15–25 min with the browser driver. With the cron, the gap between ticks is
at most ~60 s idle plus up to 120 s of steps per tick. Expect a similar or slightly longer run.

## Why `vercel.json` is not committed yet

The plan of the Vercel project is unknown. On Hobby, a per-minute cron makes every deployment fail.
Add the file in the same change that moves the project to Pro.

## Portability

`driveRun(runId, env, startBefore)` doesn't depend on Vercel. Any of these can drive it later
without code changes to the pipeline:

- A long-lived Node host: a loop calling `driveRun(await activeRunId(), …)`.
- Any external scheduler calling `GET /api/research/tick` with the bearer secret.
- Locally: `while true; do curl -s -H "Authorization: Bearer $CRON_SECRET" http://127.0.0.1:3000/api/research/tick; sleep 60; done`.

## What is unchanged

Ownership (only the owner or an admin starts, cancels, retries and resumes), roles, budgets, the
one-run-at-a-time rule, the 30-minute abandonment rule (a run with no saved progress for 30 min is
stopped and can be resumed by its owner), and all API response shapes.

## Operations and budgets (Step 2)

Every paid provider request goes through one of two functions, `geminiJson` (screening,
extraction, matching, drafting) and `tavilySearch` (discovery and verification searches). With a
`ledger` in their access object, both run as **operations** in the `OperationResult` table
(`operations.ts`).

### Identity

```text
key = sha256(canonical([runId, passId, stage, provider, sha256(canonical(request))]))
request = { model, body } for Gemini (system prompt, input, schema, generation config)
        = the request body for Tavily
```

- `canonical` sorts object keys, so equal requests hash equally.
- API keys are sent in headers. They are never part of the request, the hash or the table.
- Any change to the request (a re-fetched page with different text, another prompt or model) is a
  different operation, so no result is reused across changed inputs.
- `key` is the primary key. PostgreSQL, not application code, guarantees one row per operation.
- `passId` comes from `run.passIds[stage]`. It is created lazily and saved with the run **before
  the stage's first provider call** (`passIdFor`). A step repeated after a crash finds the same pass
  and reuses its completed operations. A new pass (`beginVerifyPass`, `queueStory`, a new drafting
  pass, a resume that restarts discovery) calls the providers fresh, as before.

### States

```text
          reserve (attempt 1)         completed (result + usage stored)
 (none) ───────────────────▶ pending ─────────────────────────────▶ completed  ← reused, never replaced
                               │  ▲
          error after attempts │  │ reserve (next attempt; +1 uncertain if the
                               ▼  │          previous holder left it pending)
                             failed
```

- **Reserve** (before every HTTP attempt, retries included), in one transaction:
  1. Lock the run row (`SELECT … FOR UPDATE`). This serialises parallel stories of one step.
  2. Refuse if the run is cancelled (`FetchError("budget", "The research run was stopped")`) or the
     caller's lock token is no longer the run's (`LockLostError`).
  3. Refuse if `SUM(attempts)` for the budget scope has reached the limit.
  4. `INSERT … ON CONFLICT DO UPDATE SET attempts = attempts + 1 … WHERE status <> 'completed'`.
     If no row is returned, another holder completed the operation meanwhile, and its result is
     returned.
     Nothing is sent when the reservation is refused.
- **Complete:** `status = completed`, with the validated output (not the raw response) and
  Gemini's token counts. Conditional on `status <> 'completed'`, so the first result wins.
- **Fail:** `status = failed`, with the provider's safe error message. A later retry calls again.
- **Reuse:** a `completed` row whose stored result still validates against the output schema is
  returned without a call. Identical requests made at the same moment in one process share one
  in-flight promise.

### Budget scopes (unchanged limits)

| Stage    | Provider        | Limit    | Scope                 |
| -------- | --------------- | -------- | --------------------- |
| discover | Tavily          | 20       | whole run             |
| rank     | Gemini          | 6        | whole run             |
| verify   | Tavily / Gemini | 100 / 50 | per verification pass |
| draft    | Gemini          | 12       | per drafting pass     |

The unit is one HTTP attempt, the same as the old in-memory `spendCall` counters. Those counters
now only feed the dashboard, and `stepOnce` raises them to the journal's totals so calls of a
crashed step still show.

### Why reservations are never refunded

A timed-out, 5xx or 429 attempt may still have been processed and billed. Neither provider
confirms otherwise, and neither offers idempotency keys. Refunding could let real spend exceed the
cap. The cost of this choice: a pass with many failed attempts stops slightly early. Gemini's token
usage is recorded on completion for reconciliation and reporting. It never reduces the reserved
count.

### Uncertain operations

If a worker dies between reserving an attempt and recording its outcome (whether or not the
provider was reached or answered), the row stays `pending` under the dead step's lock token.

- Its attempts remain counted against the budget.
- The next holder's reservation re-runs it and adds 1 to `uncertain` (detected as "pending under
  another holder").
- The provider may therefore be called twice for one result. That is the one unavoidable window:
  **at-least-once calling, exactly-once recording, never exactly-once execution.**
- Stale holders can still record a completion (a valid result for an identical input), but they
  cannot reserve new attempts once their lock is lost, and their run snapshots stay fenced
  (Step 1).

### Drafts

Each draft is saved into the run snapshot as soon as Gemini's response is validated and checked
(fenced by the step's lock), not at the end of the step. The draft's Gemini output is also
journaled, so a step repeated after a crash rebuilds the draft from the journal without calling
Gemini. Drafting only writes `run.drafts`; editors' `Article` rows (and their versions) are never
touched.

### Rollback

```sql
DROP TABLE "OperationResult";
```

Revert the code at the same time; the `passIds` field in old snapshots is ignored by older code.

## Financial claim checks (Step 3)

All in `figures.ts`, called from `gate()` on every fresh official passage the model says supports a
claim. Gemini still only links claims to passages; these rules decide.

| Check                               | Rule                                                                                                                                                                                                                                                                                                                                                                                                                  | Result when it fails                                              |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Figures, units, currency, rounding  | Unchanged (`checkFigure`, `amountConversions`). Bracketed table cells such as `(50.00)` (negative values) now count as table cells.                                                                                                                                                                                                                                                                                   | Unsupported                                                       |
| Computed percent: direction         | A change the passage doesn't print must compute in the claim's direction. "to ₹X" is the current value and "from ₹Y" the comparison value.                                                                                                                                                                                                                                                                            | Unsupported (`partially_verified`, figure unconfirmed)            |
| Computed percent: YoY/QoQ           | When the claim states a basis, the comparison value must sit in the column ending 12 months (YoY) or 3 months (QoQ) before the current value's, using the table's column dates. With no column dates, or cells that don't line up with them, the basis is **not assumed**.                                                                                                                                            | Unsupported                                                       |
| Printed percent: direction          | Every occurrence in the passage says the opposite direction ("declined 12%", "-12%"). An occurrence with no direction or the same direction stops this. Negated words ("did not decline") don't count.                                                                                                                                                                                                                | **Contradicted** (`conflicting_evidence`)                         |
| Printed percent: basis              | Every occurrence is labelled only with the other basis ("8% q-o-q" for a YoY claim).                                                                                                                                                                                                                                                                                                                                  | **Contradicted**                                                  |
| Profit vs loss                      | The claim calls an amount a profit (loss), and every occurrence in the passage is a loss (profit): the nearest profit/loss label in its own row or phrase. In `Profit/(loss)` rows the sign decides. Bracketed and minus values are losses.                                                                                                                                                                           | **Contradicted**                                                  |
| Periods                             | Q1–Q4 FYyy, H1/H2 FYyy, 9M FYyy, FYyy, or "quarter ended …" in the claim, against "quarter / half year / nine months / year ended <date>" in the passage. Covers numeric dates, "quarter and half year ended", and every column date of a header. A different period of the same kind fails, and so does a passage stating only other kinds of period. Stacked headers that name the kind without a date stay silent. | Unsupported (another period's figures neither confirm nor refute) |
| Standalone/consolidated, deal stage | Unchanged.                                                                                                                                                                                                                                                                                                                                                                                                            | Unsupported                                                       |

The excerpt for long documents now starts with `[Columns: …]`, the table's column-date header,
alongside `[Units stated: …]`, so the basis can be checked.

Not decided by these rules, so left to the model link and the existing checks:

- Comparisons other than YoY/QoQ: half-year vs half-year, or year-to-date.
- Ratios and multiples ("0.5x").
- Ambiguous US-style dates (numeric dates are read day first).
- Periods written as "September quarter" without a year or FY.
- Direction words further than one clause from the percent.
