import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { PrismaService } from "../prisma.service";
import { TenantService } from "../common/tenant.service";
import { resolvePublicationAnchor } from "../common/published-asset-time";
import { CreateRetestRunDto, RetestQuerySnapshotItem } from "./dto/retest-orchestration.dto";
import { RetrievalMode, SourceType, Prisma } from "@geo/database";
import { analyzeResponse, ANALYSIS_VERSION, type Entity } from "@geo/core";
import {
  DEFAULT_REAL_PROVIDER_TIMEOUT_MS,
  LLMProviderError,
  LLMProviderRegistry,
  enginePresentation,
  readRealProviderEnv,
  type ProviderResponse,
} from "@geo/llm";
import { RETEST_PROVIDER_REGISTRY } from "./retest-provider-registry";

// A synchronous retest holds its run for one bounded provider call at a time; the lease is renewed per item.
const RETEST_LEASE_MS = DEFAULT_REAL_PROVIDER_TIMEOUT_MS + 5000;

type RetestLease = { id: string; token: string };

class RetestLeaseLostError extends Error {
  constructor() { super("RETEST_LEASE_LOST"); }
}

@Injectable()
export class RetestOrchestrationService {
  private readonly logger = new Logger(RetestOrchestrationService.name);

  constructor(
    private readonly db: PrismaService,
    private readonly tenant: TenantService,
    @Inject(RETEST_PROVIDER_REGISTRY) private readonly providers: LLMProviderRegistry,
  ) {}

  /**
   * 冻结实体快照（Brand + Aliases + Competitors）
   */
  private async snapshotEntities(projectId: string): Promise<Entity[]> {
    const [brands, competitors] = await Promise.all([
      this.db.client.brand.findMany({
        where: { projectId },
        include: { aliasesDetailed: { where: { enabled: true } } },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      }),
      this.db.client.competitor.findMany({
        where: { projectId },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      }),
    ]);

    return [
      ...brands.slice(0, 1).map((row) => ({
        id: row.id,
        canonicalName: row.name,
        aliases: [...new Set([...row.aliases, ...row.aliasesDetailed.map((a) => a.alias)])],
        entityType: "brand" as const,
      })),
      ...competitors.map((row) => ({
        id: row.id,
        canonicalName: row.name,
        aliases: row.aliases,
        entityType: "competitor" as const,
      })),
    ];
  }

  /**
   * 确定性推导 PublishedAsset 所属重测 Query 范围：
   * 1. 显式传参 queryIds：校验并使用
   * 2. PublishedAsset -> planItem -> targetQueries
   * 3. PublishedAsset -> campaign -> strategy -> priorityQuestions
   * 4. 严禁 LLM 随机、严禁全量项目盲测
   */
  private async deriveQueriesForAsset(asset: any, explicitQueryIds?: string[]) {
    if (explicitQueryIds && explicitQueryIds.length > 0) {
      const queries = await this.db.client.query.findMany({
        where: {
          id: { in: explicitQueryIds },
          projectId: asset.projectId,
        },
        include: { benchmarkQuery: true },
        orderBy: { createdAt: "asc" },
      });

      if (queries.length !== explicitQueryIds.length) {
        throw new BadRequestException("部分指定的 Query 不存在或不属于当前项目");
      }
      return queries;
    }

    // 尝试从 PlanItem.targetQueries 推导
    const planItem = asset.planItem;
    if (planItem && Array.isArray(planItem.targetQueries) && planItem.targetQueries.length > 0) {
      const targets = planItem.targetQueries as string[];
      const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      const uuidTargets = targets.filter((t) => typeof t === "string" && uuidPattern.test(t));
      if (uuidTargets.length > 0) {
        const byId = await this.db.client.query.findMany({
          where: { id: { in: uuidTargets }, projectId: asset.projectId },
          include: { benchmarkQuery: true },
          orderBy: { createdAt: "asc" },
        });
        if (byId.length > 0) return byId;
      }

      const textTargets = targets.filter((t) => typeof t === "string" && !uuidPattern.test(t));
      if (textTargets.length > 0) {
        const byText = await this.db.client.query.findMany({
          where: { text: { in: textTargets }, projectId: asset.projectId },
          include: { benchmarkQuery: true },
          orderBy: { createdAt: "asc" },
        });
        if (byText.length > 0) return byText;
      }
    }

    // 尝试从 Strategy.priorityQuestions 推导
    const strategy = asset.campaign?.strategy;
    if (strategy && Array.isArray(strategy.priorityQuestions) && strategy.priorityQuestions.length > 0) {
      const questions = strategy.priorityQuestions as string[];
      const byQuestions = await this.db.client.query.findMany({
        where: { text: { in: questions }, projectId: asset.projectId },
        include: { benchmarkQuery: true },
        orderBy: { createdAt: "asc" },
      });
      if (byQuestions.length > 0) return byQuestions;
    }

    // 尝试按 geoTarget 或 title 关键词匹配
    if (planItem?.geoTarget) {
      const byGeo = await this.db.client.query.findMany({
        where: {
          projectId: asset.projectId,
          text: { contains: planItem.geoTarget },
        },
        include: { benchmarkQuery: true },
        orderBy: { createdAt: "asc" },
      });
      if (byGeo.length > 0) return byGeo;
    }

    throw new BadRequestException("无法从发布资产血缘中推导 Retest 查询，请明确指定 queryIds");
  }

