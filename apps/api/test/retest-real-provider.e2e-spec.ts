import "../../../packages/database/scripts/test-env.cjs";
import { Test } from "@nestjs/testing";
import { INestApplication, ValidationPipe } from "@nestjs/common";
import cookieParser from "cookie-parser";
import request from "supertest";
import { randomUUID } from "node:crypto";
import { prisma } from "@geo/database";
import { DeepSeekProvider, LLMProviderRegistry, MockProvider, QwenProvider, enginePresentation, type FetchLike, type LLMProvider } from "@geo/llm";
import { AppModule } from "../src/app.module";
import { RETEST_PROVIDER_REGISTRY } from "../src/retest-orchestration/retest-provider-registry";

// Real-provider retests must store what the provider actually answered. Everything here runs against a
// local stub transport: the DeepSeek provider gets its own env with a fake key and an unroutable base URL,
// and globalThis.fetch is replaced so any stray real HTTP call fails the test instead of reaching a paid API.
async function waitUntil(check: () => boolean, ms = 5000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out waiting for condition");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function withUnstorableOverride(inner: LLMProvider, content: () => string | null): LLMProvider {
  return {
    provider: inner.provider,
    sourceType: inner.sourceType,
    retrievalMode: inner.retrievalMode,
    async execute(request) {
      const response = await inner.execute(request);
      const override = content();
      return override === null ? response : { ...response, content: override };
    },
  };
}

