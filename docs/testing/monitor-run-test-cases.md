# Test cases: monitor run and the paths around it

Critical flow: create a monitor task, enqueue one run per query × engine, worker claims and settles the run, retries or dead-letters, and a repeated create with the same idempotency key does not insert a second task.

| ID | Scenario | Preconditions | Steps | Expected | Automated | Location |
| --- | --- | --- | --- | --- | --- | --- |
| MR-01 | Job payload is only a run id | — | Parse `{ runId }` and a payload with an extra field | UUID accepted; extra field rejected | Yes | `packages/queue/test/state.test.ts` |
| MR-02 | Job id is stable | Valid run UUID | Call `jobIdForRun` twice | Both return `run-{uuid}` | Yes | `packages/queue/test/state.test.ts` |
| MR-03 | Task status rolls up from runs | Run status list | `aggregateRunStatuses` | All success → SUCCEEDED; mix of success and failure → PARTIAL; any running → RUNNING | Yes | `packages/queue/test/state.test.ts` |
| MR-04 | Settle requires the fencing token | Run row + token | `canSettleRun` with a matching and a mismatched token | Only RUNNING plus the same token can settle | Yes | `packages/queue/test/state.test.ts` |
| MR-05 | Retry stays off the dead-letter queue | attemptsMade 1 of 3, normal Error | `classifyFailure` | `retry_scheduled` | Yes | `packages/queue/test/dead-letter.test.ts` |
| MR-06 | Third failure is a dead letter | attemptsMade 3 of 3 | `classifyFailure` | `attempts_exhausted` | Yes | `packages/queue/test/dead-letter.test.ts` |
| MR-07 | Permanent provider error dead-letters immediately | attemptsMade 1, `UnrecoverableError` | `classifyFailure` and the handler | One DLQ add, job id `dlq-monitor-runs-{id}` | Yes | `packages/queue/test/dead-letter.test.ts` |
| MR-08 | Idempotency key shape | Header value | `parseIdempotencyKey` | Blank → no key; `monitor-key-1` accepted; `short` and spaces rejected | Yes | `packages/queue/test/idempotency.test.ts` |
| MR-09 | Same logical create, different id order | Two query id orders | Hash canonical payload | Hashes match | Yes | `packages/queue/test/idempotency.test.ts` |
| MR-10 | Same key, different engines | Stored hash vs new hash | `decideIdempotentReplay` | `conflict` | Yes | `packages/queue/test/idempotency.test.ts` |
| MR-11 | Access log has no secrets | Method, path, status | `formatHttpRequestLog` | JSON path only; no `?` and no bearer token | Yes | `packages/queue/test/idempotency.test.ts` |
| MR-12 | Create task returns 202 and one run per pair | Seeded user, queries, engines | `POST /monitor-tasks` | `totalRuns` equals query × engine; runs listed | Yes, Jest e2e (needs Postgres) | `apps/api/test/monitor-tasks.e2e-spec.ts` |
| MR-13 | Worker retry then success, permanent mock failure, crash restart | geo_test + Redis | Run `apps/worker` acceptance | attempt 2 succeeds; attempt 3 fails; restart finishes pending runs | Script, not in default CI | `apps/worker/e2e/acceptance.mts`, `docs/QUEUE.md` section 10 |
| MR-14 | Agent eval regression | — | `pnpm --filter @geo/agent eval -- --check` | Fact slice stays 1; at least one recorded failure; floors hold | Yes, CI | `packages/agent/test/agent.test.ts` |

Default CI (`pnpm test:unit` plus the eval command) runs MR-01 through MR-11 and MR-14. MR-12 and MR-13 need Postgres and Redis; run them before a release demo, not on every unit step.
