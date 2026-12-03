# Verification gold set

Stories whose correct verification result an editor has confirmed. `tests/unit/gold-set.test.ts`
replays each case through the real gate and story warnings (no API calls) and prints accuracy:

```bash
npx pnpm@10.34.7 vitest run tests/unit/gold-set.test.ts
```

## Adding a case from a real run

1. Open the run, then **View details** on a checked story, then **Export as test case** (admins only).
2. In the downloaded JSON, set `expected` to the **correct** result (it is exported as the run's
   own result): the story `status`, each material claim's status, and the warning kinds in `flags`.
3. Write `note`: what the story is and why that result is right.
4. Save it as `tests/gold/cases/<id>.json`.

If the code gets a case wrong today and the fix comes later, set `knownMiss` to the reason: the
case is reported instead of failing, and the test tells you to remove `knownMiss` once it passes.

Replay checks application code (statuses, figure checks, warnings) on the evidence and AI links the
run stored; it does not re-run searches or the AI. The eight `seed` cases are built from the gate's
regression scenarios; real exported stories are what make the set useful.
