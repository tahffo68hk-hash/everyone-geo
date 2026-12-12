import test from 'node:test';
import assert from 'node:assert/strict';
import { BrandAgent, openSession } from '../src/agent';
import { cosine, embed } from '../src/text';
import { createEmbedder, resolveEmbeddingBackend } from '../src/embeddings';
import { KnowledgeIndex } from '../src/index-store';
import { FUSION_VARIANTS, runFusionAblation } from '../src/eval/ablate';
import { EVAL_CASES, HOLDOUT_CASES } from '../src/eval/dataset';
import { assertEvalFloors, runEval } from '../src/eval/run';
import { runLoadTest } from '../src/loadtest';
import { buildChatRequest, completeChat, resolveSynthesizerMode } from '../src/synthesizer';

test('hashing-trick embeddings are deterministic and are not the default backend', () => {
  const left = embed('Lumenote visibility was 62 percent');
  assert.deepEqual(left, embed('Lumenote visibility was 62 percent'));
  assert.ok(cosine(left, left) > 0.99);
  assert.notDeepEqual(left, embed('Harbor Tasks is an unrelated task manager'));
  assert.equal(resolveEmbeddingBackend({}), 'minilm');
  assert.equal(resolveEmbeddingBackend({ EMBEDDING_BACKEND: 'hash' }), 'hash');
  assert.equal(resolveEmbeddingBackend({ EMBEDDING_BACKEND: 'openai' }), 'openai');
});

test('dataset size stays in the interview range', () => {
  assert.ok(EVAL_CASES.length >= 30 && EVAL_CASES.length <= 50, `size ${EVAL_CASES.length}`);
  assert.equal(new Set(EVAL_CASES.map(row => row.id)).size, EVAL_CASES.length);
  const mainQuestions = new Set(EVAL_CASES.map(row => row.question));
  assert.ok(HOLDOUT_CASES.every(row => !mainQuestions.has(row.question)));
  assert.equal(new Set([...EVAL_CASES, ...HOLDOUT_CASES].map(row => row.id)).size, EVAL_CASES.length + HOLDOUT_CASES.length);
});

test('a brand name alone is not evidence for an answer', async () => {
  const agent = BrandAgent.hash();
  const founder = await agent.answer('Who founded Northstar Notes?');
  assert.equal(founder.behavior, 'abstain', founder.answer);
  assert.equal(founder.reader, 'abstain');
  const competitor = await agent.answer('Who is the tracked competitor of Lumenote?');
  assert.equal(competitor.behavior, 'answer');
  assert.match(competitor.answer, /Northstar Notes/);
});

test('search, memory, gap tool, and abstain on the hashing-trick index', async () => {
  const agent = BrandAgent.hash();
  const visibility = await agent.answer('What was Lumenote visibility in the May 2026 mock monitor?');
  assert.equal(visibility.behavior, 'answer');
  assert.match(visibility.answer, /62 percent/);
  assert.ok(visibility.toolCalls.some(call => call.name === 'search_knowledge'));
  assert.ok(visibility.citations.includes('lumenote-visibility'));

  const session = openSession(agent);
  await session.ask('What was Lumenote visibility in the May 2026 mock monitor?');
  const follow = await session.ask('What about its share of voice?');
  assert.match(follow.answer, /28 percent/);
  assert.equal(follow.memory.focusBrand, 'Lumenote');

  const gap = await agent.answer('How many percentage points is Northstar Notes visibility above Lumenote?');
  assert.equal(gap.answer, 'Northstar Notes is 9 percentage points above Lumenote on visibility.');
  assert.ok(gap.toolCalls.some(call => call.name === 'compute_percentage_gap'));

  const definition = await agent.answer('How is visibility defined?');
  assert.match(definition.answer, /share of answers that mention the brand/);
  assert.ok(definition.toolCalls.some(call => call.name === 'get_document'));

  const weather = await agent.answer('What is the weather in Paris tomorrow?');
  assert.equal(weather.behavior, 'abstain');
  assert.equal(weather.citations.length, 0);
});

test('hashing-trick eval keeps the lexical baseline, including hard misses', async () => {
  const report = await runEval({ embedding: 'hash', now: new Date('2026-12-08T00:00:00.000Z') });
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
  assert.equal(report.providerMode, 'extractive');
  assert.equal(report.synthesis, 'extractive');
  assert.equal(report.embedding.backend, 'hash');
  assert.equal(report.networkCalls, 0);
  assert.ok(report.failures.length >= 4);
  assert.ok(report.results.every(row => row.actual.reader !== 'semantic'));
  assert.equal(report.failureStages.retrieval + report.failureStages.reader, report.failures.length);
});

test('default eval uses local MiniLM and stays extractive', async () => {
  const report = await runEval({ now: new Date('2026-12-08T00:00:00.000Z') });
  const problems = assertEvalFloors(report);
  assert.deepEqual(problems, [], JSON.stringify({
    accuracy: report.accuracy,
    embedding: report.embedding,
    fact: report.byCategory.fact,
    recall: report.retrieval.meanRecall,
    failures: report.failures.map(row => row.id),
  }, null, 2));
  assert.equal(report.embedding.backend, 'minilm');
  assert.equal(report.embedding.model, 'Xenova/all-MiniLM-L6-v2');
  assert.ok(report.embedding.dims >= 32);
  assert.equal(report.synthesis, 'extractive');
  assert.equal(report.networkCalls, 0);
  assert.equal(report.byCategory.fact.accuracy, 1);
  const perception = report.results.find(row => row.id === 'hard-perception');
  assert.equal(perception?.ok, true);
  assert.equal(perception?.actual.reader, 'semantic');
  const stages = Object.fromEntries(report.failures.map(row => [row.id, row.missStage]));
  assert.equal(stages['hard-trailing'], 'retrieval');
  assert.equal(stages['hard-dominant'], 'retrieval');
  assert.equal(stages['hard-zh-paraphrase'], 'reader');
  assert.equal(stages['hard-mindshare'], 'reader');
  const index = await KnowledgeIndex.create({ backend: 'minilm' });
  const semantic = await index.search('这家笔记厂商口碑怎么样？', 1);
  assert.equal(semantic[0]?.doc.id, 'lumenote-visibility-zh');
  const lexical = await KnowledgeIndex.hash().search('这家笔记厂商口碑怎么样？', 1);
  assert.notEqual(lexical[0]?.doc.id, 'lumenote-visibility-zh');
});

