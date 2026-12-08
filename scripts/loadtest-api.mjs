#!/usr/bin/env node
/**
 * Load-test the NestJS API against Postgres and Redis.
 *
 * Default path:
 *   docker compose up -d postgres redis
 *   prisma migrate deploy
 *   build @geolens/api if dist/main.js is missing
 *   GET /health/stack (Prisma organization.count + Redis PING)
 *
 *   pnpm loadtest:api
 *   pnpm loadtest:api -- --duration 5000 --concurrency 8
 *
 * LOADTEST_SKIP_COMPOSE=1 uses DATABASE_URL and REDIS_URL that are already up.
 * LOADTEST_SKIP_BUILD=1 skips pnpm build when apps/api/dist/main.js exists.
 *
 * The process is started with RATE_LIMIT_MAX=100000 and HTTP_ACCESS_LOG=0 so the
 * sample is Nest + Prisma + Redis, not the 300/minute guard or stdout logging.
 * Those overrides are local to this child process.
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { cpus, totalmem } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const args = process.argv.slice(2);
const durationMs = numberFlag('--duration', 5000);
const concurrency = numberFlag('--concurrency', 8);
const port = Number(process.env.LOADTEST_API_PORT || 3099);
const user = process.env.POSTGRES_USER || 'geolens';
const password = process.env.POSTGRES_PASSWORD || 'geo_loadtest_password';
const database = process.env.POSTGRES_DB || 'geo_loadtest';
const pgPort = process.env.POSTGRES_PORT || '5432';
const redisPort = process.env.REDIS_PORT || '6379';
const databaseUrl = process.env.DATABASE_URL
  || `postgresql://${encodeURIComponent(user)}:${encodeURIComponent(password)}@127.0.0.1:${pgPort}/${database}`;
const redisUrl = process.env.REDIS_URL || `redis://${process.env.REDIS_HOST || '127.0.0.1'}:${redisPort}`;
const rateLimitMax = 100000;

const childEnv = {
  ...process.env,
  POSTGRES_USER: user,
  POSTGRES_PASSWORD: password,
  POSTGRES_DB: database,
  POSTGRES_PORT: pgPort,
  REDIS_PORT: redisPort,
  DATABASE_URL: databaseUrl,
  REDIS_URL: redisUrl,
  JWT_SECRET: process.env.JWT_SECRET && process.env.JWT_SECRET.length >= 16
    ? process.env.JWT_SECRET
    : 'loadtest-local-jwt-secret',
  ENABLE_REAL_PROVIDERS: 'false',
  API_PORT: String(port),
  NODE_ENV: 'development',
  RATE_LIMIT_MAX: String(rateLimitMax),
  HTTP_ACCESS_LOG: '0',
  WEB_ORIGIN: `http://127.0.0.1:${port}`,
};

let apiProcess;

try {
  if (process.env.LOADTEST_SKIP_COMPOSE === '1') {
    process.stderr.write('LOADTEST_SKIP_COMPOSE=1, using the existing DATABASE_URL and REDIS_URL.\n');
  } else {
    await dockerComposeUp();
  }
  await run('pnpm', ['--filter', '@geo/database', 'exec', 'prisma', 'generate'], childEnv);
  await run('pnpm', ['--filter', '@geo/database', 'exec', 'prisma', 'migrate', 'deploy'], childEnv);
  const mainJs = join(root, 'apps/api/dist/main.js');
  if (process.env.LOADTEST_SKIP_BUILD === '1' && existsSync(mainJs)) {
    process.stderr.write('LOADTEST_SKIP_BUILD=1, using apps/api/dist/main.js.\n');
  } else {
    await run('pnpm', ['build:packages'], childEnv);
    await run('pnpm', ['--filter', '@geolens/api', 'build'], childEnv);
  }
  apiProcess = spawn(process.execPath, ['dist/main.js'], {
    cwd: join(root, 'apps/api'),
    env: childEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  apiProcess.stdout.on('data', chunk => process.stderr.write(chunk));
  apiProcess.stderr.on('data', chunk => process.stderr.write(chunk));
  const base = `http://127.0.0.1:${port}`;
  await waitFor(`${base}/health/stack`, 60);
  for (let i = 0; i < 20; i++) await fetch(`${base}/health/stack`);
  const report = await measure(`${base}/health/stack`, durationMs, concurrency);
  const cpu = cpus()[0]?.model ?? 'unknown';
  const body = {
    target: 'nestjs',
    route: 'GET /health/stack',
    touches: ['postgresql organization.count', 'redis PING'],
    rateLimitMax,
    accessLog: false,
    durationMs,
    concurrency,
    ...report,
    runtime: {
      node: process.version,
      platform: process.platform,
      cpu,
      cpuCount: cpus().length,
      memoryGb: Math.round((totalmem() / 1024 / 1024 / 1024) * 10) / 10,
    },
  };
  process.stdout.write(`${JSON.stringify(body, null, 2)}\n`);
  if (report.errors > 0) process.exitCode = 1;
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : 'LOADTEST_FAILED'}\n`);
  process.exitCode = 1;
} finally {
  if (apiProcess && apiProcess.exitCode === null) {
    apiProcess.kill('SIGTERM');
    await Promise.race([
      new Promise(resolve => apiProcess.on('exit', resolve)),
      delay(3000).then(() => apiProcess.kill('SIGKILL')),
    ]);
  }
}

async function dockerComposeUp() {
  const docker = await exitCode('docker', ['compose', 'version'], process.env);
  if (docker !== 0) {
    throw new Error('docker compose is required. Install Docker and retry, or set LOADTEST_SKIP_COMPOSE=1 when Postgres and Redis are already listening.');
  }
  await run('docker', ['compose', 'up', '-d', 'postgres', 'redis'], childEnv);
  for (let attempt = 1; attempt <= 60; attempt++) {
    const ready = await exitCode('docker', ['compose', 'exec', '-T', 'postgres', 'pg_isready', '-U', user, '-d', database], childEnv);
    const redis = await exitCode('docker', ['compose', 'exec', '-T', 'redis', 'redis-cli', 'ping'], childEnv);
    if (ready === 0 && redis === 0) return;
    await delay(1000);
  }
  throw new Error('Postgres or Redis did not become ready.');
}

async function measure(url, duration, workers) {
  const samples = [];
  let errors = 0;
  let stop = false;
  const timer = setTimeout(() => { stop = true; }, duration);
  const started = performance.now();
  async function worker() {
    while (!stop) {
      const t0 = performance.now();
      try {
        const response = await fetch(url);
        if (!response.ok) errors += 1;
        else {
          const payload = await response.json();
          if (payload.status !== 'ok' || payload.database !== 'connected' || payload.redis !== 'pong') errors += 1;
        }
      } catch {
        errors += 1;
      }
      samples.push(performance.now() - t0);
    }
  }
  await Promise.all(Array.from({ length: workers }, () => worker()));
  clearTimeout(timer);
  const elapsed = performance.now() - started;
  samples.sort((a, b) => a - b);
  const pick = (p) => samples.length ? samples[Math.min(samples.length, Math.max(1, Math.ceil(p * samples.length))) - 1] : 0;
  const mean = samples.reduce((sum, value) => sum + value, 0) / (samples.length || 1);
  const round = (value, digits) => {
    const factor = 10 ** digits;
    return Math.round(value * factor) / factor;
  };
  return {
    requests: samples.length,
    errors,
    errorRate: round(samples.length ? errors / samples.length : 1, 4),
    elapsedMs: round(elapsed, 1),
    qps: round(samples.length / (elapsed / 1000), 1),
    latencyMs: {
      mean: round(mean, 3),
      p50: round(pick(0.5), 3),
      p95: round(pick(0.95), 3),
      max: round(samples.length ? samples[samples.length - 1] : 0, 3),
    },
  };
}

function numberFlag(flag, fallback) {
  const index = args.indexOf(flag);
  if (index === -1 || !args[index + 1]) return fallback;
  const value = Number(args[index + 1]);
  if (!Number.isFinite(value) || value <= 0) throw new Error(`Invalid ${flag}`);
  return value;
}

function run(command, commandArgs, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, commandArgs, { cwd: root, env, stdio: 'inherit' });
    child.on('error', reject);
    child.on('exit', code => {
      if (code === 0) resolve();
      else reject(new Error(`${command} ${commandArgs.join(' ')} exited ${code}`));
    });
  });
}

function exitCode(command, commandArgs, env) {
  return new Promise(resolve => {
    const child = spawn(command, commandArgs, { cwd: root, env, stdio: 'ignore' });
    child.on('error', () => resolve(127));
    child.on('exit', code => resolve(code ?? 1));
  });
}

async function waitFor(url, attempts) {
  let last = 'not started';
  for (let attempt = 1; attempt <= attempts; attempt++) {
    if (apiProcess.exitCode !== null) throw new Error(`API exited ${apiProcess.exitCode} before ${url} was ready`);
    try {
      const response = await fetch(url);
      if (response.ok) return;
      last = `HTTP ${response.status} ${(await response.text()).slice(0, 300)}`;
    } catch (error) {
      last = error instanceof Error ? error.message : 'fetch failed';
    }
    await delay(500);
  }
  throw new Error(`API did not serve ${url} (${last})`);
}
