/**
 * Redelivery of a run whose first attempt is still in flight (BullMQ stalled-job recovery,
 * reconciliation of a lost or failed job, worker clock skew).
 * Local only: a gated stub provider, real PostgreSQL geo_test and Redis, no network.
 */
import "../../../packages/database/scripts/test-env.cjs";
import { test, before, after } from "node:test";
import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { DelayedError } from "bullmq";
import { prisma } from "@geo/database";
import { createRunQueue, jobIdForRun, reconcileRuns, type RunQueue } from "@geo/queue";
import { LLMProviderRegistry, MockProvider, type LLMProvider, type ProviderRequest, type ProviderResponse } from "@geo/llm";
import { createRunProcessor, runLeaseMs } from "../src/processor";

const TIMEOUT_MS = 1000;
const REAL_TIMEOUT_MS = 5000;
let queue: RunQueue;

class GatedProvider implements LLMProvider {
  private readonly inner = new MockProvider();
  readonly provider = this.inner.provider;
  readonly sourceType = this.inner.sourceType;
  readonly retrievalMode = this.inner.retrievalMode;
  readonly pending: Array<() => void> = [];
  calls = 0;
  async execute(request: ProviderRequest): Promise<ProviderResponse> {
    this.calls++;
    const call = this.calls;
    await new Promise<void>(resolve => this.pending.push(resolve));
    const response = await this.inner.execute(request);
    return { ...response, content: `${response.content} [call ${call}]` };
  }
  releaseAll() { for (const resolve of this.pending.splice(0)) resolve(); }
}

function fakeJob(runId: string) {
  return {
    id: jobIdForRun(runId),
    data: { runId },
    delayedUntil: undefined as number | undefined,
    delayToken: undefined as string | undefined,
    async moveToDelayed(timestamp: number, token?: string) {
      this.delayedUntil = timestamp;
      this.delayToken = token;
    },
  };
}

async function waitFor(check: () => boolean, ms = 3000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out waiting for condition");
    await delay(10);
  }
}

let fixture: { userId: string; organizationId: string; projectId: string; queryId: string; engineId: string };

before(async () => {
  queue = createRunQueue();
  const suffix = randomUUID();
  const user = await prisma.user.create({ data: { email: `redelivery-${suffix}@m3.test`, name: "Redelivery Test" } });
  const organization = await prisma.organization.create({ data: { name: `Redelivery Org ${suffix}`, slug: `redelivery-org-${suffix}` } });
  await prisma.organizationMember.create({ data: { userId: user.id, organizationId: organization.id, role: "OWNER" } });
  const project = await prisma.project.create({ data: { organizationId: organization.id, name: `Redelivery Project ${suffix}` } });
  const query = await prisma.query.create({ data: { projectId: project.id, text: `Redelivery query ${suffix}` } });
  const engine = await prisma.engine.create({
    data: { key: `mock-redelivery-${suffix}`, name: "mock-redelivery", provider: "mock", config: { delayMs: 1 } },
  });
  fixture = { userId: user.id, organizationId: organization.id, projectId: project.id, queryId: query.id, engineId: engine.id };
});

after(async () => {
  try {
    await prisma.monitorTask.deleteMany({ where: { projectId: fixture.projectId } });
    await prisma.engine.deleteMany({ where: { id: fixture.engineId } });
    await prisma.project.deleteMany({ where: { id: fixture.projectId } });
    await prisma.organizationMember.deleteMany({ where: { organizationId: fixture.organizationId } });
    await prisma.organization.deleteMany({ where: { id: fixture.organizationId } });
    await prisma.user.deleteMany({ where: { id: fixture.userId } });
  } finally {
    await queue.close();
    await prisma.$disconnect();
  }
});

async function makeRun() {
  const task = await prisma.monitorTask.create({
    data: {
      organizationId: fixture.organizationId, projectId: fixture.projectId, totalRuns: 1,
      runs: { create: [{ queryId: fixture.queryId, engineId: fixture.engineId, status: "QUEUED" }] },
    },
    include: { runs: true },
  });
  return task.runs[0].id;
}

function processorWith(provider: GatedProvider) {
  return createRunProcessor(prisma, {
    timeoutMs: TIMEOUT_MS, realTimeoutMs: REAL_TIMEOUT_MS, logger: () => {},
    registry: new LLMProviderRegistry().register(provider),
  });
}

test("a redelivery while the first attempt is in flight defers instead of calling the provider again", async () => {
  const provider = new GatedProvider();
  const processor = processorWith(provider);
  const runId = await makeRun();
  const job = fakeJob(runId);

  const first = processor(job as never, "lock-a");
  await waitFor(() => provider.calls === 1);
  const second = processor(job as never, "lock-b").then(() => undefined, (error: unknown) => error);
  try {
    await delay(300);
    assert.equal(provider.calls, 1, "the redelivered job must not call the provider while the first attempt is in flight");
  } finally {
    provider.releaseAll();
  }

  const secondError = await second;
  assert.ok(secondError instanceof DelayedError, "the redelivery is moved back to delayed, not failed or completed");
  assert.equal(job.delayToken, "lock-b");
  assert.ok(job.delayedUntil && job.delayedUntil > Date.now(), "the job is retried after the first attempt's lease");

  const firstResult = await first;
  assert.ok(firstResult?.text.endsWith("[call 1]"));
  const run = await prisma.run.findUniqueOrThrow({ where: { id: runId } });
  assert.equal(run.status, "SUCCEEDED");
  assert.equal(run.attempt, 1, "the deferred delivery does not consume an attempt");
  assert.equal(await prisma.evidence.count({ where: { runId } }), 1);

  const third = await processor(job as never, "lock-c");
  assert.equal(third, undefined, "a delivery after success is a no-op");
  assert.equal(provider.calls, 1, "the provider was called exactly once across three deliveries");
});

