/**
 * M3 Monitor Tasks API e2e（真实 PostgreSQL geo_test + 真实 Redis）。
 * 硬保护：jest-e2e.json setupFiles 已加载 packages/database/scripts/test-env.cjs，
 * 强制 DATABASE_URL 指向 geo_test，否则整套测试拒绝启动。
 *
 * 覆盖：
 *   - 认证（401：无 Cookie 访问 options / create / get）
 *   - GET /monitor-tasks/options（Project + Queries + Mock Engines）
 *   - POST /monitor-tasks：5 Query × 3 Engine = 15 Runs，202 立即返回
 *   - GET /monitor-tasks/:id：totalRuns / runs / progress / timestamps
 *   - 多租户权限隔离：跨组织 project → 404；跨组织 task → 404（不泄露存在性）
 *   - DTO 校验：空 queryIds → 400；engine 不存在 → 400
 */
import "../../../packages/database/scripts/test-env.cjs";
import { Test } from "@nestjs/testing";
import { INestApplication, ValidationPipe } from "@nestjs/common";
import cookieParser from "cookie-parser";
import request from "supertest";
import { randomUUID } from "node:crypto";
import { prisma } from "@geo/database";
import { AppModule } from "../src/app.module";

describe("MonitorTasks (M3 e2e)", () => {
  let app: INestApplication;
  let http: ReturnType<typeof app.getHttpServer>;

  const suffix = randomUUID().slice(0, 8);
  const emailA = `mt-a-${suffix}@m3e2e.test.com`;
  const emailB = `mt-b-${suffix}@m3e2e.test.com`;
  const password = "m3-e2e-pass-123";

  const ids = {
    orgA: "", orgB: "", projectA: "", projectB: "", suiteA: "",
    queries: [] as string[], engines: [] as string[], taskA: "",
    // R2 Red-Team #3 fixture（project 在 orgA 下，afterAll 随 org 级联清理）
    rtProject: "", rtEnabledQuery: "",
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    app.use(cookieParser());
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await app.init();
    http = app.getHttpServer();

    // fixture 数据直接落库（Engine/Project/Query 无 API 写入端点）
    const register = async (email: string) => {
      const res = await request(http).post("/auth/register").send({ email, name: "MT User", password });
      expect(res.status).toBe(201);
      return res.body as { user: { id: string }; organization: { id: string } };
    };
    const a = await register(emailA);
    const b = await register(emailB);
    ids.orgA = a.organization.id;
    ids.orgB = b.organization.id;

    const projectA = await prisma.project.create({ data: { organizationId: ids.orgA, name: `MT Project A ${suffix}` } });
    const projectB = await prisma.project.create({ data: { organizationId: ids.orgB, name: `MT Project B ${suffix}` } });
    ids.projectA = projectA.id;
    ids.projectB = projectB.id;
    // 监测可用 Query 必须挂接 enabled && !archived 的 BenchmarkQuery（真实产品路径：
    // 通过 query-workspace / benchmark 创建，镜像 Query 与 BenchmarkQuery 成对存在）。
    const suiteA = await prisma.benchmarkSuite.create({ data: { projectId: projectA.id, name: `MT Suite A ${suffix}`, version: "1" } });
    ids.suiteA = suiteA.id;
    for (let i = 0; i < 5; i++) {
      const q = await prisma.query.create({ data: { projectId: projectA.id, text: `MT query ${i} ${suffix}` } });
      ids.queries.push(q.id);
      await prisma.benchmarkQuery.create({
        data: { suiteId: suiteA.id, projectQueryId: q.id, queryText: q.text, category: "custom", intent: "自定义", enabled: true, sortOrder: i },
      });
    }
    for (let i = 0; i < 3; i++) {
      const e = await prisma.engine.create({ data: { key: `mock-e2e-${i}-${suffix}`, name: `Mock E2E ${i}`, provider: "mock", config: { delayMs: 20 } } });
      ids.engines.push(e.id);
    }

    // ============ R2 Red-Team #3 fixture：enabled / disabled / archived 三态对照 ============
    // 复现真实 bug：镜像 Query.status 恒为 PAUSED，但"可用监测问题"应以 BenchmarkQuery
    // enabled/archived 为准。enabled 镜像即使 PAUSED 也必须出现在 options。
    const rtProject = await prisma.project.create({ data: { organizationId: ids.orgA, name: `RT3 Project ${suffix}` } });
    ids.rtProject = rtProject.id;
    const rtSuite = await prisma.benchmarkSuite.create({ data: { projectId: rtProject.id, name: `RT3 Suite ${suffix}`, version: "1" } });
    const rtEnabled = await prisma.query.create({ data: { projectId: rtProject.id, text: `RT3 enabled ${suffix}`, source: "IMPORTED", status: "PAUSED" } });
    ids.rtEnabledQuery = rtEnabled.id;
    await prisma.benchmarkQuery.create({
      data: { suiteId: rtSuite.id, projectQueryId: rtEnabled.id, queryText: rtEnabled.text, category: "custom", intent: "自定义", enabled: true, sortOrder: 0 },
    });
    const rtDisabled = await prisma.query.create({ data: { projectId: rtProject.id, text: `RT3 disabled ${suffix}`, source: "IMPORTED", status: "PAUSED" } });
    await prisma.benchmarkQuery.create({
      data: { suiteId: rtSuite.id, projectQueryId: rtDisabled.id, queryText: rtDisabled.text, category: "custom", intent: "自定义", enabled: false, sortOrder: 1 },
    });
    const rtArchived = await prisma.query.create({ data: { projectId: rtProject.id, text: `RT3 archived ${suffix}`, source: "IMPORTED", status: "PAUSED" } });
    await prisma.benchmarkQuery.create({
      data: { suiteId: rtSuite.id, projectQueryId: rtArchived.id, queryText: rtArchived.text, category: "custom", intent: "自定义", enabled: true, archived: true, sortOrder: 2 },
    });
  });

  afterAll(async () => {
    if (!ids.orgA) return; // beforeAll 失败时无数据可清
    try {
      // 依赖逆序清理（Run 随 MonitorTask 级联删除，解除 Engine/Query 引用）
      await prisma.monitorTask.deleteMany({ where: { organizationId: { in: [ids.orgA, ids.orgB] } } });
      await prisma.engine.deleteMany({ where: { id: { in: ids.engines } } });
      await prisma.project.deleteMany({ where: { organizationId: { in: [ids.orgA, ids.orgB] } } });
      await prisma.organizationMember.deleteMany({ where: { organizationId: { in: [ids.orgA, ids.orgB] } } });
      await prisma.organization.deleteMany({ where: { id: { in: [ids.orgA, ids.orgB] } } });
      await prisma.user.deleteMany({ where: { email: { contains: "@m3e2e.test.com" } } });
    } finally {
      await app.close(); // 触发 MonitorTasksService.onModuleDestroy（Queue close）
      await prisma.$disconnect();
    }
  });

  it("未认证访问 options / create / get → 401", async () => {
    await request(http).get("/monitor-tasks/options").expect(401);
    await request(http).post("/monitor-tasks").send({ projectId: ids.projectA, queryIds: ids.queries, engineIds: ids.engines }).expect(401);
    await request(http).get(`/monitor-tasks/${randomUUID()}`).expect(401);
  });

  it("options：返回本项目 ACTIVE queries 与 enabled mock engines", async () => {
    const agent = request.agent(http);
    const login = await agent.post("/auth/login").send({ email: emailA, password });
    expect(login.status).toBe(200);

    const res = await agent.get("/monitor-tasks/options").expect(200);
    const project = (res.body.projects as Array<{ id: string; queries: unknown[] }>).find(p => p.id === ids.projectA);
    expect(project).toBeDefined();
    expect(project!.queries).toHaveLength(5);
    expect((res.body.engines as Array<{ id: string }>).map(e => e.id)).toEqual(expect.arrayContaining(ids.engines));
  });

  it("POST /monitor-tasks：5 Query × 3 Engine → 15 Runs，202 立即返回", async () => {
    const agent = request.agent(http);
    await agent.post("/auth/login").send({ email: emailA, password }).expect(200);

    const res = await agent.post("/monitor-tasks")
      .send({ projectId: ids.projectA, queryIds: ids.queries, engineIds: ids.engines })
      .expect(202);
    const body = res.body as {
      id: string; status: string; totalRuns: number; progress: number; createdAt: string;
      runs: Array<{ id: string; queryId: string; engineId: string; status: string }>;
    };
    ids.taskA = body.id;
    expect(body.totalRuns).toBe(15);
    expect(body.runs).toHaveLength(15);
    expect(body.status).toBe("PENDING");
    expect(body.createdAt).toBeTruthy();
    // 每对 (queryId, engineId) 恰好一个 Run
    const pairSet = new Set(body.runs.map(r => `${r.queryId}|${r.engineId}`));
    expect(pairSet.size).toBe(15);
  });

  it("GET /monitor-tasks/:id：返回任务与 Run 摘要，runs 已被异步入队（PENDING/QUEUED）", async () => {
    const agent = request.agent(http);
    await agent.post("/auth/login").send({ email: emailA, password }).expect(200);

    const res = await agent.get(`/monitor-tasks/${ids.taskA}`).expect(200);
    const body = res.body as {
      id: string; totalRuns: number; completedRuns: number; failedRuns: number;
      progress: number; createdAt: string;
      runs: Array<{ id: string; queryId: string; engineId: string; status: string; attempt: number; errorCode: string | null }>;
    };
    expect(body.id).toBe(ids.taskA);
    expect(body.totalRuns).toBe(15);
    expect(body.runs).toHaveLength(15);
    for (const run of body.runs) {
      expect(["PENDING", "QUEUED"]).toContain(run.status);
      expect(run.id).toBeTruthy();
      expect(run.attempt).toBeGreaterThanOrEqual(0);
    }
    // 无 worker 消费，progress 保持 0
    expect(body.progress).toBe(0);
    expect(body.createdAt).toBeTruthy();
  });

  it("权限隔离：跨组织 project 创建任务 → 404；跨组织访问 task → 404", async () => {
    const agentB = request.agent(http);
    await agentB.post("/auth/login").send({ email: emailB, password }).expect(200);

    // B 用 A 的 projectId 创建 → assertUserInProject 校验 membership 失败 → 404
    await agentB.post("/monitor-tasks")
      .send({ projectId: ids.projectA, queryIds: ids.queries, engineIds: ids.engines })
      .expect(404);
    // B 读取 A 的 task → 404（不泄露存在性）
    await agentB.get(`/monitor-tasks/${ids.taskA}`).expect(404);
  });

  it("DTO 校验：空 queryIds / 不存在的 engine → 400", async () => {
    const agent = request.agent(http);
    await agent.post("/auth/login").send({ email: emailA, password }).expect(200);

    await agent.post("/monitor-tasks")
      .send({ projectId: ids.projectA, queryIds: [], engineIds: ids.engines })
      .expect(400);
    await agent.post("/monitor-tasks")
      .send({ projectId: ids.projectA, queryIds: ids.queries, engineIds: [randomUUID()] })
      .expect(400);
  });

  it("R2 Red-Team #3：options 以 BenchmarkQuery 启用/归档为准（镜像 Query.status=PAUSED 不再阻断）", async () => {
    const agent = request.agent(http);
    await agent.post("/auth/login").send({ email: emailA, password }).expect(200);
    const res = await agent.get("/monitor-tasks/options").expect(200);
    const rt = (res.body.projects as Array<{ id: string; queries: Array<{ id: string; text: string }> }>)
      .find((p) => p.id === ids.rtProject);
    expect(rt).toBeDefined();
    const texts = rt!.queries.map((q) => q.text);
    // enabled 必须出现（即使其镜像 Query.status=PAUSED）
    expect(texts).toContain(`RT3 enabled ${suffix}`);
    // disabled / archived 必须不出现
    expect(texts).not.toContain(`RT3 disabled ${suffix}`);
    expect(texts).not.toContain(`RT3 archived ${suffix}`);
  });

  describe("Idempotency-Key", () => {
    const payloadA = () => ({ projectId: ids.projectA, queryIds: ids.queries.slice(0, 2), engineIds: ids.engines.slice(0, 1) });
    const payloadB = () => ({ projectId: ids.projectA, queryIds: ids.queries.slice(2, 4), engineIds: ids.engines.slice(0, 1) });
    const tasksWithKey = (key: string) => prisma.monitorTask.findMany({
      where: { projectId: ids.projectA, metadata: { path: ["idempotencyKey"], equals: key } },
      select: { id: true, _count: { select: { runs: true } } },
    });
    const login = async () => {
      const agent = request.agent(http);
      await agent.post("/auth/login").send({ email: emailA, password }).expect(200);
      return agent;
    };

    it("顺序重试：同 key 同 payload 回放原任务；同 key 不同 payload → 409；非法 key → 400", async () => {
      const agent = await login();
      const key = `seq-${suffix}-${randomUUID()}`;
      const first = await agent.post("/monitor-tasks").set("Idempotency-Key", key).send(payloadA()).expect(202);
      expect(first.body.idempotencyReplay).toBe(false);
      const reordered = { ...payloadA(), queryIds: [...payloadA().queryIds].reverse() };
      const again = await agent.post("/monitor-tasks").set("Idempotency-Key", key).send(reordered).expect(202);
      expect(again.body.id).toBe(first.body.id);
      expect(again.body.idempotencyReplay).toBe(true);
      await agent.post("/monitor-tasks").set("Idempotency-Key", key).send(payloadB()).expect(409);
      await agent.post("/monitor-tasks").set("Idempotency-Key", "bad key!").send(payloadA()).expect(400);
      expect(await tasksWithKey(key)).toHaveLength(1);
    });

    it("并发：同 key 同 payload 一次发 10 个，重复 5 轮 → 每轮只落 1 个任务，全部返回同一 id", async () => {
      const agent = await login();
      for (let round = 0; round < 5; round++) {
        const key = `burst-${suffix}-${round}-${randomUUID()}`;
        const responses = await Promise.all(Array.from({ length: 10 }, () =>
          agent.post("/monitor-tasks").set("Idempotency-Key", key).send(payloadA())));
        expect(responses.map(res => res.status)).toEqual(Array(10).fill(202));
        const taskIds = new Set(responses.map(res => res.body.id as string));
        expect(taskIds.size).toBe(1);
        expect(responses.filter(res => res.body.idempotencyReplay === false)).toHaveLength(1);
        const rows = await tasksWithKey(key);
        expect(rows).toHaveLength(1);
        expect(rows[0]._count.runs).toBe(2);
      }
    });

    it("并发：同 key 不同 payload 混发 → 只落 1 个任务，其余同 payload 回放、异 payload 409", async () => {
      const agent = await login();
      const key = `mixed-${suffix}-${randomUUID()}`;
      const bodies = Array.from({ length: 10 }, (_, i) => (i % 2 === 0 ? payloadA() : payloadB()));
      const responses = await Promise.all(bodies.map(body =>
        agent.post("/monitor-tasks").set("Idempotency-Key", key).send(body)));
      const rows = await tasksWithKey(key);
      expect(rows).toHaveLength(1);
      const winner = responses.find(res => res.status === 202 && res.body.idempotencyReplay === false);
      expect(winner).toBeDefined();
      const winnerIsA = winner!.body.runs.every((run: { queryId: string }) => payloadA().queryIds.includes(run.queryId));
      responses.forEach((res, i) => {
        const sameAsWinner = (i % 2 === 0) === winnerIsA;
        expect(res.status).toBe(sameAsWinner ? 202 : 409);
        if (sameAsWinner) expect(res.body.id).toBe(rows[0].id);
      });
    });
  });

  it("R2 Red-Team #3：create 仅接受 enabled && !archived 的 Query（disabled 被拒）", async () => {
    const agent = request.agent(http);
    await agent.post("/auth/login").send({ email: emailA, password }).expect(200);
    // 仅传 disabled 的 Query（无 enabled BenchmarkQuery）→ 校验失败 400
    const disabledQ = await prisma.query.findFirstOrThrow({
      where: { projectId: ids.rtProject, benchmarkQuery: { is: { enabled: false } } },
      select: { id: true },
    });
    await agent.post("/monitor-tasks")
      .send({ projectId: ids.rtProject, queryIds: [disabledQ.id], engineIds: ids.engines })
      .expect(400);
    // 传 enabled 的 Query → 202
    await agent.post("/monitor-tasks")
      .send({ projectId: ids.rtProject, queryIds: [ids.rtEnabledQuery], engineIds: ids.engines })
      .expect(202);
  });
});
