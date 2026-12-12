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

## Mock-based outcomes counted as improvements (fixed)

Outcome comparison and attribution kept each evidence row's `sourceType` but ignored it. A mock retest always mentions the brand and cites the published asset, so a mock-only loop (mock baseline, mock retest) was stored as `COMPARABLE` with `ABSENT_TO_PRESENT` and attributed `LIKELY_RELATED` via `DIRECT_ASSET_CITATION`. It was then counted as an improvement in the run summary, the outcome workspace, the verification list, and learning observations.

Fix:

- **Comparison** (`apps/api/src/outcome-comparison/`):
  - An outcome that would be comparable, but whose before or after snapshot is mock (`sourceType` or `provider` is `mock`), gets the new status `SYNTHETIC_EVIDENCE`.
  - Its summary starts with a mock-evidence note. The delta is still stored for inspection.
  - Run summaries count it in `syntheticItems` and keep it out of the comparable and change counters.
  - A mock baseline against a real retest was already `INCOMPATIBLE` through the provider mismatch, and stays that way.
- **Attribution:**
  - A synthetic outcome is `INSUFFICIENT_EVIDENCE` with reason `SYNTHETIC_EVIDENCE` and no observed change. The missing-baseline, missing-retest, and incompatible checks still take precedence.
  - Workspace and verification-list aggregates use the same rule, even for rows written before the fix.
- **Learning observations:**
  - A synthetic outcome yields one `MEASUREMENT_LIMITATION` observation and no metric observations.
  - Regenerating removes metric observations that were derived from the mock delta.
- **Stored rows:**
  - Migration `20261211190000_outcome_synthetic_evidence` reclassifies existing outcome, attribution, and learning rows from their stored snapshots.
  - Reads regenerate stale rows too.
- **UI:**
  - The workspace table and drawer show a "模拟证据（不可比）" (mock evidence, not comparable) badge, with a filter option.
  - The drawer explains why the delta is hidden.
  - The overview card shows how many items were left out as mock evidence.
  - Delta cells were already hidden for non-comparable outcomes.

Tests: `apps/api/test/outcome-synthetic.e2e-spec.ts` (7 tests, local only; the real-provider control uses the stubbed DeepSeek transport with `globalThis.fetch` blocked).

- **Before the fix,** 6 of the 7 failed. Only the real-provider control passed.
- **Fixture changes in other suites.** The suites that tested comparable outcomes and attribution with mock-labeled fixtures (`outcome-comparison`, `outcome-attribution`, `m10-full-loop`) now use real-labeled fixtures. The m10 golden path retests through the stubbed DeepSeek provider. Gold labels and expectations are unchanged.

Checked, not changed: Redis enqueue for monitor runs. `dispatchPendingRuns` adds jobs with a deterministic id (`run-<runId>`), so re-dispatching a queued run is a BullMQ no-op. `claimRun` locks the task row, skips terminal runs, and issues a fresh fencing token, so a stale worker cannot commit. The stalled-job case is covered in the next section.

## Stalled-job redelivery called the provider twice (fixed)

Run jobs hold a 10 s BullMQ lock (`WORKER_LOCK_DURATION_MS`), renewed by a timer, but a real provider call may take up to 60 s (`REAL_PROVIDER_TIMEOUT_MS`). If renewal misses, for example during a Redis blip or a blocked event loop, the stalled-job checker hands the job to another worker while the first call is still running.

`claimRun` took over any non-terminal run, so the second worker called the provider again. When the first answer came back, its settle was fenced out and the paid response was thrown away.

These records were never duplicated:
- Evidence: `runId` is unique, and evidence is written inside the fenced settle.
- Analysis: there's one analysis per evidence row.
- Run result.
- Usage and cost: monitor runs write no usage or cost rows.

Fix (`packages/queue/src/state.ts`, `apps/worker/src/processor.ts`):
- **Lease.** A RUNNING run's claim is treated as a lease for its bounded window: `max(WORKER_TIMEOUT_MS, REAL_PROVIDER_TIMEOUT_MS) + 5 s`, measured from `startedAt`.
- **Redelivery inside the lease.** `claimRun` throws `RunLeaseHeldError`. The processor then moves the job back to delayed until the lease ends (`job.moveToDelayed` + `DelayedError`), without calling the provider or spending a BullMQ attempt.
- **Retry after the lease.**
  - If the first attempt has settled, the retry is a no-op.
  - If the first worker died, the retry takes over with a new fencing token, exactly as before. The old attempt still can't commit.

