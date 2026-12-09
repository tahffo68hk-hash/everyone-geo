import { createServer, type Server } from 'node:http';
import { performance } from 'node:perf_hooks';
import { BrandAgent } from './agent';
import { mean, percentile, round } from './eval/metrics';
import { KnowledgeIndex } from './index-store';

const QUESTION = 'What was Lumenote visibility in the May 2026 mock monitor?';

export type LoadSample = {
  requests: number;
  errors: number;
  durationMs: number;
  qps: number;
  latencyMs: { mean: number; p50: number; p95: number; max: number };
};

export type LoadReport = {
  question: string;
  concurrency: number;
  embedding: 'hash';
  stack: 'in-process-and-node-http';
  inProcess: LoadSample;
  http: LoadSample;
};

export async function runLoadTest(options: { durationMs?: number; concurrency?: number } = {}): Promise<LoadReport> {
  const durationMs = options.durationMs ?? 2000;
  const concurrency = options.concurrency ?? 8;
  const agent = BrandAgent.hash(KnowledgeIndex.hash());
  const inProcess = await measureInProcess(agent, durationMs);
  const http = await measureHttp(agent, durationMs, concurrency);
  return {
    question: QUESTION,
    concurrency,
    embedding: 'hash',
    stack: 'in-process-and-node-http',
    inProcess,
    http,
  };
}

async function measureInProcess(agent: BrandAgent, durationMs: number): Promise<LoadSample> {
  const samples: number[] = [];
  const started = performance.now();
  const deadline = started + durationMs;
  while (performance.now() < deadline) {
    const t0 = performance.now();
    const result = await agent.answer(QUESTION);
    if (result.behavior !== 'answer') throw new Error('LOAD_UNEXPECTED_ABSTAIN');
    samples.push(performance.now() - t0);
  }
  return summarize(samples, 0, performance.now() - started);
}

async function measureHttp(agent: BrandAgent, durationMs: number, concurrency: number): Promise<LoadSample> {
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const question = url.searchParams.get('q') || QUESTION;
    void agent.answer(question).then(result => {
      const body = JSON.stringify({ behavior: result.behavior, citations: result.citations });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(body);
    }).catch(() => {
      if (!res.headersSent) res.writeHead(500).end('error');
    });
  });
  const port = await listen(server);
  const samples: number[] = [];
  let errors = 0;
  let stop = false;
  const timer = setTimeout(() => { stop = true; }, durationMs);
  const started = performance.now();
  async function worker() {
    while (!stop) {
      const t0 = performance.now();
      try {
        const response = await fetch(`http://127.0.0.1:${port}/agent/answer?q=${encodeURIComponent(QUESTION)}`);
        if (!response.ok) errors += 1;
        await response.text();
      } catch {
        errors += 1;
      }
      samples.push(performance.now() - t0);
    }
  }
  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  clearTimeout(timer);
  const elapsed = performance.now() - started;
  await closeServer(server);
  return summarize(samples, errors, elapsed);
}

function summarize(samples: number[], errors: number, durationMs: number): LoadSample {
  return {
    requests: samples.length,
    errors,
    durationMs: round(durationMs, 1),
    qps: round(samples.length / (durationMs / 1000), 1),
    latencyMs: {
      mean: round(mean(samples), 3),
      p50: round(percentile(samples, 0.5), 3),
      p95: round(percentile(samples, 0.95), 3),
      max: round(samples.length ? Math.max(...samples) : 0, 3),
    },
  };
}

function listen(server: Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        reject(new Error('LOAD_NO_PORT'));
        return;
      }
      resolve(address.port);
    });
  });
}

function closeServer(server: Server): Promise<void> {
  return new Promise(resolve => server.close(() => resolve()));
}

export function formatLoadMarkdown(report: LoadReport): string {
  const row = (name: string, sample: LoadSample) =>
    `| ${name} | ${sample.qps} | ${sample.latencyMs.p50} | ${sample.latencyMs.p95} | ${sample.requests} | ${sample.errors} |`;
  return [
    '# Agent answer load',
    '',
    `Question: ${report.question}`,
    `HTTP concurrency: ${report.concurrency}`,
    '',
    '| Path | QPS | P50 ms | P95 ms | Requests | Errors |',
    '| --- | --- | --- | --- | --- | --- |',
    row('In-process `answer()`', report.inProcess),
    row('HTTP `GET /agent/answer`', report.http),
    '',
    'This harness is the hashing-trick agent inside one Node process. It is not the NestJS API and it does not touch Postgres. Nest + database numbers: `pnpm loadtest:api` and docs/reliability/LOAD_TEST.md.',
    '',
  ].join('\n');
}