  /**
   * 基线选择与兼容性判断（Selection & Compatibility Engine）
   * 严格时间分界：timestamp < publishedAt
   * 严格模式隔离：避免 api_plain vs official_web_ui 产生假对称
   */
  private async selectBaselineForQuery(
    queryId: string,
    projectId: string,
    publishedAt: Date,
    target: {
      provider: string;
      retrievalMode: RetrievalMode;
      sourceType: SourceType;
      model: string;
      requestedModel?: string;
    },
  ): Promise<{
    baselineEvidenceId: string | null;
    baselineStatus: "EXACT_MATCH" | "COMPARABLE_WITH_WARNING" | "INCOMPATIBLE" | "MISSING_BASELINE";
    baselineWarning: string | null;
  }> {
    // 找出所有在发布时间点之前的该 Query 历史证据
    const candidates = await this.db.client.evidence.findMany({
      where: {
        run: { queryId, query: { projectId } },
        createdAt: { lt: publishedAt },
      },
      orderBy: { createdAt: "desc" },
      include: { run: true },
    });

    if (candidates.length === 0) {
      return {
        baselineEvidenceId: null,
        baselineStatus: "MISSING_BASELINE",
        baselineWarning: "发布时间前无任何测量证据",
      };
    }

    // 1. 优先找完全匹配 (Exact Match)
    const exact = candidates.find(
      (c) =>
        c.provider === target.provider &&
        c.retrievalMode === target.retrievalMode &&
        c.sourceType === target.sourceType &&
        ((target.requestedModel && c.requestedModel === target.requestedModel) ||
          c.model === target.model),
    );
    if (exact) {
      return {
        baselineEvidenceId: exact.id,
        baselineStatus: "EXACT_MATCH",
        baselineWarning: null,
      };
    }

    // 取最近的一条候选做差异判定
    const recent = candidates[0];

    // 2. 检索模式存在重大差异（如 api_plain vs official_web_ui / api_web_search） -> INCOMPATIBLE
    if (recent.retrievalMode !== target.retrievalMode) {
      const warning = `检索模式不匹配（基线为 ${recent.retrievalMode}，重测为 ${target.retrievalMode}，两者不可直接对比）`;
      return {
        baselineEvidenceId: recent.id,
        baselineStatus: "INCOMPATIBLE",
        baselineWarning: warning,
      };
    }

    // 3. Provider 不一致 -> INCOMPATIBLE
    if (recent.provider !== target.provider) {
      const warning = `评测 Provider 不匹配（基线为 ${recent.provider}，重测为 ${target.provider}）`;
      return {
        baselineEvidenceId: recent.id,
        baselineStatus: "INCOMPATIBLE",
        baselineWarning: warning,
      };
    }

    // 4. 同 Provider、同检索模式，但模型名称/版本存在微小差异 -> COMPARABLE_WITH_WARNING
    const warning = `模型配置存在差异（基线模型为 ${recent.requestedModel || recent.model}，重测模型为 ${target.requestedModel || target.model}）`;
    return {
      baselineEvidenceId: recent.id,
      baselineStatus: "COMPARABLE_WITH_WARNING",
      baselineWarning: warning,
    };
  }

