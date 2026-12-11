import { Module } from "@nestjs/common";
import { PrismaModule } from "../prisma.module";
import { TenantService } from "../common/tenant.service";
import { RetestOrchestrationController } from "./retest-orchestration.controller";
import { RetestOrchestrationService } from "./retest-orchestration.service";
import { RETEST_PROVIDER_REGISTRY, createRetestProviderRegistry } from "./retest-provider-registry";

@Module({
  imports: [PrismaModule],
  controllers: [RetestOrchestrationController],
  providers: [
    RetestOrchestrationService,
    TenantService,
    { provide: RETEST_PROVIDER_REGISTRY, useFactory: createRetestProviderRegistry },
  ],
  exports: [RetestOrchestrationService],
})
export class RetestOrchestrationModule {}
