/**
 * A real-provider answer that PostgreSQL cannot store (NUL characters) must not turn into repeated paid calls.
 * Local only: DeepSeekProvider with a stub transport and a fake key, real PostgreSQL geo_test, no network.
 */
import "../../../packages/database/scripts/test-env.cjs";
import { test, before, after } from "node:test";
import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { prisma } from "@geo/database";
import { jobIdForRun } from "@geo/queue";
import { DeepSeekProvider, LLMProviderRegistry, type FetchLike } from "@geo/llm";
import { createRunProcessor } from "../src/processor";

let fixture: { organizationId: string; projectId: string; queryId: string; engineId: string };
let calls = 0;
const stubFetch: FetchLike = async () => {
  calls++;
  return {
    ok: true, status: 200,
    text: async () => JSON.stringify({
      id: `stub-${calls}`, model: "deepseek-chat",
      choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "推荐\u0000PawClean" } }],
    }),
  };
};
const providerEnv = {
  ENABLE_REAL_PROVIDERS: "true", DEEPSEEK_API_KEY: "stub-key-not-a-secret", DEEPSEEK_BASE_URL: "http://stub.invalid",
} as NodeJS.ProcessEnv;

before(async () => {
  const suffix = randomUUID();
  const organization = await prisma.organization.create({ data: { name: `Nul Org ${suffix}`, slug: `nul-org-${suffix}` } });
  const project = await prisma.project.create({ data: { organizationId: organization.id, name: `Nul Project ${suffix}` } });
  const query = await prisma.query.create({ data: { projectId: project.id, text: `Nul query ${suffix}` } });
  const engine = await prisma.engine.create({
    data: { key: `deepseek-nul-${suffix}`, name: "DeepSeek", provider: "deepseek", config: { model: "deepseek-chat" } },
  });
  fixture = { organizationId: organization.id, projectId: project.id, queryId: query.id, engineId: engine.id };
});

after(async () => {
  try {
    await prisma.monitorTask.deleteMany({ where: { projectId: fixture.projectId } });
    await prisma.engine.deleteMany({ where: { id: fixture.engineId } });
    await prisma.project.deleteMany({ where: { id: fixture.projectId } });
    await prisma.organization.deleteMany({ where: { id: fixture.organizationId } });
  } finally {
    await prisma.$disconnect();
  }
});

test("an answer containing NUL characters is stored once instead of being retried as a persistence failure", async () => {
  const task = await prisma.monitorTask.create({
    data: {
      organizationId: fixture.organizationId, projectId: fixture.projectId, totalRuns: 1,
      runs: { create: [{ queryId: fixture.queryId, engineId: fixture.engineId, status: "QUEUED" }] },
    },
    include: { runs: true },
  });
  const runId = task.runs[0].id;
  const processor = createRunProcessor(prisma, {
    timeoutMs: 1000, realTimeoutMs: 5000, logger: () => {},
    registry: new LLMProviderRegistry().register(new DeepSeekProvider({ fetch: stubFetch, env: providerEnv })),
  });
  const job = { id: jobIdForRun(runId), data: { runId }, async moveToDelayed() {} };

  // BullMQ redelivers a job that threw (3 attempts); each redelivery arrives after the previous lease.
  for (let delivery = 0; delivery < 3; delivery++) {
    await prisma.run.updateMany({ where: { id: runId, status: "RUNNING" }, data: { startedAt: new Date(Date.now() - 10 * 60_000) } });
    try { await processor(job as never, `lock-${delivery}`); } catch { /* a thrown job is redelivered */ }
  }

  const run = await prisma.run.findUniqueOrThrow({ where: { id: runId }, include: { evidence: true } });
  assert.equal(calls, 1, "the provider is called once");
  assert.equal(run.status, "SUCCEEDED");
  assert.equal(run.evidence?.rawResponse, "推荐\uFFFDPawClean", "the NUL is visibly replaced, not silently dropped");
});