  /**
   * 创建并调度 PublishedAsset 的 Retest Run
   */
  async createRetestRun(userId: string, publishedAssetId: string, dto: CreateRetestRunDto) {
    const asset = await this.db.client.publishedAsset.findUnique({
      where: { id: publishedAssetId },
      include: {
        project: true,
        planItem: true,
        campaign: { include: { strategy: true } },
      },
    });

    if (!asset) {
      throw new NotFoundException("已发布资产不存在");
    }

    // 严格租户与项目隔离校验
    await this.tenant.assertUserInProject(userId, asset.projectId);

    // 幂等防护：若已有进行中的 RetestRun 且未声明 forceNew，复用现有 Run
    if (!dto.forceNew) {
      const activeRun = await this.db.client.retestRun.findFirst({
        where: {
          publishedAssetId,
          status: { in: ["PENDING", "QUEUED", "RUNNING"] },
        },
        include: { items: true },
      });
      if (activeRun) {
        return activeRun;
      }
    }

    // 确定性推导重测问题列表
    const queries = await this.deriveQueriesForAsset(asset, dto.queryIds);
    if (queries.length === 0) {
      throw new BadRequestException("重测问题集合为空");
    }

    // 确定运行配置（默认安全 Mock）
    const provider = dto.provider || "mock";
    if (provider !== "mock" && process.env.ENABLE_REAL_PROVIDERS !== "true") {
      throw new BadRequestException("真实 Provider 未启用，当前仅允许 mock 评测");
    }

    // F1-009: mock Provider 携带 official_api 的身份漂白拦截
    if (provider === "mock" && dto.sourceType && dto.sourceType !== SourceType.mock) {
      throw new BadRequestException("Mock Provider 仅允许 mock 来源类型，禁止伪造真实平台或 API 来源（F1-009）");
    }
    if (provider !== "mock" && dto.sourceType === SourceType.mock) {
      throw new BadRequestException("真实 Provider 不能指定 mock 来源类型");
    }

    // F1-010: 普通模型 API 文本输出不能冒充消费者搜索或真实网页收录
    const effectiveRetrievalMode = dto.retrievalMode || RetrievalMode.api_plain;
    if (
      effectiveRetrievalMode === RetrievalMode.api_plain &&
      dto.sourceType === SourceType.browser
    ) {
      throw new BadRequestException("普通模型 API (api_plain) 文本输出不能冒充真实网页浏览器或消费者搜索端来源 (F1-010)");
    }

    // A real retest stores whatever the provider returns, so the run must be configured as something the
    // provider can actually produce, and stay within the same per-task cost cap as monitor tasks.
    const realProvider = provider === "mock" ? null : this.providers.resolve(provider);
    if (provider !== "mock") {
      if (!realProvider) {
        throw new BadRequestException(`Provider ${provider} 没有可执行的重测通道`);
      }
      if (dto.retrievalMode && dto.retrievalMode !== realProvider.retrievalMode) {
        throw new BadRequestException(`${provider} 只能产生 ${realProvider.retrievalMode} 检索模式的证据`);
      }
      if (dto.sourceType && dto.sourceType !== realProvider.sourceType) {
        throw new BadRequestException(`${provider} 只能产生 ${realProvider.sourceType} 来源类型的证据`);
      }
      const cap = readRealProviderEnv(process.env).realProviderMaxRunsPerTask;
      if (queries.length > cap) {
        throw new BadRequestException(
          `真实 Provider 单任务运行数上限为 ${cap} 次，本次重测将产生 ${queries.length} 次真实调用。请减少查询后重试。`,
        );
      }
    }

    const engineKey = dto.engineKey || (provider === "mock" ? "mock-default" : provider);
    const engineName = provider === "mock" ? "Mock Engine" : `${provider} Engine`;
    const retrievalMode = (realProvider?.retrievalMode as RetrievalMode | undefined) ?? dto.retrievalMode ?? RetrievalMode.api_plain;
    const sourceType = (realProvider?.sourceType as SourceType | undefined) ?? dto.sourceType ?? SourceType.mock;

    // 确保 Engine 存在
    const engine = await this.db.client.engine.upsert({
      where: { key: engineKey },
      update: {},
      create: {
        key: engineKey,
        name: engineName,
        provider,
        config: {},
        enabled: true,
      },
    });

    // Same model resolution as the worker (enginePresentation). Mock identity must match MockProvider so a
    // mock retest can EXACT_MATCH a mock baseline; real responseModel is only known once a response exists.
    const requestedModel = dto.requestedModel || (enginePresentation(provider, engine.config).model as string);
    const responseModel = provider === "mock" ? (enginePresentation("mock", {}).model as string) : null;
    const model = responseModel ?? requestedModel;

    // 冻结 Query 语义快照
    const querySnapshot: RetestQuerySnapshotItem[] = queries.map((q) => {
      const isSanity = Boolean(q.benchmarkQuery?.sanity);
      const qType = q.benchmarkQuery?.queryType || (isSanity ? "BRANDED_SANITY" : "DISCOVERY");
      return {
        id: q.id,
        text: q.text,
        category: q.benchmarkQuery?.category || "custom",
        intent: q.benchmarkQuery?.intent || "",
        queryType: qType,
        sanity: isSanity,
      };
    });

    // 计算 sequence 递增
    const prevCount = await this.db.client.retestRun.count({
      where: { publishedAssetId },
    });
    const sequence = prevCount + 1;

    // 发布时间锚点：严格以真实 actualPublishedAt（或 publishedAt）划定发布前基线；
    // 缺发布时间时明确缺基线，绝不用核验时间 (verifiedAt) 或创建时间替代（避免晚回填把发布后证据错算为基线）
    const publishedAnchor: Date | null = resolvePublicationAnchor(asset);

    // 确定每条 Query 的基线选择与匹配兼容性
    const targetConfig = { provider, retrievalMode, sourceType, model, requestedModel };
    const queryBaselines = await Promise.all(
      queries.map(async (q) => {
        if (!publishedAnchor) {
          return {
            query: q,
            baselineEvidenceId: null,
            baselineStatus: "MISSING_BASELINE" as const,
            baselineWarning: "资产缺少对外真实发布时间 (actualPublishedAt)，无法划分发布前基线",
          };
        }
        const baseline = await this.selectBaselineForQuery(q.id, asset.projectId, publishedAnchor, targetConfig);
        return { query: q, ...baseline };
      }),
    );

    // 冻结输入快照与基线元数据
    const inputSnapshot = {
      publishedAsset: {
        id: asset.id,
        platform: asset.platform,
        title: asset.title,
        canonicalUrl: asset.canonicalUrl,
        publishedAt: publishedAnchor ? publishedAnchor.toISOString() : null,
      },
      configuration: {
        provider,
        engineKey,
        retrievalMode,
        sourceType,
        model,
      },
      queryCount: queries.length,
    };

    const baselineMetadata = {
      baselinePolicy: dto.baselinePolicy || "MOST_RECENT_BEFORE_PUBLICATION",
      totalQueries: queries.length,
      exactMatchCount: queryBaselines.filter((b) => b.baselineStatus === "EXACT_MATCH").length,
      warningCount: queryBaselines.filter((b) => b.baselineStatus === "COMPARABLE_WITH_WARNING").length,
      incompatibleCount: queryBaselines.filter((b) => b.baselineStatus === "INCOMPATIBLE").length,
      missingCount: queryBaselines.filter((b) => b.baselineStatus === "MISSING_BASELINE").length,
    };

    // 创建 RetestRun 与 RetestItems
    const retestRun = await this.db.client.$transaction(async (tx) => {
      const run = await tx.retestRun.create({
        data: {
          organizationId: asset.organizationId,
          projectId: asset.projectId,
          publishedAssetId: asset.id,
          sequence,
          status: "PENDING",
          querySnapshot: querySnapshot as unknown as Prisma.InputJsonValue,
          provider,
          engineId: engine.id,
          engineKey,
          engineName,
          requestedModel,
          responseModel,
          model,
          retrievalMode,
          sourceType,
          baselinePolicy: dto.baselinePolicy || "MOST_RECENT_BEFORE_PUBLICATION",
          baselineMetadata: baselineMetadata as unknown as Prisma.InputJsonValue,
          inputSnapshot: inputSnapshot as unknown as Prisma.InputJsonValue,
          totalItems: queries.length,
          createdById: userId,
        },
      });

      await tx.retestItem.createMany({
        data: queryBaselines.map((qb) => {
          const isSanity = Boolean(qb.query.benchmarkQuery?.sanity);
          const qType = qb.query.benchmarkQuery?.queryType || (isSanity ? "BRANDED_SANITY" : "DISCOVERY");
          return {
            retestRunId: run.id,
            queryId: qb.query.id,
            queryText: qb.query.text,
            queryType: qType,
            sanity: isSanity,
            status: "PENDING",
            baselineEvidenceId: qb.baselineEvidenceId,
            baselineStatus: qb.baselineStatus,
            baselineWarning: qb.baselineWarning,
          };
        }),
      });

      return run;
    });

    // 若声明 autoExecute（默认 true），立即触发确定性执行
    if (dto.autoExecute !== false) {
      await this.executeRetestRunInternal(retestRun.id, dto.simulateFailureQueryId);
    }

    return this.getRetestRun(userId, retestRun.id);
  }

