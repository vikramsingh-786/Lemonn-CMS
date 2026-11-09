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
