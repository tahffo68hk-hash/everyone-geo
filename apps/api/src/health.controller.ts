import { Controller, Get, OnModuleDestroy, ServiceUnavailableException } from "@nestjs/common";
import Redis from "ioredis";
import { PrismaService } from "./prisma.service";

@Controller()
export class HealthController implements OnModuleDestroy {
  private redis: Redis | null = null;

  constructor(private readonly prisma: PrismaService) {}

  onModuleDestroy(): void {
    this.redis?.disconnect();
    this.redis = null;
  }

  @Get("health")
  health() {
    return { status: "ok" };
  }

  /** M2 数据库连通性检查（只读 count，不承载业务逻辑） */
  @Get("health/db")
  async healthDb() {
    try {
      const organizationCount = await this.prisma.client.organization.count();
      return { status: "ok", database: "connected", organizationCount };
    } catch (e) {
      return { status: "error", database: "unreachable", message: (e as Error).message };
    }
  }

  /**
   * Readiness for the Nest process: one Prisma count plus one Redis PING on a shared client.
   * The load script times this route. A down dependency is HTTP 503.
   */
  @Get("health/stack")
  async healthStack() {
    let organizationCount = 0;
    try {
      organizationCount = await this.prisma.client.organization.count();
    } catch (e) {
      throw new ServiceUnavailableException({
        status: "error",
        database: "unreachable",
        redis: "unchecked",
      });
    }
    try {
      const pong = await this.redisClient().ping();
      if (pong !== "PONG") throw new Error(`REDIS_${pong}`);
      return { status: "ok", database: "connected", redis: "pong", organizationCount };
    } catch (e) {
      this.redis?.disconnect();
      this.redis = null;
      throw new ServiceUnavailableException({
        status: "error",
        database: "connected",
        redis: "unreachable",
        organizationCount,
      });
    }
  }

  private redisClient(): Redis {
    if (!this.redis) {
      this.redis = new Redis(process.env.REDIS_URL ?? "redis://127.0.0.1:6379", {
        maxRetriesPerRequest: 1,
        connectTimeout: 2000,
      });
      this.redis.on("error", () => {
        // ping() surfaces the failure; an unhandled ioredis error would crash the process.
      });
    }
    return this.redis;
  }
}