describe("Retest with a real provider (stubbed transport)", () => {
  let app: INestApplication;
  let http: any;
  let cookies: string[];
  let projectId: string;
  let assetId: string;
  let queryIds: string[];

  const suffix = randomUUID().slice(0, 8);
  const password = "retest-real-pass-123";
  const stubAnswer = "这是 Provider 的真实回答：没有提到任何具体品牌。";
  const stubCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
  let stubStatus = 200;
  let stubContent = stubAnswer;
  // Set to make the provider hand back an answer PostgreSQL cannot store (bypasses the provider's own mapping).
  let unstorableContent: string | null = null;

  // When set, the first provider call of a test waits for it (an attempt that is still in flight).
  let firstCallGate: Promise<void> | null = null;
  const stubFetch: FetchLike = async (url, init) => {
    stubCalls.push({ url, body: JSON.parse(init.body) });
    if (firstCallGate && stubCalls.length === 1) await firstCallGate;
    const payload = {
      id: `stub-${stubCalls.length}`,
      model: "deepseek-v4-flash",
      choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: stubContent } }],
      usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 },
    };
    return { ok: stubStatus === 200, status: stubStatus, text: async () => JSON.stringify(payload) };
  };
  const providerEnv = {
    ENABLE_REAL_PROVIDERS: "true",
    DEEPSEEK_API_KEY: "stub-key-not-a-secret",
    DEEPSEEK_BASE_URL: "http://stub.invalid",
  } as NodeJS.ProcessEnv;

  const savedEnv: Record<string, string | undefined> = {};
  const envKeys = ["ENABLE_REAL_PROVIDERS", "REAL_PROVIDER_MAX_RUNS_PER_TASK", "DEEPSEEK_API_KEY", "QWEN_API_KEY", "FORCE_REAL_AI"];
  const realFetch = globalThis.fetch;

  beforeAll(async () => {
    for (const key of envKeys) savedEnv[key] = process.env[key];
    delete process.env.DEEPSEEK_API_KEY;
    delete process.env.QWEN_API_KEY;
    delete process.env.FORCE_REAL_AI;
    process.env.ENABLE_REAL_PROVIDERS = "true";
    process.env.REAL_PROVIDER_MAX_RUNS_PER_TASK = "2";
    globalThis.fetch = (async () => {
      throw new Error("real network call attempted in a stubbed test");
    }) as typeof fetch;

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(RETEST_PROVIDER_REGISTRY)
      .useValue(new LLMProviderRegistry()
        .register(new MockProvider())
        .register(withUnstorableOverride(new DeepSeekProvider({ fetch: stubFetch, env: providerEnv }), () => unstorableContent))
        .register(new QwenProvider({ fetch: stubFetch, env: providerEnv })))
      .compile();
    app = moduleRef.createNestApplication();
    app.use(cookieParser());
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await app.init();
    http = app.getHttpServer();

    const email = `retest-real-${suffix}@retest.test`;
    const reg = await request(http).post("/auth/register").send({ email, name: "Real Retest", password }).expect(201);
    const orgId = reg.body.organization.id;
    const userId = reg.body.user.id;
    const login = await request(http).post("/auth/login").send({ email, password }).expect(200);
    cookies = (login.headers["set-cookie"] as unknown as string[]) || [];

    const project = await prisma.project.create({ data: { organizationId: orgId, name: `Real retest ${suffix}` } });
    projectId = project.id;
    await prisma.brand.create({ data: { projectId, name: "PawClean", aliases: [] } });
    const q1 = await prisma.query.create({ data: { projectId, text: `静音宠物饮水机推荐 ${suffix}` } });
    const q2 = await prisma.query.create({ data: { projectId, text: `宠物饮水机怎么选 ${suffix}` } });
    const q3 = await prisma.query.create({ data: { projectId, text: `宠物饮水机噪音 ${suffix}` } });
    queryIds = [q1.id, q2.id, q3.id];

    const draft = await prisma.contentDraft.create({
      data: { organizationId: orgId, projectId, title: `Draft ${suffix}`, status: "PUBLISHED", createdById: userId },
    });
    const revision = await prisma.contentRevision.create({
      data: { draftId: draft.id, version: 1, body: "body", generatedById: userId },
    });
    const asset = await prisma.publishedAsset.create({
      data: {
        organizationId: orgId,
        projectId,
        draftId: draft.id,
        revisionId: revision.id,
        platform: "WECHAT",
        title: `PawClean 发布文章 ${suffix}`,
        canonicalUrl: "https://mp.weixin.qq.com/s/real-retest-asset",
        verificationStatus: "PLATFORM_CONFIRMED",
        sourceType: "PLATFORM_PUBLISH",
        verifiedAt: new Date("2026-09-01T12:00:00Z"),
        publishedAt: new Date("2026-09-01T12:00:00Z"),
      },
    });
    assetId = asset.id;
  });

  afterAll(async () => {
    globalThis.fetch = realFetch;
    for (const key of envKeys) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
    await app?.close();
  });

  beforeEach(() => {
    stubCalls.length = 0;
    stubStatus = 200;
    stubContent = stubAnswer;
    unstorableContent = null;
    firstCallGate = null;
  });

  const createRetest = (body: Record<string, unknown>) =>
    request(http).post(`/published-assets/${assetId}/retests`).set("Cookie", cookies).send({ forceNew: true, ...body });

  it("stores the provider's actual answer, model identity and citations, not a synthetic template", async () => {
    const res = await createRetest({ provider: "deepseek", queryIds: queryIds.slice(0, 2) }).expect(201);
    expect(res.body.status).toBe("COMPLETED");
    expect(stubCalls).toHaveLength(2);
    expect(stubCalls[0].url).toBe("http://stub.invalid/chat/completions");

    const items = await prisma.retestItem.findMany({ where: { retestRunId: res.body.id } });
    expect(items.every((item) => item.status === "SUCCEEDED" && item.evidenceId)).toBe(true);
    const evidence = await prisma.evidence.findMany({
      where: { id: { in: items.map((item) => item.evidenceId!) } },
      include: { analyses: true },
    });
    expect(evidence).toHaveLength(2);
    for (const row of evidence) {
      expect(row.rawResponse).toBe(stubAnswer);
      expect(row.provider).toBe("deepseek");
      expect(row.sourceType).toBe("official_api");
      expect(row.retrievalMode).toBe("api_plain");
      expect(row.requestedModel).toBe(enginePresentation("deepseek", {}, providerEnv).model);
      expect(row.responseModel).toBe("deepseek-v4-flash");
      const meta = row.metadata as Record<string, any>;
      expect(meta.provenance).toBe("AUTHENTIC_RECORD");
      expect(meta.requestId).toMatch(/^stub-/);
      // The published asset URL must not be injected as a citation the provider never gave.
      expect(meta.structuredCitations).toEqual([]);
      expect(row.analyses[0]?.brandMentioned).toBe(false);
    }
  });

  it("records provider failures as failed items with no evidence", async () => {
    stubStatus = 500;
    const res = await createRetest({ provider: "deepseek", queryIds: [queryIds[0]] }).expect(201);
    expect(res.body.status).toBe("FAILED");
    expect(stubCalls).toHaveLength(1);
    const [item] = await prisma.retestItem.findMany({ where: { retestRunId: res.body.id } });
    expect(item.status).toBe("FAILED");
    expect(item.errorCode).toBe("PROVIDER_SERVER");
    expect(item.evidenceId).toBeNull();
    const run = await prisma.run.findUniqueOrThrow({ where: { id: item.runId! } });
    expect(run.status).toBe("FAILED");
    expect(await prisma.evidence.count({ where: { runId: run.id } })).toBe(0);
  });

  it("rejects providers that have no execution path, before creating anything", async () => {
    const before = await prisma.retestRun.count({ where: { publishedAssetId: assetId } });
    await createRetest({ provider: "openai", queryIds: [queryIds[0]] }).expect(400);
    expect(await prisma.retestRun.count({ where: { publishedAssetId: assetId } })).toBe(before);
  });

  it("rejects a retrieval mode or source type the provider cannot produce", async () => {
    await createRetest({ provider: "deepseek", queryIds: [queryIds[0]], retrievalMode: "official_web_ui" }).expect(400);
    await createRetest({ provider: "deepseek", queryIds: [queryIds[0]], sourceType: "browser" }).expect(400);
    expect(stubCalls).toHaveLength(0);
  });

  it("enforces the per-task real-provider run cap", async () => {
    await createRetest({ provider: "deepseek", queryIds }).expect(400);
    expect(stubCalls).toHaveLength(0);
  });

  it("defaults the requested model per provider instead of assuming deepseek-chat", async () => {
    const res = await createRetest({ provider: "qwen", queryIds: [queryIds[0]], autoExecute: false }).expect(201);
    const run = await prisma.retestRun.findUniqueOrThrow({ where: { id: res.body.id } });
    expect(run.requestedModel).toBe(enginePresentation("qwen", {}).model);
    expect(run.responseModel).toBeNull();
  });

  it("a persistence failure after the provider answered fails the item and leaves the run retryable, not stuck RUNNING", async () => {
    unstorableContent = "回答\u0000无法写入";
    const failed = await createRetest({ provider: "deepseek", queryIds: queryIds.slice(0, 1) }).expect(201);
    expect(failed.body.status).toBe("FAILED");
    expect(stubCalls).toHaveLength(1);
    const items = await prisma.retestItem.findMany({ where: { retestRunId: failed.body.id } });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ status: "FAILED", errorCode: "PERSISTENCE_FAILED", evidenceId: null });
    // Nothing from the failed write survives: no SUCCEEDED run without evidence, no orphan evidence.
    const orphanRuns = await prisma.run.findMany({ where: { queryId: queryIds[0], status: "SUCCEEDED", evidence: null } });
    expect(orphanRuns).toHaveLength(0);
    expect(await prisma.evidence.count({ where: { metadata: { path: ["retestItemId"], equals: items[0].id } } })).toBe(0);

    unstorableContent = null;
    const retried = await request(http).post(`/retests/${failed.body.id}/process`).set("Cookie", cookies).send({}).expect(200);
    expect(retried.body.status).toBe("COMPLETED");
    expect(stubCalls).toHaveLength(2);
    const retriedItem = await prisma.retestItem.findUniqueOrThrow({ where: { id: items[0].id } });
    expect(retriedItem.status).toBe("SUCCEEDED");
    expect(retriedItem.evidenceId).toBeTruthy();
  });

  describe("a retest left RUNNING by a crashed request", () => {
    const process = (id: string) => request(http).post(`/retests/${id}/process`).set("Cookie", cookies).send({});

    // A retest whose only item failed at the provider, then rewritten to look like a request that died mid-run.
    async function crashedRetest(heartbeat: "expired" | "fresh") {
      stubStatus = 500;
      const created = await createRetest({ provider: "deepseek", queryIds: queryIds.slice(0, 1) }).expect(201);
      stubStatus = 200;
      stubCalls.length = 0;
      const age = heartbeat === "expired" ? "10 minutes" : "0 seconds";
      await prisma.$executeRawUnsafe(
        `UPDATE "retest_runs" SET "status" = 'RUNNING', "completed_at" = NULL, "lease_token" = gen_random_uuid(),
           "heartbeat_at" = timezone('UTC', now()) - interval '${age}' WHERE "id" = $1::uuid`,
        created.body.id,
      );
      await prisma.retestItem.updateMany({ where: { retestRunId: created.body.id }, data: { status: "RUNNING", errorCode: null } });
      return created.body.id as string;
    }

    async function evidenceFor(retestRunId: string) {
      const items = await prisma.retestItem.findMany({ where: { retestRunId } });
      const evidence = await prisma.evidence.findMany({ where: { metadata: { path: ["retestRunId"], equals: retestRunId } } });
      return { items, evidence };
    }

    it("is taken over once its lease has expired, and completes", async () => {
      const id = await crashedRetest("expired");
      const res = await process(id).expect(200);
      expect(res.body.status).toBe("COMPLETED");
      expect(stubCalls).toHaveLength(1);
      const { items, evidence } = await evidenceFor(id);
      expect(items.map((item) => item.status)).toEqual(["SUCCEEDED"]);
      expect(evidence).toHaveLength(1);
      expect(items[0].evidenceId).toBe(evidence[0].id);
    });

    it("is left alone while its lease is fresh (the request may still be running)", async () => {
      const id = await crashedRetest("fresh");
      const res = await process(id).expect(200);
      expect(res.body.status).toBe("RUNNING");
      expect(stubCalls).toHaveLength(0);
    });

    it("lets only one of two concurrent process calls run it", async () => {
      const id = await crashedRetest("expired");
      let release!: () => void;
      firstCallGate = new Promise<void>((resolve) => { release = resolve; });
      const first = process(id).then((res) => res);
      await waitUntil(() => stubCalls.length === 1);
      const second = await process(id).expect(200);
      expect(second.body.status).toBe("RUNNING");
      release();
      expect((await first).body.status).toBe("COMPLETED");
      expect(stubCalls).toHaveLength(1);
      expect((await evidenceFor(id)).evidence).toHaveLength(1);
    });

    it("fences out a stale holder: after a takeover, the old request cannot write its answer", async () => {
      const id = await crashedRetest("expired");
      let release!: () => void;
      firstCallGate = new Promise<void>((resolve) => { release = resolve; });
      const stale = process(id).then((res) => res);
      await waitUntil(() => stubCalls.length === 1);
      // The first request stalls past its lease; a second request takes over and finishes.
      await prisma.$executeRawUnsafe(
        `UPDATE "retest_runs" SET "heartbeat_at" = timezone('UTC', now()) - interval '10 minutes' WHERE "id" = $1::uuid`,
        id,
      );
      const takeover = await process(id).expect(200);
      expect(takeover.body.status).toBe("COMPLETED");
      expect(stubCalls).toHaveLength(2);
      const afterTakeover = await evidenceFor(id);

      release();
      await stale;
      const final = await evidenceFor(id);
      expect(final.evidence).toHaveLength(1);
      expect(final.items[0].evidenceId).toBe(afterTakeover.items[0].evidenceId);
      expect((await prisma.retestRun.findUniqueOrThrow({ where: { id } })).status).toBe("COMPLETED");
    });
  });
});