  /**
   * 面向用户触发的安全执行入口：在产生任何数据库副作用之前必须完成租户/项目鉴权
   */
  async executeRetestRunForUser(
    userId: string,
    retestRunId: string,
    simulateFailureQueryId?: string,
  ) {
    const run = await this.db.client.retestRun.findUnique({
      where: { id: retestRunId },
      select: { id: true, projectId: true },
    });

    if (!run) {
      throw new NotFoundException("重测任务不存在");
    }

    // 严防副作用前置：必须在任何 DB 修改前完成鉴权，未授权请求直接 404 且保证零副作用
    await this.tenant.assertUserInProject(userId, run.projectId);

    await this.executeRetestRunInternal(retestRunId, simulateFailureQueryId);
    return this.getRetestRun(userId, retestRunId);
  }

  /**
   * 兼容原有签名，供内部调度/系统任务调用
   */
  async executeRetestRun(retestRunId: string, simulateFailureQueryId?: string) {
    return this.executeRetestRunInternal(retestRunId, simulateFailureQueryId);
  }

  /**
   * 执行 Retest Run 内部核心逻辑，生成全新的 Evidence
   */
  async executeRetestRunInternal(retestRunId: string, simulateFailureQueryId?: string) {
    const load = () => this.db.client.retestRun.findUnique({
      where: { id: retestRunId },
      include: {
        items: true,
        project: true,
        publishedAsset: true,
      },
    });
    let retestRun = await load();

    if (!retestRun) throw new NotFoundException("重测任务不存在");

    // 1. 终态幂等防护：若已经是 COMPLETED 终态，零副作用直接返回
    if (retestRun.status === "COMPLETED") {
      return retestRun;
    }

    // 2-3. 原子租约：可执行态，或租约已过期的 RUNNING（处理它的请求已崩溃/重启）才能被本请求接管。
    // 时间全部取自数据库时钟；接管时换发新的 leaseToken，旧请求之后的任何写入都会被拒绝。
    const lease: RetestLease = { id: retestRunId, token: randomUUID() };
    const lockAcquired = await this.db.client.$executeRaw`
      UPDATE "retest_runs"
      SET "status" = 'RUNNING', "lease_token" = ${lease.token}::uuid,
          "heartbeat_at" = timezone('UTC', now()),
          "started_at" = COALESCE("started_at", timezone('UTC', now())),
          "updated_at" = timezone('UTC', now())
      WHERE "id" = ${retestRunId}::uuid
        AND ("status" IN ('PENDING', 'QUEUED', 'PARTIAL', 'FAILED')
          OR ("status" = 'RUNNING'
            AND ("heartbeat_at" IS NULL
              OR "heartbeat_at" < timezone('UTC', now()) - ${RETEST_LEASE_MS} * interval '1 millisecond')))`;

    if (lockAcquired === 0) {
      // 未获取到执行锁（可能已被并发请求抢占或已进入终态），直接返回当前最新状态
      return this.db.client.retestRun.findUnique({
        where: { id: retestRunId },
        include: { items: true, project: true, publishedAsset: true },
      });
    }
    retestRun = (await load())!;

    try {
      return await this.processLeasedRetestRun(retestRun, lease, simulateFailureQueryId);
    } catch (error) {
      // Another request took over after this one outlived its lease; that request owns the run now.
      if (!(error instanceof RetestLeaseLostError)) throw error;
      return load();
    }
  }

