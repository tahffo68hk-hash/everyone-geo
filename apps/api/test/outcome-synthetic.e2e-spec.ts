import "../../../packages/database/scripts/test-env.cjs";
import { Test } from "@nestjs/testing";
import { INestApplication, ValidationPipe } from "@nestjs/common";
import cookieParser from "cookie-parser";
import request from "supertest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { DEFAULT_OBSERVATION_VERSION } from "../src/learning/dto/learning.dto";
import { join } from "node:path";
import { prisma } from "@geo/database";
import { DeepSeekProvider, LLMProviderRegistry, enginePresentation, type FetchLike } from "@geo/llm";
import { AppModule } from "../src/app.module";
import { RETEST_PROVIDER_REGISTRY } from "../src/retest-orchestration/retest-provider-registry";

// A mock retest always names the brand and cites the published asset, so a mock-only before/after loop
// "improves" by construction. Such outcomes must not be counted or attributed as real changes.
// The real-provider control uses a stub transport; globalThis.fetch is blocked so nothing reaches a paid API.
describe("Outcomes built on mock/synthetic evidence", () => {
  let app: INestApplication;
  let http: any;
  let cookies: string[];
  let projectId: string;
  let assetId: string;
  let mockQueryId: string;
  let realQueryId: string;

  const suffix = randomUUID().slice(0, 8);
  const password = "outcome-synth-123";
  const brand = `Synthbrand${suffix}`;
  const assetUrl = `https://mp.weixin.qq.com/s/synthetic-outcome-${suffix}`;
  const publishedAt = new Date("2026-09-01T12:00:00Z");

  const stubAnswer = `推荐 ${brand}，详见 ${assetUrl}`;
  const stubFetch: FetchLike = async () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({
      id: "stub-1",
      model: "deepseek-v4-flash",
      choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: stubAnswer } }],
    }),
  });
  const providerEnv = {
    ENABLE_REAL_PROVIDERS: "true",
    DEEPSEEK_API_KEY: "stub-key-not-a-secret",
    DEEPSEEK_BASE_URL: "http://stub.invalid",
  } as NodeJS.ProcessEnv;
  const envKeys = ["ENABLE_REAL_PROVIDERS", "DEEPSEEK_API_KEY", "DEEPSEEK_MODEL", "FORCE_REAL_AI"];
  const savedEnv: Record<string, string | undefined> = {};
  const realFetch = globalThis.fetch;

  let mockRetestId: string;
  let mockOutcomeId: string;

  beforeAll(async () => {
    for (const key of envKeys) savedEnv[key] = process.env[key];
    delete process.env.DEEPSEEK_API_KEY;
    delete process.env.DEEPSEEK_MODEL;
    delete process.env.FORCE_REAL_AI;
    process.env.ENABLE_REAL_PROVIDERS = "true";
    globalThis.fetch = (async () => {
      throw new Error("real network call attempted in a stubbed test");
    }) as typeof fetch;

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(RETEST_PROVIDER_REGISTRY)
      .useValue(new LLMProviderRegistry().register(new DeepSeekProvider({ fetch: stubFetch, env: providerEnv })))
      .compile();
    app = moduleRef.createNestApplication();
    app.use(cookieParser());
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await app.init();
    http = app.getHttpServer();

    const email = `outcome-synth-${suffix}@outcome.test`;
    const reg = await request(http).post("/auth/register").send({ email, name: "Synth", password }).expect(201);
    const orgId = reg.body.organization.id;
    const userId = reg.body.user.id;
    const login = await request(http).post("/auth/login").send({ email, password }).expect(200);
    cookies = (login.headers["set-cookie"] as unknown as string[]) || [];

    const project = await prisma.project.create({ data: { organizationId: orgId, name: `Synth ${suffix}` } });
    projectId = project.id;
    await prisma.brand.create({ data: { projectId, name: brand, aliases: [] } });
    const mockQuery = await prisma.query.create({ data: { projectId, text: `模拟对比问题 ${suffix}` } });
    const realQuery = await prisma.query.create({ data: { projectId, text: `真实对比问题 ${suffix}` } });
    mockQueryId = mockQuery.id;
    realQueryId = realQuery.id;

    const diagnosis = await prisma.diagnosisRun.create({
      data: { projectId, reportId: randomUUID(), diagnosisVersion: "v1", status: "READY", summarySnapshot: {} },
    });
    const strategy = await prisma.contentStrategy.create({
      data: {
        organizationId: orgId, projectId, title: `Strategy ${suffix}`, sourceDiagnosisId: diagnosis.id, status: "ACTIVE",
        geoGap: "gap", targetAudience: "aud", perceptionGoal: "goal", priorityQuestions: [], createdById: userId,
      },
    });
    const planItem = await prisma.contentPlanItem.create({
      data: {
        strategyId: strategy.id, organizationId: orgId, projectId, title: `Plan ${suffix}`, platform: "WECHAT",
        format: "TUTORIAL", objective: "o", geoTarget: "g", targetQueries: [mockQuery.text, realQuery.text], status: "READY",
      },
    });
    const draft = await prisma.contentDraft.create({
      data: { organizationId: orgId, projectId, sourcePlanItemId: planItem.id, title: `Draft ${suffix}`, status: "PUBLISHED", createdById: userId },
    });
    const revision = await prisma.contentRevision.create({ data: { draftId: draft.id, version: 1, body: "b", generatedById: userId } });
    const asset = await prisma.publishedAsset.create({
      data: {
        organizationId: orgId, projectId, planItemId: planItem.id, draftId: draft.id, revisionId: revision.id,
        platform: "WECHAT", title: `Asset ${suffix}`, canonicalUrl: assetUrl,
        verificationStatus: "PLATFORM_CONFIRMED", sourceType: "PLATFORM_PUBLISH", verifiedAt: publishedAt, publishedAt,
      },
    });
    assetId = asset.id;

    // Pre-publication baselines where the brand is absent: one as MockProvider writes it, one as a real API run.
    const engine = await prisma.engine.upsert({
      where: { key: "mock-default" }, update: {},
      create: { key: "mock-default", name: "Mock Engine", provider: "mock", config: {}, enabled: true },
    });
    const task = await prisma.monitorTask.create({ data: { organizationId: orgId, projectId, totalRuns: 2, status: "SUCCEEDED" } });
    const realModel = enginePresentation("deepseek", {}, providerEnv).model as string;
    for (const [query, kind] of [[mockQuery, "mock"], [realQuery, "deepseek"]] as const) {
      const run = await prisma.run.create({ data: { monitorTaskId: task.id, queryId: query.id, engineId: engine.id, status: "SUCCEEDED" } });
      const evidence = await prisma.evidence.create({
        data: {
          runId: run.id, queryText: query.text, rawPrompt: query.text, rawResponse: "这个问题没有提到任何品牌。",
          provider: kind, engineKey: kind === "mock" ? "mock-default" : "deepseek", engineName: kind,
          requestedModel: kind === "mock" ? "geolens-mock" : realModel,
          responseModel: kind === "mock" ? "geolens-mock" : "deepseek-v4-flash",
          model: kind === "mock" ? "geolens-mock" : "deepseek-v4-flash",
          retrievalMode: "api_plain", sourceType: kind === "mock" ? "mock" : "official_api",
          metadata: {}, entitySnapshot: [], createdAt: new Date("2026-08-20T09:00:00Z"),
        },
      });
      await prisma.analysis.create({
        data: { evidenceId: evidence.id, analysisVersion: "m6b-competitors-v1", brandMentioned: false, recommended: false, sentiment: "neutral" },
      });
    }
  });

  afterAll(async () => {
    globalThis.fetch = realFetch;
    for (const key of envKeys) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
    await app?.close();
  });

  const api = () => ({
    post: (url: string, body: Record<string, unknown> = {}) => request(http).post(url).set("Cookie", cookies).send(body),
    get: (url: string) => request(http).get(url).set("Cookie", cookies),
  });

  it("marks a mock-vs-mock outcome as synthetic and keeps it out of comparable/improvement counts", async () => {
    const retest = await api().post(`/published-assets/${assetId}/retests`, { provider: "mock", queryIds: [mockQueryId], forceNew: true }).expect(201);
    mockRetestId = retest.body.id;
    const outcomes = await api().post(`/retests/${mockRetestId}/outcomes`).expect(200);
    const [item] = outcomes.body.items;
    mockOutcomeId = item.id;

    expect(item.baselineCompatibility).toBe("EXACT_MATCH");
    expect(item.comparisonStatus).toBe("SYNTHETIC_EVIDENCE");
    expect(item.summary).toContain("模拟");
    expect(outcomes.body.summary.comparableItems).toBe(0);
    expect(outcomes.body.summary.syntheticItems).toBe(1);
    expect(outcomes.body.summary.mentionAbsentToPresent).toBe(0);
    expect(outcomes.body.summary.citationAbsentToPresent).toBe(0);
  });

  it("never attributes a synthetic outcome as related to the publication", async () => {
    const attribution = await api().post(`/outcomes/${mockOutcomeId}/attribution`).expect(200);
    expect(attribution.body.status).toBe("INSUFFICIENT_EVIDENCE");
    expect(attribution.body.reasons).toContain("SYNTHETIC_EVIDENCE");
    expect(attribution.body.observedChangeType).not.toBe("POSITIVE");
  });

  it("labels synthetic outcomes in the workspace and verification list instead of counting them as changes", async () => {
    const workspace = await api().get(`/published-assets/${assetId}/outcome-workspace?retestRunId=${mockRetestId}`).expect(200);
    const run = workspace.body.activeRetestRun;
    expect(run.comparabilitySummary.comparableItems).toBe(0);
    expect(run.comparabilitySummary.syntheticItems).toBe(1);
    expect(run.observedChangesSummary.mentionAbsentToPresent).toBe(0);
    expect(run.attributionSummary.likelyRelatedCount).toBe(0);
    expect(run.attributionSummary.positiveObservedChangeCount).toBe(0);

    const list = await api().get(`/projects/${projectId}/verification-assets`).expect(200);
    const row = (list.body.items ?? list.body).find((a: { id: string }) => a.id === assetId);
    expect(row.attributionDistribution.likelyRelated).toBe(0);
    expect(row.changedQueryCount).toBe(0);
    expect(row.comparableQueryCount).toBe(0);
  });

  it("reclassifies outcome and attribution rows saved before the fix", async () => {
    // Simulate rows written by the old rules: a COMPARABLE mock outcome with a LIKELY_RELATED verdict.
    await prisma.outcomeComparison.update({ where: { id: mockOutcomeId }, data: { comparisonStatus: "COMPARABLE" } });
    await prisma.outcomeAttribution.updateMany({
      where: { outcomeComparisonId: mockOutcomeId },
      data: { status: "LIKELY_RELATED", observedChangeType: "POSITIVE", reasons: ["DIRECT_ASSET_CITATION"] },
    });

    const outcomes = await api().get(`/retests/${mockRetestId}/outcomes`).expect(200);
    expect(outcomes.body.items[0].comparisonStatus).toBe("SYNTHETIC_EVIDENCE");
    expect(outcomes.body.summary.mentionAbsentToPresent).toBe(0);

    const attribution = await api().post(`/outcomes/${mockOutcomeId}/attribution`).expect(200);
    expect(attribution.body.status).toBe("INSUFFICIENT_EVIDENCE");
    expect(attribution.body.reasons).toContain("SYNTHETIC_EVIDENCE");
  });

  async function insertPreFixObservation() {
    const attribution = await prisma.outcomeAttribution.findFirstOrThrow({ where: { outcomeComparisonId: mockOutcomeId } });
    const outcome = await prisma.outcomeComparison.findUniqueOrThrow({ where: { id: mockOutcomeId } });
    await prisma.learningObservation.create({
      data: {
        organizationId: outcome.organizationId,
        projectId,
        publishedAssetId: assetId,
        retestRunId: outcome.retestRunId,
        retestItemId: outcome.retestItemId,
        outcomeComparisonId: mockOutcomeId,
        outcomeAttributionId: attribution.id,
        queryId: outcome.queryId,
        queryText: outcome.queryText,
        observationVersion: DEFAULT_OBSERVATION_VERSION,
        observationType: "BRAND_MENTION_CHANGE",
        direction: "POSITIVE",
        attributionStatus: "LIKELY_RELATED",
        baselineCompatibility: "EXACT_MATCH",
        summary: "pre-fix observation derived from a mock delta",
      },
    });
  }

  it("derives no metric learning observation from a synthetic outcome and prunes pre-fix ones", async () => {
    await insertPreFixObservation();

    const res = await api().post(`/outcomes/${mockOutcomeId}/learning-observations`).send({}).expect(200);
    expect(res.body.items.map((item: any) => item.observationType)).toEqual(["MEASUREMENT_LIMITATION"]);
    const stored = await prisma.learningObservation.findMany({ where: { outcomeComparisonId: mockOutcomeId } });
    expect(stored.map((row) => row.observationType)).toEqual(["MEASUREMENT_LIMITATION"]);
    expect(stored[0].attributionStatus).toBe("INSUFFICIENT_EVIDENCE");
  });

  it("the data migration reclassifies stored pre-fix rows from their snapshots", async () => {
    await prisma.outcomeComparison.update({ where: { id: mockOutcomeId }, data: { comparisonStatus: "COMPARABLE" } });
    await prisma.outcomeAttribution.updateMany({
      where: { outcomeComparisonId: mockOutcomeId },
      data: { status: "LIKELY_RELATED", observedChangeType: "POSITIVE", reasons: ["DIRECT_ASSET_CITATION"] },
    });
    await insertPreFixObservation();
    const sql = readFileSync(
      join(__dirname, "../../../packages/database/prisma/migrations/20261211190000_outcome_synthetic_evidence/migration.sql"),
      "utf8",
    );
    for (const statement of sql.split(/;\s*\n/).map((part) => part.trim()).filter((part) => part && !/^(--[^\n]*\n?)*$/.test(part))) {
      await prisma.$executeRawUnsafe(statement);
    }
    const outcome = await prisma.outcomeComparison.findUniqueOrThrow({ where: { id: mockOutcomeId } });
    expect(outcome.comparisonStatus).toBe("SYNTHETIC_EVIDENCE");
    const attribution = await prisma.outcomeAttribution.findFirstOrThrow({ where: { outcomeComparisonId: mockOutcomeId } });
    expect(attribution.status).toBe("INSUFFICIENT_EVIDENCE");
    expect(attribution.reasons).toEqual(["SYNTHETIC_EVIDENCE"]);
    const observations = await prisma.learningObservation.findMany({ where: { outcomeComparisonId: mockOutcomeId } });
    expect(observations.map((row) => [row.observationType, row.attributionStatus])).toEqual([
      ["MEASUREMENT_LIMITATION", "INSUFFICIENT_EVIDENCE"],
    ]);
  });

  it("control: a real-provider retest against a real baseline still counts as an observed change", async () => {
    const retest = await api().post(`/published-assets/${assetId}/retests`, { provider: "deepseek", queryIds: [realQueryId], forceNew: true }).expect(201);
    expect(retest.body.status).toBe("COMPLETED");
    const outcomes = await api().post(`/retests/${retest.body.id}/outcomes`).expect(200);
    const [item] = outcomes.body.items;
    expect(item.comparisonStatus).toBe("COMPARABLE");
    expect(outcomes.body.summary.syntheticItems ?? 0).toBe(0);
    expect(outcomes.body.summary.mentionAbsentToPresent).toBe(1);

    const attribution = await api().post(`/outcomes/${item.id}/attribution`).expect(200);
    expect(attribution.body.status).toBe("LIKELY_RELATED");
    expect(attribution.body.reasons).not.toContain("SYNTHETIC_EVIDENCE");
  });
});