Cost of the fix:
- **Slower crash recovery.** After a crash, a run is retried once its lease ends, about 65 s with the defaults, instead of on the first redelivery.

The clock-skew and lost-job gaps that this left open are fixed in the next section.

Tests: `apps/worker/test/redelivery.integration.test.ts`, which uses a gated stub provider, the real `geo_test` Postgres, and no network.
- **Redelivery mid-flight.** A redelivery during an in-flight attempt is deferred; the provider is called once across three deliveries and there's one evidence row. Before the fix this failed: the provider was called a second time.
- **Takeover after the lease (control).** After the lease, a redelivery takes over with a new token and the stale attempt is fenced out. This passes both before and after the fix.
- **CI.** CI now runs the whole worker integration suite (34 tests, local HTTP stubs only), which it didn't run before.

## Reconciliation reset a leased run, and worker clocks set the lease (fixed)

Two gaps remained after the lease above.

**Reconciliation ignored the lease.**
- `reconcileRuns` resets a RUNNING run to QUEUED, clearing its token, when the run's job is missing, `completed`, or `failed`.
- That also happens while the first worker is alive: Redis can lose the job, or BullMQ can mark it `failed` after it stalls more than `maxStalledCount: 1` times.
- Once reset, the run is a plain QUEUED run. The next dispatch claims it without a lease check and calls the provider again, and the first worker's answer is fenced out.

**The lease used worker clocks.**
- `startedAt` came from the claiming worker's clock, and the lease check used the redelivering worker's clock.
- A worker whose clock ran more than the 5 s margin ahead treated a live attempt as expired and called the provider again.

Fix (`packages/queue/src/state.ts`, `packages/queue/src/index.ts`, `apps/worker/src/runtime.ts`):
- **Database clock.** `claimRun` stamps `startedAt` from PostgreSQL `now()` and checks the lease against `now()`, inside the task-locked transaction. Only one clock is involved.
- **Reconciliation respects the lease.** `reconcileRuns` and `recoverRun` take the same `leaseMs`; the worker passes `runLeaseMs(...)` from its own timeouts.
  - A RUNNING run inside its lease is skipped. Its BullMQ job isn't removed, and `recoverRun` re-checks the lease under the lock.
  - Once the lease ends, recovery is unchanged.

Tests (same file, now 5 tests):
- **Reconciliation inside the lease.** With the first attempt in flight and no Redis job, the run stays RUNNING with its original token. A later delivery is deferred, the provider is called once, and there's one evidence row. Before the fix this failed: the run was reset to QUEUED.
- **Clock skew.** A redelivering worker whose `Date.now()` is 10 minutes ahead still defers. Before the fix this failed: it called the provider a second time.
- **Expired lease (control).** Reconciliation still recovers a RUNNING run whose lease has expired (`WORKER_INTERRUPTED`). This passes before and after.

Test isolation:
- **Serial worker tests.** `reconcileRuns` scans every non-terminal run in `geo_test`, so worker test files now run serially (`--test-concurrency=1`). Run in parallel, `worker.integration`'s lease-less reconcile test reset another file's in-flight run.
- **PARTIAL test flake.** `worker.integration`'s PARTIAL test assumed `task.runs` came back in creation order. That order isn't guaranteed, so the test sometimes failed; it now picks runs by engine.

## Unstorable provider answers: repeated paid calls and stuck retests (fixed)

PostgreSQL text and jsonb columns cannot hold the NUL character (U+0000). When a real provider's answer contained one:

- **Monitor worker.** The evidence write failed and was reported as a transient `PERSISTENCE_FAILED`. BullMQ then redelivered the job, and each retry called the provider again for an answer that could never be stored. A local stub showed 3 provider calls, no evidence, and a final `FAILED / RETRY_EXHAUSTED`, which hides the real cause.
- **Retest API.** `POST /published-assets/:id/retests` returned 500. The provider had answered, but the RetestRun and its item stayed `RUNNING`, and `process` treats `RUNNING` as "already in progress", so the retest could never complete or be retried. The Run, Evidence, Analysis, and item writes were separate statements, so any failure partway through could leave a SUCCEEDED run with no evidence.

Fix:

- **`@geo/llm` (DeepSeek and Qwen).** NUL characters in the answer are replaced with U+FFFD (`packages/llm/src/text.ts`). The replacement character keeps the substitution visible in the stored evidence, instead of silently dropping the character.
- **Retest real-provider items** (`apps/api/src/retest-orchestration/`).
  - The Run, Evidence, Analysis, and item link are written in one transaction.
  - If that transaction fails, the item becomes `FAILED` with `PERSISTENCE_FAILED` and no evidence, and the run settles as `FAILED` or `PARTIAL`. Both statuses can be retried with `process`, which re-runs only the items that didn't succeed.

Tests (all local stubs):

- **Unit tests.** `packages/llm/test/llm.test.ts` and `qwen.test.ts` check that a NUL in the answer comes back as U+FFFD.
- **Worker.** `apps/worker/test/unstorable-answer.integration.test.ts` runs a real `DeepSeekProvider` with a stub transport across three deliveries. Before the fix: 3 provider calls and `RETRY_EXHAUSTED`. After: 1 call, `SUCCEEDED`, and evidence containing U+FFFD.
- **Retest API.** `apps/api/test/retest-real-provider.e2e-spec.ts` uses a test-only wrapper that hands back raw, unstorable content, so the failure happens regardless of the provider fix. Before the fix: HTTP 500, with the run and item stuck `RUNNING`. After: `FAILED` with `PERSISTENCE_FAILED`, no orphan run or evidence, and a later `process` call completes the retest.

Not changed:
- **Mock retest items** still write their rows as separate statements. Mock output is fixed text, so it has no unstorable input.
- **Retests interrupted mid-request** used to stay `RUNNING`; that is fixed in the next section.

## A retest left RUNNING by a crashed request could never recover (fixed)

A retest is processed synchronously inside the HTTP request, which can take minutes with a real provider. If that request died partway through (a process restart, a deploy, an OOM kill), the RetestRun stayed `RUNNING`. `process` returned early for any `RUNNING` run, as protection against concurrent calls, so the retest could never be completed or retried.

Fix (`apps/api/src/retest-orchestration/`, migration `20261211200000_retest_run_lease`), matching the monitor-run lease:

- **Lease columns.** `retest_runs.heartbeat_at` and `lease_token` hold the lease, and every timestamp comes from PostgreSQL (`timezone('UTC', now())`), never from an API process's clock.
- **Taking the lease.** `process` takes it with a single conditional `UPDATE`. It succeeds only if the run is runnable (`PENDING`, `QUEUED`, `PARTIAL`, `FAILED`), or `RUNNING` with a lease older than `DEFAULT_REAL_PROVIDER_TIMEOUT_MS + 5 s` (or no lease at all, as for rows from before the migration). Two concurrent calls can't both win, and a run whose request is still alive isn't taken over.
- **Renewal.** The lease is renewed before each item, and each item makes at most one bounded provider call.
- **Fencing.** Every write (item start, Run/Evidence/Analysis, failed item, final status) runs in a transaction that first renews the lease using this request's token. If another request took over in the meantime, the write is rolled back and the stale request stops without writing anything.

Tests: four new cases in `apps/api/test/retest-real-provider.e2e-spec.ts` (stubbed DeepSeek transport, `globalThis.fetch` blocked). Before the fix, the three behavior tests failed; the lease-fresh case is a control and passes either way.
- **Takeover after expiry.** A `RUNNING` retest with an expired lease is taken over: 1 provider call, `COMPLETED`, 1 evidence row. Before the fix, `process` returned `RUNNING` and made no call.
- **Fresh lease (control).** A `RUNNING` retest with a fresh lease is left alone: 0 provider calls.
- **Concurrent calls.** Two concurrent `process` calls on an expired run produce 1 provider call and 1 evidence row; the second call sees `RUNNING`.
- **Stale holder.** A request stalls past its lease and another request takes over and completes. When the stalled request wakes up, its write is rejected, so there is still exactly 1 evidence row, owned by the takeover.

A stale request that outlives its lease can still have made its own provider call; only one result is ever stored. This is the same at-least-once trade-off as the monitor-run lease.

## Mock and manual publishes accepted as platform confirmation (fixed)

`PLATFORM_CONFIRMED` means a real platform connector returned a publish receipt. Two entry points checked this differently:

