import test from 'node:test';
import assert from 'node:assert/strict';
import { BrandAgent, openSession } from '../src/agent';
import { cosine, embed } from '../src/text';
import { EVAL_CASES } from '../src/eval/dataset';
import { assertEvalFloors, runEval } from '../src/eval/run';
import { runLoadTest } from '../src/loadtest';
import { buildChatRequest, completeChat, resolveSynthesizerMode } from '../src/synthesizer';

test('hashing-trick embeddings are deterministic', () => {
  const left = embed('Lumenote visibility was 62 percent');
  assert.deepEqual(left, embed('Lumenote visibility was 62 percent'));
  assert.ok(cosine(left, left) > 0.99);
  assert.notDeepEqual(left, embed('Harbor Tasks is an unrelated task manager'));
});

test('dataset size stays in the interview range', () => {
  assert.ok(EVAL_CASES.length >= 30 && EVAL_CASES.length <= 50, `size ${EVAL_CASES.length}`);
  assert.equal(new Set(EVAL_CASES.map(row => row.id)).size, EVAL_CASES.length);
});

test('search, memory, gap tool, and abstain', () => {
  const agent = new BrandAgent();
  const visibility = agent.answer('What was Lumenote visibility in the May 2026 mock monitor?');
  assert.equal(visibility.behavior, 'answer');
  assert.match(visibility.answer, /62 percent/);
  assert.ok(visibility.toolCalls.some(call => call.name === 'search_knowledge'));
  assert.ok(visibility.citations.includes('lumenote-visibility'));

  const session = openSession(agent);
  session.ask('What was Lumenote visibility in the May 2026 mock monitor?');
  const follow = session.ask('What about its share of voice?');
  assert.match(follow.answer, /28 percent/);
  assert.equal(follow.memory.focusBrand, 'Lumenote');

  const gap = agent.answer('How many percentage points is Northstar Notes visibility above Lumenote?');
  assert.equal(gap.answer, 'Northstar Notes is 9 percentage points above Lumenote on visibility.');
  assert.ok(gap.toolCalls.some(call => call.name === 'compute_percentage_gap'));

  const definition = agent.answer('How is visibility defined?');
  assert.match(definition.answer, /share of answers that mention the brand/);
  assert.ok(definition.toolCalls.some(call => call.name === 'get_document'));

  const weather = agent.answer('What is the weather in Paris tomorrow?');
  assert.equal(weather.behavior, 'abstain');
  assert.equal(weather.citations.length, 0);
});

test('eval report clears floors and keeps hard misses', () => {
  const report = runEval({ now: new Date('2026-12-08T00:00:00.000Z') });
  const problems = assertEvalFloors(report);
  assert.deepEqual(problems, [], JSON.stringify({
    accuracy: report.accuracy,
    fact: report.byCategory.fact,
    recall: report.retrieval.meanRecall,
    failures: report.failures.map(row => ({ id: row.id, reasons: row.reasons, answer: row.actual.answer, retrieved: row.actual.retrievedDocIds })),
  }, null, 2));
  for (const [category, score] of Object.entries(report.byCategory)) {
    assert.equal(score.accuracy, category === 'hard' ? 0 : 1, category);
  }
  assert.equal(report.providerMode, 'local-stub');
  assert.ok(report.failures.length >= 4);
});

test('short load test returns finite QPS and P95', async () => {
  const report = await runLoadTest({ durationMs: 250, concurrency: 2 });
  assert.ok(report.inProcess.qps > 0);
  assert.ok(report.http.qps > 0);
  assert.equal(report.inProcess.errors, 0);
  assert.equal(report.http.errors, 0);
  assert.ok(report.http.latencyMs.p95 >= report.http.latencyMs.p50);
});

test('real synthesizer stays off unless explicitly allowed', async () => {
  assert.equal(resolveSynthesizerMode({}), 'extractive');
  assert.equal(resolveSynthesizerMode({ ENABLE_REAL_PROVIDERS: 'true', AGENT_SYNTHESIZER: 'openai-compatible' }), 'openai-compatible');
  assert.throws(() => buildChatRequest({ question: 'q', passages: [], env: { ENABLE_REAL_PROVIDERS: 'false' } }), /REAL_PROVIDERS_DISABLED/);
  const env = {
    ENABLE_REAL_PROVIDERS: 'true',
    AGENT_SYNTHESIZER: 'openai-compatible',
    AGENT_API_KEY: 'test-key',
    AGENT_BASE_URL: 'https://example.test/v1',
    AGENT_MODEL: 'demo-model',
  };
  await assert.rejects(() => completeChat({
    env, question: 'q', passages: [{ id: 'd', text: 't' }], allowNetwork: false,
  }), /NETWORK_NOT_ALLOWED/);
  let seenAuth = '';
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    seenAuth = String((init?.headers as Record<string, string>).authorization);
    assert.equal(url, 'https://example.test/v1/chat/completions');
    const body = JSON.parse(String(init?.body));
    assert.equal(body.model, 'demo-model');
    assert.equal(body.temperature, 0);
    return new Response(JSON.stringify({ choices: [{ message: { content: 'from passages' } }] }), { status: 200 });
  }) as typeof fetch;
  const text = await completeChat({
    env, question: 'What was visibility?', passages: [{ id: 'lumenote-visibility', text: '62 percent' }],
    allowNetwork: true, fetchImpl,
  });
  assert.equal(text, 'from passages');
  assert.equal(seenAuth, 'Bearer test-key');
});