  private async processLeasedRetestRun(
    retestRun: Prisma.RetestRunGetPayload<{ include: { items: true; project: true; publishedAsset: true } }>,
    lease: RetestLease,
    simulateFailureQueryId?: string,
  ) {
    const retestRunId = retestRun.id;
    // 4. 成功 Evidence 历史保护与增量重试：筛选出未成功的 items
    const pendingItems = retestRun.items.filter((i) => i.status !== "SUCCEEDED" || !i.evidenceId);

    // 若全部 item 事实上均已完成，结算为 COMPLETED
    if (pendingItems.length === 0) {
      await this.fenced(lease, (tx) => tx.retestRun.update({
        where: { id: retestRunId },
        data: {
          status: "COMPLETED",
          completedItems: retestRun.items.length,
          failedItems: 0,
          completedAt: new Date(),
          leaseToken: null,
        },
      }));
      return this.db.client.retestRun.findUnique({
        where: { id: retestRunId },
        include: { items: true, project: true, publishedAsset: true },
      });
    }

    // 复用底层 MonitorTask 体系，仅为本次需要执行的 pendingItems 建立执行上下文
    const monitorTask = await this.db.client.monitorTask.create({
      data: {
        organizationId: retestRun.organizationId,
        projectId: retestRun.projectId,
        totalRuns: pendingItems.length,
        status: "RUNNING",
        startedAt: new Date(),
        metadata: { retestRunId, retryCount: pendingItems.length },
      },
    });

    // 冻结目标实体快照
    const entities = await this.snapshotEntities(retestRun.projectId);
    const engine = retestRun.provider !== "mock" && retestRun.engineId
      ? await this.db.client.engine.findUnique({ where: { id: retestRun.engineId } })
      : null;

    // 仅逐项执行未成功的 RetestItem；已成功的项严格保留原有 evidenceId 和 runId，绝不覆写
    for (const item of pendingItems) {
      const itemStart = new Date();
      // Renews the lease before each (bounded) provider call.
      await this.fenced(lease, (tx) => tx.retestItem.update({
        where: { id: item.id },
        data: { status: "RUNNING", startedAt: itemStart, attemptCount: { increment: 1 } },
      }));

      // 故障注入测试分支
      if (simulateFailureQueryId && item.queryId === simulateFailureQueryId) {
        await this.fenced(lease, async (tx) => {
          const run = await tx.run.create({
            data: {
              monitorTaskId: monitorTask.id,
              queryId: item.queryId,
              engineId: retestRun.engineId!,
              status: "FAILED",
              attempt: 1,
              errorCode: "MOCK_SIMULATED_FAILURE",
              errorMessage: "QA simulated single query failure",
              startedAt: itemStart,
              completedAt: new Date(),
            },
          });

          await tx.retestItem.update({
            where: { id: item.id },
            data: {
              runId: run.id,
              status: "FAILED",
              errorCode: "MOCK_SIMULATED_FAILURE",
              errorMessage: "QA simulated single query failure",
              completedAt: new Date(),
            },
          });
        });
        continue;
      }

      if (retestRun.provider !== "mock") {
        await this.executeRealItem(retestRun, engine?.config ?? {}, item, monitorTask.id, entities, itemStart, lease);
        continue;
      }

      // Mock 执行分支：确定性合成响应，始终标注 MOCK_SYNTHETIC
      await this.fenced(lease, async (tx) => {
        const run = await tx.run.create({
          data: {
            monitorTaskId: monitorTask.id,
            queryId: item.queryId,
            engineId: retestRun.engineId!,
            status: "SUCCEEDED",
            attempt: 1,
            startedAt: itemStart,
            completedAt: new Date(),
          },
        });

        // 构建确定性的全新 Mock AI 响应正文（包含实体提及与引用）
        const brandName = entities[0]?.canonicalName || "Brand";
        const rawPrompt = `Query: ${item.queryText}`;
        const rawResponse = `关于 ${item.queryText}，推荐了解 ${brandName}。该品牌在相关性能实测中表现优秀。参考来源: ${retestRun.publishedAsset.canonicalUrl || "https://example.com/asset"}`;

        // 创建全新的 Evidence（时间戳严格 >= publishedAt）
        const evidence = await tx.evidence.create({
          data: {
            runId: run.id,
            queryText: item.queryText,
            rawPrompt,
            rawResponse,
            provider: retestRun.provider,
            engineKey: retestRun.engineKey,
            engineName: retestRun.engineName || "Mock Engine",
            requestedModel: retestRun.requestedModel,
            responseModel: retestRun.responseModel,
            model: retestRun.model,
            modelVersion: retestRun.modelVersion,
            retrievalMode: retestRun.retrievalMode,
            sourceType: retestRun.sourceType,
            metadata: {
              durationMs: 120,
              structuredCitations: retestRun.publishedAsset.canonicalUrl
                ? [
                    {
                      url: retestRun.publishedAsset.canonicalUrl,
                      title: retestRun.publishedAsset.title,
                      isSynthetic: true,
                    },
                  ]
                : [],
              publishedAssetId: retestRun.publishedAssetId,
              retestRunId: retestRun.id,
              retestItemId: item.id,
              verifiedSource: retestRun.sourceType,
              retrievalProvenance: retestRun.retrievalMode,
              provenance: "MOCK_SYNTHETIC",
            },
            entitySnapshot: entities as unknown as Prisma.InputJsonValue,
            createdAt:
              new Date().getTime() >=
              (retestRun.publishedAsset.verifiedAt || retestRun.publishedAsset.publishedAt || retestRun.publishedAsset.createdAt).getTime()
                ? new Date()
                : new Date(
                    (retestRun.publishedAsset.verifiedAt || retestRun.publishedAsset.publishedAt || retestRun.publishedAsset.createdAt).getTime() + 1000,
                  ),
          },
        });

        // 运行 analyzer 产生 Analysis / Mention / Citation
        const analysisResult = analyzeResponse({
          rawResponse,
          entities,
          structuredCitations: retestRun.publishedAsset.canonicalUrl
            ? [{ url: retestRun.publishedAsset.canonicalUrl, title: retestRun.publishedAsset.title }]
            : [],
        });

        await tx.analysis.create({
          data: {
            evidenceId: evidence.id,
            analysisVersion: ANALYSIS_VERSION,
            brandMentioned: analysisResult.brandMentioned,
            mentionPosition: analysisResult.mentionPosition,
            recommended: analysisResult.recommended,
            sentiment: analysisResult.sentiment,
            mentions: { create: analysisResult.mentions },
            citations: { create: analysisResult.citations },
          },
        });

        await tx.retestItem.update({
          where: { id: item.id },
          data: {
            runId: run.id,
            evidenceId: evidence.id,
            status: "SUCCEEDED",
            completedAt: new Date(),
          },
        });
      });
    }

    // 汇总状态
    const finalItems = await this.db.client.retestItem.findMany({
      where: { retestRunId },
    });
    const completedItems = finalItems.filter((i) => i.status === "SUCCEEDED").length;
    const failedItems = finalItems.filter((i) => i.status === "FAILED").length;

    let finalStatus = "COMPLETED";
    if (failedItems > 0 && completedItems > 0) {
      finalStatus = "PARTIAL";
    } else if (failedItems > 0) {
      finalStatus = "FAILED";
    }

    await this.fenced(lease, (tx) => tx.retestRun.update({
      where: { id: retestRunId },
      data: {
        status: finalStatus,
        completedItems,
        failedItems,
        completedAt: new Date(),
        leaseToken: null,
      },
    }));

    await this.db.client.monitorTask.update({
      where: { id: monitorTask.id },
      data: {
        status: finalStatus === "COMPLETED" ? "SUCCEEDED" : finalStatus === "PARTIAL" ? "PARTIAL" : "FAILED",
        completedRuns: completedItems,
        failedRuns: failedItems,
        completedAt: new Date(),
      },
    });
  }