- **`POST /publications/:id/confirm-asset`.** It accepted `PLATFORM_CONFIRMED` if any attempt was `PUBLISHED`, or if the publication status was `PUBLISHED`. In the default mock mode, every `createPublication` records a `PUBLISHED` attempt with `publisher = "mock"` and a `mock_…` external ID. Any user could then submit a plausible URL as `PLATFORM_CONFIRMED`. The asset was stored with `publicationTimeSource = PLATFORM_RECEIPT`, the publication was set to `PUBLISHED`, and the schedule item was set to `DONE`. Outcome comparison and learning treat these assets as verified.
- **`POST /projects/:id/published-assets` with a `publicationId`.** It rejected `publisher = "mock"`, but it accepted the `manual_assisted` attempt that `confirm-manual-published` writes. That turned a human-entered URL into a platform confirmation.

The project's own trust scenario F1-005 (`apps/api/test/f1-f2-trust.scenarios.json`) states that neither may happen, and it was marked as an expected current failure.

Fix (`apps/api/src/content-execution/content-execution.service.ts`): both entry points call one check. It requires a `PUBLISHED` attempt with `publisher = "real"` whose external ID and URL are not mock, fake, or localhost. Otherwise the request returns 400 and nothing is written. `MANUAL_VERIFIED` and `UNVERIFIED` are unchanged.

Tests (`apps/api/test/publication-lineage.e2e-spec.ts`, mock publisher only):
- **Mock receipt.** Test 2 now first submits `PLATFORM_CONFIRMED` on the mock-published publication. It expects 400, no asset, and a schedule item that is not `DONE`. It then writes a real-connector receipt fixture and confirms (201), so the lineage tests still run.
- **Manual receipt.** New test 11 runs `confirm-manual-published`, then tries `PLATFORM_CONFIRMED` through both entry points. It expects 400 from each, and no asset is written.

Before the fix, test 2 got 201 instead of 400, which also failed the lineage tests that depend on it (3, 4, 8, 10), and test 11 got 201. `m10-full-loop` test 1.2 had confirmed a `PUBLISHED` publication with no attempts at all, so its fixture now includes the real-connector receipt.

### The confirmation must match the receipt

The check above only required that a real receipt existed. It never compared the receipt with what was submitted. A publication whose connector recorded post A could therefore be confirmed as `PLATFORM_CONFIRMED` with post B's URL or ID. The asset stored post B as platform-confirmed and linked to the receipt's publication.

Rule (both entry points, `matchPlatformReceipt`):
- **Every submitted identifier must match one receipt.** Each identifier submitted with `PLATFORM_CONFIRMED` (`canonicalUrl`, `externalAssetId`) must be recorded on the same real receipt and match it. If the receipt didn't record that identifier, it can't be verified, and the request is rejected too. Example: the receipt has only an ID and the request sends a URL. Use `MANUAL_VERIFIED` with a note for identifiers the platform didn't return.
- **Errors:** if no receipt matches, the request returns 400 with the recorded identifiers in the message, and nothing is written.
- **Stored values:** the asset stores the receipt's own URL and ID, not the submitted spelling, and links to that receipt attempt (`publicationAttemptId`). A second confirmation with another spelling of the same URL is deduplicated to the same asset.
- **IDs** are opaque and compared exactly, after trimming surrounding whitespace.

URL normalization (`normalizeReceiptUrl`) only removes differences that can't point at a different post:
- **Normalized:**
  - scheme and host case, plus the default port (the WHATWG `URL` parser does this);
  - the fragment (`#…`), which is never sent to the server;
  - one trailing slash on a non-root path. Connectors build some receipt URLs with one, such as LinkedIn `/feed/update/<id>/` and Pinterest `/pin/<id>/`, and people often paste them without it.
- **Kept as is:**
  - `http` vs `https`;
  - subdomains, including `www`;
  - path case, since IDs in paths are often case-sensitive;
  - the query string. WeChat article links, for example, carry `__biz`, `mid` and `idx` in the query, and `idx` selects a different article in the same push.
  
  These can identify different content, and a false match would let one post's receipt confirm another.
- URLs that can't be parsed, aren't http(s), or contain credentials never match. Separately, the existing evidence check still only accepts a lowercase `http://` or `https://` prefix.

Test (`publication-lineage.e2e-spec.ts` test 12, local fixtures only): the receipt records `https://mp.weixin.qq.com/s/Receipt-Post-321` and `wx_article_321`.
- **Rejected:** eight confirmations: a different URL, a different ID, a correct ID with a wrong URL, a correct URL with a wrong ID, a lower-cased path, an added `?idx=2`, `http://`, and a different subdomain.
- **Accepted:** `https://MP.Weixin.QQ.com:443/s/Receipt-Post-321/#top` is accepted. It stores the receipt's URL and ID and links the receipt attempt; resubmitting the exact receipt values returns the same asset.
- **ID-only receipt:** submitting a URL is rejected, and submitting just the matching ID is accepted.
- **Manual entry:** a mismatched URL through the manual entry point is rejected.

