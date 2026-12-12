-- A RetestRun is processed synchronously inside an HTTP request. The lease lets a run left RUNNING by a crashed
-- or restarted request be taken over, and fences out the old request if it wakes up later.
ALTER TABLE "retest_runs" ADD COLUMN "heartbeat_at" TIMESTAMP(3);
ALTER TABLE "retest_runs" ADD COLUMN "lease_token" UUID;
