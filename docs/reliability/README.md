# Reliability landings

These sit on the existing NestJS API, BullMQ worker, and `@geo/queue` package. Retry with exponential backoff (500 ms, 3 attempts) and run-level fencing were already in place. This change adds the pieces that were missing from the demo path.

## Dead letter

`packages/queue/src/dead-letter.ts`

- Retryable job failures stay on `monitor-runs` or `content-publications` and keep BullMQ's backoff.
- `UnrecoverableError`, or `attemptsMade >= attempts`, copies one record onto the `dead-letter` queue.
- Job id is `dlq-{sourceQueue}-{sourceJobId}`, so a repeated `failed` event does not insert a second record.
- The worker wires this in `apps/worker/src/runtime.ts` and logs JSON: `event` `dead_letter` or `job_retry_scheduled`, plus `sourceQueue`, `jobId`, `attempt`, `status`, `error`.

Unit coverage: `packages/queue/test/dead-letter.test.ts`.

## Idempotency on monitor-task create

`POST /monitor-tasks` accepts `Idempotency-Key` (8–128 characters: letters, digits, `.`, `_`, `:`, `-`).

- The key is stored in `MonitorTask.idempotencyKey` with a unique index on `(projectId, idempotencyKey)`. A sha256 of the canonical payload (`projectId`, sorted `queryIds`, sorted `engineIds`) is stored on `MonitorTask.metadata`.
- The same key and the same payload return the original task with `idempotencyReplay: true` and do not create another row.
- The same key with a different payload returns 409.
- A missing or blank header keeps the old create behavior. Rows without a key are not constrained, because Postgres unique indexes allow many nulls.

Implementation: `packages/queue/src/idempotency.ts`, `apps/api/src/monitor-tasks/monitor-tasks.service.ts`, migration `20261211170000_monitor_task_idempotency_key`.

Concurrent duplicates: the service still reads first, which is the fast path for ordinary retries. If two requests both miss, the database decides. The losing insert waits for the winner's commit, fails with Prisma `P2002`, re-reads the committed task, and replays it, or returns 409 if its payload differs.

Before this change the lookup was read-then-insert on a JSON path with no constraint. In the e2e test below, 10 concurrent same-key requests created 8 tasks.

Proof: `apps/api/test/monitor-tasks.e2e-spec.ts`, `describe("Idempotency-Key")`, against real Postgres:

- sequential replay, reordered ids still replay, different payload returns 409, invalid key returns 400
- 5 rounds of 10 concurrent same-key, same-payload requests: one task and one set of runs per round, every response has the same id, exactly one `idempotencyReplay: false`
- 10 concurrent same-key requests split across two payloads: one task; same-payload responses replay it, the others get 409

Five repeated runs passed. In each, 43–47 duplicate requests were resolved through the `P2002` path, not the read-first path, so the race does occur and the constraint is what handles it. CI runs this file (`monitor-task e2e` step).

Scope of the guarantee: one task per `(projectId, key)`. It does not cover replays after the task row is deleted, keys reused across projects (each project gets its own task), or Redis enqueue. Enqueue is still at-least-once through `dispatchPendingRuns` and worker reconciliation.

## Structured logs

- Worker run lifecycle was already JSON (`taskId`, `runId`, `attempt`, `status`, `error`). Dead-letter events use the same shape.
- API access logs are JSON from `apps/api/src/common/request-log.middleware.ts`: `component`, `event: http_request`, `requestId`, `method`, `path`, `status`, `durationMs`. The path has no query string. Headers and bodies are not logged. `NODE_ENV=test` skips the line so e2e output stays quiet.
- Formatter covered by `packages/queue/test/idempotency.test.ts` (`formatHttpRequestLog`).

## Rate limiting (already on the API)

`apps/api/src/common/security.middleware.ts` is a sliding window per IP and path prefix. Login/register is 15 requests per minute. Paths under `/ai/` are 40. Everything else is 300. The middleware sets `X-RateLimit-*` and returns 429. It is off when `NODE_ENV=test`. Behavior test: `apps/api/test/security.e2e-spec.ts` (Jest e2e, not the default unit script).

## Load

Two separate measurements live in [LOAD_TEST.md](LOAD_TEST.md).

- `pnpm loadtest:agent` is the hashing-trick answer loop in one Node process. It does not start Nest or Postgres.
- `pnpm loadtest:api` starts the NestJS API and times `GET /health/stack` against Docker Compose Postgres and Redis (`organization.count()` and `PING`).