  /**
   * Real-provider item: store exactly what the provider returned through the same registry path the worker
   * uses. A provider failure is a failed item with no Evidence; nothing synthetic is ever written here.
   */
  private async executeRealItem(
    retestRun: {
      id: string;
      provider: string;
      engineId: string | null;
      engineKey: string;
      engineName: string | null;
      requestedModel: string | null;
      publishedAssetId: string;
    },
    engineConfig: unknown,
    item: { id: string; queryId: string; queryText: string; attemptCount: number },
    monitorTaskId: string,
    entities: Entity[],
    startedAt: Date,
    lease: RetestLease,
  ) {
    const provider = this.providers.resolve(retestRun.provider);
    let response: ProviderResponse | null = null;
    let errorCode = "UNSUPPORTED_PROVIDER";
    if (provider) {
      try {
        response = await provider.execute({
          queryText: item.queryText,
          engineKey: retestRun.engineKey,
          engineName: retestRun.engineName ?? retestRun.engineKey,
          engineConfig,
          requestedModel: retestRun.requestedModel ?? undefined,
          attempt: item.attemptCount + 1,
          timeoutMs: DEFAULT_REAL_PROVIDER_TIMEOUT_MS,
          entities: entities as never,
        });
      } catch (error) {
        errorCode = error instanceof LLMProviderError ? `PROVIDER_${error.kind.toUpperCase()}` : "PROVIDER_ERROR";
      }
    }

    if (!response) {
      await this.failRealItem(retestRun, item, monitorTaskId, startedAt, errorCode, "真实 Provider 调用失败，未写入任何证据", lease);
      return;
    }

    const structuredCitations = response.structuredCitations ?? [];
    const metadata: Record<string, unknown> = {
      durationMs: response.durationMs,
      structuredCitations,
      publishedAssetId: retestRun.publishedAssetId,
      retestRunId: retestRun.id,
      retestItemId: item.id,
      verifiedSource: response.sourceType,
      retrievalProvenance: response.retrievalMode,
      provenance: "AUTHENTIC_RECORD",
    };
    if (response.usage) metadata.usage = response.usage;
    if (response.requestId) metadata.requestId = response.requestId;
    if (response.finishReason) metadata.finishReason = response.finishReason;
    if (response.rawProviderPayload !== undefined) metadata.rawProviderPayload = response.rawProviderPayload;
    const answer = response;

    // Run, Evidence, Analysis and the item link are written together: a failed write must not leave a
    // SUCCEEDED run without evidence, or an item stuck RUNNING that blocks the whole retest.
    try {
      await this.fenced(lease, async (tx) => {
        const run = await tx.run.create({
          data: {
            monitorTaskId,
            queryId: item.queryId,
            engineId: retestRun.engineId!,
            status: "SUCCEEDED",
            attempt: 1,
            startedAt,
            completedAt: new Date(),
          },
        });
        const evidence = await tx.evidence.create({
          data: {
            runId: run.id,
            queryText: item.queryText,
            rawPrompt: answer.rawPrompt,
            rawResponse: answer.content,
            provider: answer.provider,
            engineKey: retestRun.engineKey,
            engineName: retestRun.engineName ?? retestRun.engineKey,
            requestedModel: answer.requestedModel,
            responseModel: answer.responseModel,
            model: answer.model,
            modelVersion: answer.modelVersion,
            retrievalMode: answer.retrievalMode,
            sourceType: answer.sourceType,
            metadata: JSON.parse(JSON.stringify(metadata)) as Prisma.InputJsonValue,
            entitySnapshot: entities as unknown as Prisma.InputJsonValue,
          },
        });

        const analysisResult = analyzeResponse({ rawResponse: answer.content, entities, structuredCitations });
        await tx.analysis.create({
          data: {
            evidenceId: evidence.id,
            analysisVersion: ANALYSIS_VERSION,
            brandMentioned: analysisResult.brandMentioned,
            mentionPosition: analysisResult.mentionPosition,
            recommended: analysisResult.recommended,
            sentiment: analysisResult.sentiment,
            mentions: { create: analysisResult.mentions },
            citations: { create: analysisResult.citations },
          },
        });

        await tx.retestItem.update({
          where: { id: item.id },
          data: { runId: run.id, evidenceId: evidence.id, status: "SUCCEEDED", completedAt: new Date() },
        });
      });
    } catch (error) {
      if (error instanceof RetestLeaseLostError) throw error;
      await this.failRealItem(retestRun, item, monitorTaskId, startedAt, "PERSISTENCE_FAILED", "Provider 已返回，但证据写入失败，未保存任何证据；可重新执行该重测", lease);
    }
  }

