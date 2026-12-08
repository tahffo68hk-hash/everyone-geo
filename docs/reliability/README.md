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

- The key and a sha256 of the canonical payload (`projectId`, sorted `queryIds`, sorted `engineIds`) are stored on `MonitorTask.metadata`.
- The same key and the same payload return the original task with `idempotencyReplay: true` and do not create another row.
- The same key with a different payload returns 409.
- A missing or blank header keeps the old create behavior.

Implementation: `packages/queue/src/idempotency.ts`, `apps/api/src/monitor-tasks/monitor-tasks.service.ts`.

Limit: the lookup is read-then-insert. Two requests with the same key in the same instant can both miss and both insert, because there is no unique index on the JSON key. Sequential retries (the usual client case) replay correctly.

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
