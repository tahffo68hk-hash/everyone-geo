# Regression checklist

Use this before merging a change that touches monitor runs, the worker, publication enqueue, or the brand-visibility agent. Check the box only after the command finishes.

## Always (CI does these on the pull request)

- [ ] `pnpm --filter @geo/database exec prisma generate` (CI does this before build)
- [ ] `pnpm build:packages`
- [ ] `pnpm test:unit` (core, llm, queue, agent)
- [ ] `pnpm --filter @geo/agent eval -- --check` (accuracy floor, fact slice, at least one failure case)
- [ ] `pnpm typecheck`
- [ ] `pnpm lint`
- [ ] `pnpm build:api` and `pnpm build:worker`

## When the diff touches `packages/queue` or `apps/worker`

- [ ] Dead-letter cases in `packages/queue/test/dead-letter.test.ts` still pass (part of `test:unit`)
- [ ] Retry log is `job_retry_scheduled` and the terminal log is `dead_letter`
- [ ] `jobIdForRun` / DLQ job id did not change shape unless the PR says so
- [ ] No log line contains a key, cookie, or connection string

## When the diff touches monitor-task create

- [ ] Blank `Idempotency-Key` still creates a task
- [ ] Same key + same query and engine ids returns `idempotencyReplay: true` and the same task id
- [ ] Same key + a different engine id returns 409
- [ ] `apps/api/test/monitor-tasks.e2e-spec.ts` against geo_test if Postgres is up

## When the diff touches the agent or the corpus

- [ ] `fact`, `definition`, `memory`, `compare`, `tool`, and `abstain` accuracy stay at 1
- [ ] `hard` accuracy stays at 0, and the five failure ids are still explained in the report
- [ ] `ENABLE_REAL_PROVIDERS` is still false on the graded command
- [ ] Load command still prints QPS and P95 if you changed `answer()` or the HTTP harness (`pnpm --filter @geo/agent loadtest`)

## When the diff touches publication

- [ ] `PUBLICATION_MODE=mock` still returns `mock_` ids (`packages/queue/test/publication-mode.test.ts`)
- [ ] Real mode on `executePublication` still fails closed with `REAL_PUBLICATION_NOT_WIRED`
