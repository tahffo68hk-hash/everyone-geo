# Load tests

Two measurements. They are not interchangeable.

| Measurement | Process | Embeddings | Database |
| --- | --- | --- | --- |
| Agent microbenchmark | One Node process, in-process `answer()` and a tiny `GET /agent/answer` | Hashing-trick only | None |
| API stack | NestJS (`apps/api`) | None on this route | Postgres `organization.count()` and Redis `PING` |

## Agent microbenchmark

```bash
pnpm loadtest:agent
# pnpm --filter @geo/agent loadtest -- --duration 2000 --concurrency 8
```

The script prints markdown and JSON. CI does not gate on these numbers.

This path is `BrandAgent.hash()`. It does not load MiniLM, does not start Nest, and does not open Postgres.

### Recorded before `answer()` was async (2026-12-08, earlier commit)

| | |
| --- | --- |
| Host | Linux, 4 vCPU (Intel Xeon), 16 GB, Node v22.23.5 |
| Duration | 2000 ms, HTTP concurrency 8, 0 errors |
| Question | What was Lumenote visibility in the May 2026 mock monitor? |

| Path | QPS | P50 | P95 | Requests |
| --- | --- | --- | --- | --- |
| In-process `answer()` | 36558 | 0.025 ms | 0.034 ms | 73118 |
| HTTP `GET /agent/answer` | 5226 | 1.223 ms | 3.044 ms | 10460 |

That row is the synchronous hashing-trick loop from the previous landing. It is not the Nest figure.

### Re-measured on the current hashing-trick harness

Same host class (4 vCPU Intel Xeon, Node v22.23.5), 2000 ms, concurrency 8, 0 errors. `answer()` is async, so the in-process QPS is lower than the tight synchronous loop above.

| Path | QPS | P50 | P95 | Requests |
| --- | --- | --- | --- | --- |
| In-process `answer()` | 32566.8 | 0.028 ms | 0.043 ms | 65135 |
| HTTP `GET /agent/answer` | 4800.1 | 1.392 ms | 3.143 ms | 9604 |

The HTTP handler shares one event loop. Extra concurrency queues on that thread.

## NestJS + Postgres + Redis

```bash
docker compose up -d postgres redis
pnpm loadtest:api
# optional: pnpm loadtest:api -- --duration 5000 --concurrency 8
```

`pnpm loadtest:api` is `node scripts/loadtest-api.mjs`. It starts `postgres` and `redis` from [docker-compose.yml](../../docker-compose.yml) when Docker is available, runs `prisma migrate deploy`, builds the API if `apps/api/dist/main.js` is missing, and times `GET /health/stack`.

`LOADTEST_SKIP_COMPOSE=1` uses an existing `DATABASE_URL` and `REDIS_URL`. `LOADTEST_SKIP_BUILD=1` reuses a build that is already there.

The child process sets `RATE_LIMIT_MAX=100000` and `HTTP_ACCESS_LOG=0`. The default API guard is 300 requests per minute per IP and path prefix. Left on, this client would receive 429s and the number would be the limiter. Access logs are JSON on by default; they are off here so stdout is not the bottleneck. Both overrides die with the child. `ENABLE_REAL_PROVIDERS` is false.

`GET /health/stack` runs `organization.count()` on the shared Prisma client and `PING` on one ioredis connection. HTTP 503 counts as an error. `GET /health` does not touch the database. `GET /health/db` is Postgres only and stays a 200 with an error body when the database is down.

### Recorded run

| | |
| --- | --- |
| When | 2026-12-08 |
| Host | Linux, 4 vCPU (Intel Xeon), 15.6 GB, Node v22.23.5 |
| Stack | Docker Compose `postgres:17-alpine` and `redis:7.4-alpine`, published on 127.0.0.1 |
| Database | `geo_loadtest` after `prisma migrate deploy`, organization table empty |
| Route | `GET /health/stack` |
| Duration | 5000 ms, concurrency 8 |
| Rate limit during the run | 100000 per minute (not the default 300) |
| Access log | off |

| QPS | P50 | P95 | Requests | Errors | Error rate |
| --- | --- | --- | --- | --- | --- |
| 4384.4 | 1.469 ms | 3.623 ms | 21923 | 0 | 0 |

This is one co-located process and two local containers, a point read plus a ping, not a saturated multi-node deployment. Repeat the command on the machine you want to quote. Node on this host was 22; CI and `package.json` engines use Node 24.