test('MiniLM index vectors are identical across builds', async () => {
  const question = 'What stages does a GeoLens monitor move through?';
  const runs = [];
  for (let i = 0; i < 3; i++) {
    const index = await KnowledgeIndex.create({ backend: 'minilm' });
    runs.push((await index.search(question, 22)).map(hit => `${hit.doc.id}:${hit.score}`).join('|'));
  }
  assert.equal(new Set(runs).size, 1);
});

test('fusion option keeps the default linear score and bounds RRF to [0, 1]', async () => {
  const question = 'What was Lumenote share of voice?';
  const linear = await KnowledgeIndex.create({ backend: 'minilm' });
  const hits = await linear.search(question, 22);
  const maxBm25 = Math.max(...hits.map(hit => hit.bm25));
  for (const hit of hits) assert.ok(Math.abs(hit.score - (0.5 * hit.cosine + 0.5 * hit.bm25 / maxBm25)) < 1e-12);
  const rrf = await KnowledgeIndex.create({ backend: 'minilm', fusion: { kind: 'rrf', k: 60 } });
  const fused = await rrf.search(question, 22);
  assert.ok(fused.every(hit => hit.score > 0 && hit.score <= 1));
  assert.equal(fused[0].doc.id, 'lumenote-sov');
});

test('fusion ablation runs the full eval per variant and its default row matches the default eval', async () => {
  const now = new Date('2026-12-08T00:00:00.000Z');
  const rows = await runFusionAblation(now);
  assert.equal(rows.length, FUSION_VARIANTS.length * 2);
  const defaultMain = rows.find(row => row.variant.includes('(default)') && row.caseSet === 'main');
  const report = await runEval({ now });
  assert.equal(defaultMain?.passed, report.passed);
  assert.deepEqual(defaultMain?.failures, report.failures.map(row => row.id));
});

test('held-out set is report-only and keeps its misses visible', async () => {
  const report = await runEval({ caseSet: 'holdout', now: new Date('2026-12-08T00:00:00.000Z') });
  assert.equal(report.caseSet, 'holdout');
  assert.equal(report.cases, HOLDOUT_CASES.length);
  assert.equal(report.networkCalls, 0);
  assert.ok(report.failures.length > 0);
  assert.ok(report.failures.every(row => row.missStage === 'retrieval' || row.missStage === 'reader'));
});

test('openai embeddings stay off unless the real-provider flag is set', async () => {
  await assert.rejects(() => createEmbedder({ backend: 'openai', env: { ENABLE_REAL_PROVIDERS: 'false' } }), /REAL_PROVIDERS_DISABLED/);
  const fetchImpl = (async (_url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { input: string[] };
    return new Response(JSON.stringify({
      data: body.input.map((text, index) => ({ index, embedding: text.includes('visibility') ? [1, 0] : [0, 1] })),
    }), { status: 200 });
  }) as typeof fetch;
  const embedder = await createEmbedder({
    backend: 'openai',
    env: { ENABLE_REAL_PROVIDERS: 'true', EMBEDDING_API_KEY: 'test-key', EMBEDDING_BASE_URL: 'https://example.test/v1', EMBEDDING_MODEL: 'text-embedding-3-small' },
    fetchImpl,
  });
  const index = await KnowledgeIndex.create({ docs: (await import('../src/corpus')).CORPUS.slice(0, 2), embedder });
  assert.equal(index.embedding.backend, 'openai');
  assert.equal(index.embedding.model, 'text-embedding-3-small');
  const hits = await index.search('visibility', 1);
  assert.equal(hits.length, 1);
});

test('short hashing-trick load test returns finite QPS and P95', async () => {
  const report = await runLoadTest({ durationMs: 250, concurrency: 2 });
  assert.equal(report.embedding, 'hash');
  assert.equal(report.stack, 'in-process-and-node-http');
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
    return new Response(JSON.stringify({ choices: [{ message: { content: 'I do not know' } }] }), { status: 200 });
  }) as typeof fetch;
  const text = await completeChat({
    env, question: 'What was visibility?', passages: [{ id: 'lumenote-visibility', text: '62 percent' }],
    allowNetwork: true, fetchImpl,
  });
  assert.equal(text, 'I do not know');
  assert.equal(seenAuth, 'Bearer test-key');

  const report = await runEval({
    embedding: 'hash',
    synthesis: 'openai-compatible',
    allowNetwork: true,
    env,
    fetchImpl,
    now: new Date('2026-12-08T00:00:00.000Z'),
  });
  assert.equal(report.providerMode, 'openai-compatible');
  assert.equal(report.synthesis, 'openai-compatible');
  assert.equal(report.networkCalls, EVAL_CASES.length);
  assert.equal(report.embedding.backend, 'hash');
  assert.ok(report.results.every(row => row.actual.behavior === 'abstain'));
  assert.ok(report.byCategory.fact.accuracy < 1);
});