Before the fix, all eight mismatches returned 201 and wrote 8 `PLATFORM_CONFIRMED` assets. The ID-only receipt accepted an unverifiable URL, and manual entry accepted the mismatched URL.

## Diagnosis counted brand-naming CUSTOM questions that the report excludes (fixed)

A report's main metrics only use questions in the natural-discovery scope (`isMetricEligible`). That excludes `BRANDED_SANITY` questions and `CUSTOM` questions whose text names the target brand (`contamination.status = TARGET_MENTIONED`). The query workspace allows the latter, with a warning, and stores them with `sanity = false`.

Diagnosis built its sample by dropping only `sanity` questions, even though its own comment says the denominator must match the report. It then combined the report's visibility rate, computed over the eligible questions, with its own larger count. Reproduction (`diagnosis.e2e-spec.ts`): 4 discovery questions, 1 of which mentions the brand, plus 2 `CUSTOM` questions that name it. The report correctly shows 25% visibility over 4 questions, but the diagnosis reported:
- `LOW_VISIBILITY`: "6 analyzed questions, brand mentioned in only 2", with 4 absent. The real values are 4, 1 and 3.
- The small-sample warning: "only 6 analyzed questions" instead of 4.

The brand-naming questions also fed the per-question rules (recommendation among mentioned questions, competitor and query gaps) as if they were natural observations.

Fix (`apps/api/src/diagnosis/diagnosis.service.ts`): each question fact is excluded with the same `isMetricEligible` predicate the report uses. Every diagnosis rule already skips excluded facts, so its counts and findings now match the report's scope. After the fix, the same fixture reports 4 analyzed, 1 mentioned, 3 absent, and a sample of 4.

Also checked this pass, with nothing to fix:
- **Route authentication:** every controller except `health` and public report links has a class-level `AuthGuard`, and every service method that takes a user ID goes through a membership or scoping check.
- **Retried runs:** a monitor task has one `Run` per query and engine (`@@unique([monitorTaskId, queryId, engineId])`), worker retries reuse that row, `Evidence.runId` is unique, and `Analysis` is unique per evidence and version. Report and diagnosis numbers therefore cannot double-count retries.
- **Mock and failed samples:**
  - Benchmark metrics only count `SUCCEEDED` runs with an analysis of the requested version, and they separate mock from real by engine provider.
  - With real providers disabled, the DeepSeek and Qwen providers throw instead of falling back to mock, so those runs end `FAILED` rather than producing synthetic evidence.
  - The AI gateway records the provider that actually answered.

## Stored diagnoses, experiment tallies and the share page kept the old question scope (fixed)

The previous fix changed how new diagnoses are computed. Three places still showed numbers from the wider scope.

- **Stored diagnoses were reused.** `POST /reports/:id/diagnoses` is idempotent per report and version, so pressing "generate diagnosis" on a report with brand-naming CUSTOM questions returned the stored pre-fix row. The user kept seeing "6 个已分析测试问题中，品牌仅在 2 个回答中被提及" (brand mentioned in 2 of 6 analyzed questions) while the report said 1 of 4.
  - New rows record `metadata.sampleScope = "METRIC_ELIGIBLE"`.
  - A row without the marker is stale only if its report actually ran a non-sanity question that `isMetricEligible` excludes. Older rows for every other report had the same counts and are still reused.
  - A stale row is not reused: the POST writes a new diagnosis, which sorts first.
  - The list, get and findings endpoints return `staleSampleScope`. The diagnosis pages show a notice with a regenerate button, and the recommendation and opportunity lists mark items built from a stale diagnosis, because their counts are copied from its findings.
- **Experiment evaluations counted excluded questions.** `ExperimentsService.runQueryFacts` passed every executed question to the evaluator. The outcome was unaffected, because it uses the report metrics, but the per-question tallies ("新增可见" gained visibility, "无变化" unchanged, and so on) and the stored question deltas included brand-check and brand-naming CUSTOM questions. In the experiments fixture, a brand-naming question made "gained visibility" 4 when the report scope has 3.
  - Per-question facts now go through `isMetricEligible`, and new evaluations record `summarySnapshot.queryScope`.
  - Evaluations are immutable by design (a new version coexists; v1 is not recomputed), so older evaluations are not rewritten. Instead they get `staleQueryScope: true` when they stored a delta for an excluded question, and the experiment page says the tallies use the old scope.
  - Execution counts (planned queries, expected calls, succeeded runs) still include those questions, because they are executed.