test("after the lease expires a redelivery takes over with a new token and the old attempt cannot commit", async () => {
  const provider = new GatedProvider();
  const processor = processorWith(provider);
  const runId = await makeRun();
  const job = fakeJob(runId);

  const first = processor(job as never, "lock-a");
  await waitFor(() => provider.calls === 1);
  const { executionToken: firstToken } = await prisma.run.findUniqueOrThrow({ where: { id: runId } });
  // The first worker is presumed dead once its attempt is older than any bounded provider call.
  await prisma.run.update({ where: { id: runId }, data: { startedAt: new Date(Date.now() - 10 * 60_000) } });

  const second = processor(job as never, "lock-b");
  await waitFor(() => provider.calls === 2);
  const takenOver = await prisma.run.findUniqueOrThrow({ where: { id: runId } });
  assert.notEqual(takenOver.executionToken, firstToken, "the takeover issues a new fencing token");

  provider.releaseAll();
  const [firstResult, secondResult] = await Promise.all([first, second]);
  const winners = [firstResult, secondResult].filter(Boolean);
  assert.equal(winners.length, 1, "exactly one attempt commits");
  assert.ok(secondResult?.text.endsWith("[call 2]"), "the stale first attempt is fenced out");
  assert.equal(await prisma.evidence.count({ where: { runId } }), 1);
  const run = await prisma.run.findUniqueOrThrow({ where: { id: runId } });
  assert.equal(run.status, "SUCCEEDED");
  assert.equal(run.attempt, 2);
});

test("reconciliation does not requeue a run whose in-flight attempt is inside its lease", async () => {
  const provider = new GatedProvider();
  const processor = processorWith(provider);
  const runId = await makeRun();
  const job = fakeJob(runId);

  const first = processor(job as never, "lock-a");
  await waitFor(() => provider.calls === 1);
  const claimed = await prisma.run.findUniqueOrThrow({ where: { id: runId } });
  try {
    // Redis has no job for this run (lost job); the first attempt is still running.
    assert.equal(await queue.getJob(jobIdForRun(runId)), undefined);
    await reconcileRuns(prisma, queue, 500, { leaseMs: runLeaseMs(TIMEOUT_MS, REAL_TIMEOUT_MS) });
    const afterReconcile = await prisma.run.findUniqueOrThrow({ where: { id: runId } });
    assert.equal(afterReconcile.status, "RUNNING", "a leased attempt is not reset to QUEUED");
    assert.equal(afterReconcile.executionToken, claimed.executionToken, "the in-flight attempt keeps its fencing token");

    const second = await processor(job as never, "lock-b").then(() => undefined, (error: unknown) => error);
    assert.ok(second instanceof DelayedError, "a delivery after reconciliation still waits for the lease");
    assert.equal(provider.calls, 1);
  } finally {
    provider.releaseAll();
  }

  assert.ok((await first)?.text.endsWith("[call 1]"), "the first attempt commits its answer");
  assert.equal(provider.calls, 1);
  assert.equal(await prisma.evidence.count({ where: { runId } }), 1);
  assert.equal((await prisma.run.findUniqueOrThrow({ where: { id: runId } })).status, "SUCCEEDED");
});

test("reconciliation still recovers a run whose lease has expired", async () => {
  const runId = await makeRun();
  await prisma.run.update({
    where: { id: runId },
    data: { status: "RUNNING", attempt: 1, executionToken: randomUUID(), startedAt: new Date(Date.now() - 10 * 60_000) },
  });
  await reconcileRuns(prisma, queue, 500, { leaseMs: runLeaseMs(TIMEOUT_MS, REAL_TIMEOUT_MS) });
  const run = await prisma.run.findUniqueOrThrow({ where: { id: runId } });
  assert.equal(run.status, "QUEUED");
  assert.equal(run.errorCode, "WORKER_INTERRUPTED");
});

test("a redelivering worker whose clock runs ahead still respects the lease", async () => {
  const provider = new GatedProvider();
  const processor = processorWith(provider);
  const runId = await makeRun();
  const job = fakeJob(runId);

  const first = processor(job as never, "lock-a");
  await waitFor(() => provider.calls === 1);
  const realNow = Date.now;
  let second: Promise<unknown>;
  try {
    // The second worker's clock is ten minutes ahead of the worker that started the attempt.
    Date.now = () => realNow() + 10 * 60_000;
    second = processor(job as never, "lock-b").then(() => undefined, (error: unknown) => error);
    await delay(300);
    assert.equal(provider.calls, 1, "the skewed worker must not call the provider while the attempt is in flight");
  } finally {
    Date.now = realNow;
    provider.releaseAll();
  }
  assert.ok((await second) instanceof DelayedError, "clock skew between workers does not shorten the lease");
  assert.ok((await first)?.text.endsWith("[call 1]"));
  assert.equal(provider.calls, 1);
  assert.equal(await prisma.evidence.count({ where: { runId } }), 1);
});
