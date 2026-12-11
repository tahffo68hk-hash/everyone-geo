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

Five repeated runs passed. In each, 43–47 duplicate requests were resolved through the `P2002` path, not the read-first path, so the race does occur and the constraint is what handles it. CI runs this file as part of the `API e2e` step.

Scope of the guarantee: one task per `(projectId, key)`. It does not cover replays after the task row is deleted, keys reused across projects (each project gets its own task), or Redis enqueue. Enqueue is still at-least-once through `dispatchPendingRuns` and worker reconciliation.

## API e2e baseline: the six failures that were on main

Before: 466/472 tests passed, both on a long-lived local `geo_test` and on a freshly migrated one. All six failures also happened with this branch's earlier API changes removed, so they were pre-existing. After: 474/474 (two new regression tests), on a fresh DB twice and on the long-lived DB once. CI now runs the whole suite.

| Failing test | Cause | Kind |
| --- | --- | --- |
| reports: model identity | Mock retests wrote evidence as `mock-model` with no `responseModel`, while `MockProvider` writes `geolens-mock`. The test's unscoped `findFirst` picked those rows up. | Product bug, plus a test that depended on suite order |
| content-adaptation: `qwen` must be rejected | The per-channel replay ran before the DeepSeek-only gate, so a cached channel let `qwen` through with 200. | Product bug |
| content-adaptation: labeled mock adaptation | The assertion text was stale. Fixing it exposed a masked failure: a repeat served entirely from cache reported `replayed: false` with no generation id. | Stale test, then product bug |
| content-adaptation: Douyin script into manual package | The mock script became a channel template in 27fa585. | Stale test |
| content-adaptation: budget | `ADAPTATION_MAX_OUTPUT_TOKENS` was raised to 4096 on purpose in 52e9fea. The cost bound (< $0.01) still holds and is still asserted. | Stale test |
| ai-prompt-eval: 27 schemas | There are 30 now. Replaced with a two-way check: every feature `AiService` calls has an output schema, and no schema is orphaned. | Stale test |

Fixes:

- **Retest orchestration.** Mock retests take their identity from `enginePresentation("mock")`. Fixtures that seeded `mock-model` baselines now mirror real mock output.
- **Channel adaptation.**
  - The provider gate runs before any replay.
  - Replay is provider-aware: mock rows serve only mock requests, and real rows serve only real requests.
  - A fully cached request reports `replayed: true`.

The new content-adaptation tests fail on the old service: 4 of 10. The retest assertions fail on the old service in both suites: 6 of 26.

The environment dependency was in the reports test. On old code with a fresh DB, `reports` alone passes 18/18. After one `retest-orchestration` run in the same DB, it fails, because evidence is immutable and the shared `geo_test` keeps every suite's rows. The identity checks are now scoped to the suite's own projects.

## Real-provider retests stored a synthetic answer as an authentic record (fixed)

With `ENABLE_REAL_PROVIDERS=true`, `POST /published-assets/:id/retests` with `provider: "deepseek"` never called the provider. Each item got the same templated sentence, which named and recommended the brand and cited the published asset. It was stored with `provenance: AUTHENTIC_RECORD` and `sourceType: official_api`, then analyzed as a real observation. That is a guaranteed "after" improvement made of fake data. The run reported `COMPLETED` even when the provider would have returned HTTP 500.

Fix (`apps/api/src/retest-orchestration/`):

- **Execution.** Non-mock items now go through the same `@geo/llm` `LLMProviderRegistry` path the worker uses, injected as `RETEST_PROVIDER_REGISTRY`. Evidence stores the provider's own `content`, `rawPrompt`, model identity, `sourceType`/`retrievalMode`, usage, request id, and structured citations. The published asset URL is no longer injected as a citation.
- **Provider errors.** A provider error fails the item (`PROVIDER_<KIND>`, for example `PROVIDER_SERVER`), and the run is marked `FAILED`, with no Evidence.
- **Mock retests.** Mock retests keep the deterministic path and are always `MOCK_SYNTHETIC`.
- **Creation-time checks**, all before any write:
  - The provider must have an execution path; `openai` is rejected, for example.
  - `retrievalMode`/`sourceType` must be what the provider can produce, so DeepSeek can't be labeled `official_web_ui`.
  - The query count must fit `REAL_PROVIDER_MAX_RUNS_PER_TASK`, the same cap monitor tasks use.
  - The default requested model comes from `enginePresentation`, so `qwen` no longer defaults to `deepseek-chat`.

Tests: `apps/api/test/retest-real-provider.e2e-spec.ts` (6 tests).

- **Stubbed transport.** The test injects a registry whose DeepSeek and Qwen providers use a local stub `fetch`, a fake key, and an unroutable base URL. `globalThis.fetch` is replaced with a thrower, so no test can reach a paid endpoint.
- **Before the fix,** all 6 tests failed. The stub was called 0 times. The HTTP 500 case came back `COMPLETED`. `openai`, `official_web_ui`, `browser`, and an over-cap request were all accepted, and qwen got `deepseek-chat`.

Not changed: outcome comparison and attribution carry each evidence row's `sourceType` (so mock stays visible as `mock`), but they don't treat mock-based outcomes differently. A mock retest always mentions the brand, so a mock-only loop shows a positive delta by construction.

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