- **The public share page** labelled `completion.analyzedRuns` as "有效意图提问" (valid-intent questions) next to a score computed from the metric scope. That column counts every analyzed run. The page now uses the analyzed questions in `metricsSnapshot.byQuery` (`apps/web/src/lib/report-scope.ts`).

Regression tests:
- `diagnosis.e2e-spec.ts` simulates a pre-fix row (marker removed, old summary text), then checks that the POST regenerates it with the report's counts, that a second POST reuses the new row, that the old row is flagged, and that a marker-less row for an unaffected report is still reused.
- `experiments.e2e-spec.ts` adds a brand-naming CUSTOM question to the shared fixture and checks the tallies, deltas and stale flag.
- `apps/web/scripts/report-scope.test.mjs` covers the share-page count. The web package's offline tests now run in CI.

Checked with nothing to fix: the overview cards read the report summary, and opportunities only use diagnosis evidence links. Content strategy, content execution and the AI context take an explicit diagnosis ID and never pick a "latest" one. There is no separate report export; the public report returns the frozen snapshot.

## The web app showed demo data and missing numbers as real results (fixed)

The report detail page already labels `metricSource` and prints "—" for a missing rate. Three other screens did not.

- The overview called every latest report "基于最新报告实测" (measured from the latest report), including `metricSource: "demo"`. A failed report-list request was also shown as "尚未开始监测" (monitoring has not started), because `Promise.allSettled` never rejects.
- The public share page turned a missing visibility or recommendation rate into 0 and the grade "严重截流" (severe loss). An unanalyzed question was badged "未提及" (not mentioned). A competitor share the report could not compute (`null`) was drawn as 0.0% with a 5% bar. A demo report still showed a grid of real model names.
- The report list colored a missing visibility rate with the same red as a measured 0%.

The display rules live in `apps/web/src/lib/report-scope.ts` and are covered by `apps/web/scripts/report-scope.test.mjs`. That file, and the rest of the web package's offline tests, now run in CI. `scripts/check-ui-zh.mjs` is not in CI: it already fails on the existing label "Provider" in the quick-start page. The smoke and Playwright scripts need a running web server.

## Report completion and dashboard comparisons

### Failed and skipped runs

With one analyzed success and one failure without evidence, a partial report showed two analyzed runs. The old check accepted `undefined` when the evidence row was missing. New reports count a run in `completion.analyzedRuns` only when it succeeded and has an analysis for the selected version. That count includes analyzed brand checks. In the diagnosis fixture, six runs have analyses and four questions contribute to visibility.

The report list divided successes by `completedRuns`, which already counts successes. The comparison warning added failures to that denominator but still missed skipped questions. Both now use the plan frozen in `metricsSnapshot.plannedRuns`. One success and one failure display as 1/2. Two manual submissions and one skip display as 2/3. If an old snapshot lacks a plan, the list shows only the success count and the warning leaves the denominator unknown.

Existing reports retain their original analysis counts. Generating another report for the same run applies the corrected count without changing the original snapshot.

### Dashboard trends

The two newest reports in a project can come from different runs, sources or question sets. A demo baseline of 25% and a real-source report at 35% used to produce a green “↑ 10.0%”. Even equal rates showed an up arrow.

The dashboard checks only the two newest reports. It shows a change when both are complete real-source reports from distinct runs with all successes analyzed, equal sample counts, matching suites and versions, engines, known requested and response models, analysis versions and competitor sets. The list also supplies a fingerprint of the frozen metric questions using their text, category, intent and order. Swapping an enabled question can leave the suite version and count unchanged, so a missing or different fingerprint suppresses the arrow.

Each rate needs a value in both reports. A measured zero counts. A comparable change from 25% to 35% shows as 10.0 percentage points (`10.0pp`). A tie shows “持平” without an arrow. These checks compare report snapshots in creation order, with no claim about the cause of a change.

Local regression fixtures live in `apps/api/test/reports.e2e-spec.ts`, `apps/api/test/manual-measurements.e2e-spec.ts` and `apps/web/scripts/report-scope.test.mjs`.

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