  private async failRealItem(
    retestRun: { engineId: string | null },
    item: { id: string; queryId: string },
    monitorTaskId: string,
    startedAt: Date,
    errorCode: string,
    errorMessage: string,
    lease: RetestLease,
  ) {
    await this.fenced(lease, async (tx) => {
      const run = await tx.run.create({
        data: {
          monitorTaskId,
          queryId: item.queryId,
          engineId: retestRun.engineId!,
          status: "FAILED",
          attempt: 1,
          errorCode,
          errorMessage,
          startedAt,
          completedAt: new Date(),
        },
      });
      await tx.retestItem.update({
        where: { id: item.id },
        data: { runId: run.id, status: "FAILED", errorCode, errorMessage, completedAt: new Date() },
      });
    });
  }

  /** Runs `write` only while this request still holds the run's lease, and renews it (database clock). */
  private fenced<T>(lease: RetestLease, write: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    return this.db.client.$transaction(async (tx) => {
      const renewed = await tx.$executeRaw`
        UPDATE "retest_runs" SET "heartbeat_at" = timezone('UTC', now())
        WHERE "id" = ${lease.id}::uuid AND "lease_token" = ${lease.token}::uuid AND "status" = 'RUNNING'`;
      if (renewed !== 1) throw new RetestLeaseLostError();
      return write(tx);
    });
  }

