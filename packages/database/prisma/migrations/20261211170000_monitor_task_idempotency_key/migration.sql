-- AlterTable
ALTER TABLE "MonitorTask" ADD COLUMN "idempotencyKey" TEXT;

-- Backfill from metadata. If the old read-then-insert race already stored duplicates,
-- only the earliest task per (projectId, key) keeps the key so the unique index can be built.
UPDATE "MonitorTask" AS t
SET "idempotencyKey" = t."metadata"->>'idempotencyKey'
WHERE t."metadata"->>'idempotencyKey' IS NOT NULL
  AND t."id" = (
    SELECT m."id" FROM "MonitorTask" AS m
    WHERE m."projectId" = t."projectId"
      AND m."metadata"->>'idempotencyKey' = t."metadata"->>'idempotencyKey'
    ORDER BY m."createdAt" ASC, m."id" ASC
    LIMIT 1
  );

-- CreateIndex
CREATE UNIQUE INDEX "MonitorTask_projectId_idempotencyKey_key" ON "MonitorTask"("projectId", "idempotencyKey");