  /**
   * 读取 RetestRun 详情
   */
  async getRetestRun(userId: string, id: string) {
    const run = await this.db.client.retestRun.findUnique({
      where: { id },
      include: {
        publishedAsset: true,
        items: {
          orderBy: { createdAt: "asc" },
        },
      },
    });

    if (!run) throw new NotFoundException("重测任务不存在");
    await this.tenant.assertUserInProject(userId, run.projectId);
    return run;
  }

  /**
   * 读取 RetestRun 下的所有 Items 与关联 Evidence
   */
  async getRetestItems(userId: string, retestRunId: string) {
    const run = await this.db.client.retestRun.findUnique({
      where: { id: retestRunId },
      select: { projectId: true },
    });
    if (!run) throw new NotFoundException("重测任务不存在");
    await this.tenant.assertUserInProject(userId, run.projectId);

    const items = await this.db.client.retestItem.findMany({
      where: { retestRunId },
      orderBy: { createdAt: "asc" },
    });

    // 丰富 evidence 信息
    const evidenceIds = items.map((i) => i.evidenceId).filter(Boolean) as string[];
    const baselineIds = items.map((i) => i.baselineEvidenceId).filter(Boolean) as string[];

    const allEvidences = await this.db.client.evidence.findMany({
      where: { id: { in: [...new Set([...evidenceIds, ...baselineIds])] } },
      include: {
        analyses: {
          include: { mentions: true, citations: true },
        },
      },
    });
    const evMap = new Map(allEvidences.map((e) => [e.id, e]));

    return items.map((item) => ({
      ...item,
      evidence: item.evidenceId ? evMap.get(item.evidenceId) || null : null,
      baselineEvidence: item.baselineEvidenceId ? evMap.get(item.baselineEvidenceId) || null : null,
    }));
  }

  /**
   * 查询 PublishedAsset 下的所有 Retest 历史
   */
  async listAssetRetests(userId: string, publishedAssetId: string) {
    const asset = await this.db.client.publishedAsset.findUnique({
      where: { id: publishedAssetId },
      select: { projectId: true },
    });
    if (!asset) throw new NotFoundException("已发布资产不存在");
    await this.tenant.assertUserInProject(userId, asset.projectId);

    return this.db.client.retestRun.findMany({
      where: { publishedAssetId },
      include: { items: true },
      orderBy: { sequence: "desc" },
    });
  }
}
