import { performance } from 'node:perf_hooks';
import { BrandAgent, openSession, type AgentResult } from '../agent';
import { type EmbeddingBackendName, type EmbeddingInfo, resolveEmbeddingBackend } from '../embeddings';
import { KnowledgeIndex } from '../index-store';
import { completeChat } from '../synthesizer';
import { EVAL_CASES, HOLDOUT_CASES, type EvalCase, type EvalCategory } from './dataset';
import { mean, percentile, round } from './metrics';

export const EVAL_FLOORS = {
  accuracy: 0.75,
  factAccuracy: 1,
  meanRecall: 0.7,
  minFailures: 1,
} as const;

export type CaseSet = 'main' | 'holdout';

/**
 * Where a failed case was lost. `retrieval`: a gold document was not among the kept documents.
 * `reader`: every gold document was kept (or none was expected) and the answer step still missed.
 */
export type MissStage = 'retrieval' | 'reader';

export type CaseResult = {
  id: string;
  category: EvalCategory;
  question: string;
  ok: boolean;
  reasons: string[];
  analysis: string;
  missStage: MissStage | null;
  recall: number | null;
  precision: number | null;
  latencyMs: number;
  expected: EvalCase['expect'];
  actual: {
    behavior: AgentResult['behavior'];
    reader: AgentResult['reader'];
    answer: string;
    citations: string[];
    retrievedDocIds: string[];
    tools: string[];
  };
};

export type CategoryScore = { cases: number; passed: number; accuracy: number };

export type SynthesisMode = 'extractive' | 'openai-compatible';

export type EvalReport = {
  generatedAt: string;
  caseSet: CaseSet;
  /** `extractive` did not call a chat model. `openai-compatible` graded the model text. */
  providerMode: SynthesisMode;
  synthesis: SynthesisMode;
  embedding: EmbeddingInfo;
  /** Chat-completion HTTP calls made while grading. Zero on the offline path. */
  networkCalls: number;
  indexInitMs: number;
  corpusDocs: number;
  cases: number;
  passed: number;
  accuracy: number;
  retrieval: {
    judgedCases: number;
    meanRecall: number;
    meanPrecision: number;
  };
  toolCallRate: number;
  latencyMs: { mean: number; p50: number; p95: number; max: number };
  byCategory: Record<EvalCategory, CategoryScore>;
  failureStages: Record<MissStage, number>;
  failures: CaseResult[];
  results: CaseResult[];
};

export function explainFailure(reasons: string[], behavior: AgentResult['behavior']): string {
  if (reasons.some(reason => reason.startsWith('behavior')) && behavior === 'abstain') {
    return 'Retrieval ran, then no sentence cleared the overlap threshold. Extractive synthesis does not paraphrase, so unseen wording abstains.';
  }
  if (reasons.some(reason => reason.startsWith('missing'))) {
    return 'A retrieved sentence was returned, but it does not contain the gold span.';
  }
  if (reasons.some(reason => reason.startsWith('forbidden'))) {
    return 'The answer included a span this case forbids.';
  }
  if (reasons.some(reason => reason.startsWith('behavior'))) {
    return 'The agent answered where the gold label says to abstain, or the reverse.';
  }
  return 'The answer did not match the gold behavior.';
}

export function missStage(evalCase: EvalCase, retrievedDocIds: string[]): MissStage {
  const kept = new Set(retrievedDocIds);
  return evalCase.expect.relevantDocIds.every(id => kept.has(id)) ? 'reader' : 'retrieval';
}

export function gradeCase(evalCase: EvalCase, actual: AgentResult): { ok: boolean; reasons: string[]; recall: number | null; precision: number | null } {
  const reasons: string[] = [];
  if (actual.behavior !== evalCase.expect.behavior) {
    reasons.push(`behavior: expected ${evalCase.expect.behavior}, got ${actual.behavior}`);
  }
  const answer = actual.answer.toLowerCase();
  for (const span of evalCase.expect.mustInclude ?? []) {
    if (!answer.includes(span.toLowerCase())) reasons.push(`missing: ${span}`);
  }
  for (const span of evalCase.expect.mustNotInclude ?? []) {
    if (answer.includes(span.toLowerCase())) reasons.push(`forbidden: ${span}`);
  }
  const gold = evalCase.expect.relevantDocIds;
  if (!gold.length) return { ok: reasons.length === 0, reasons, recall: null, precision: null };
  const retrieved = new Set(actual.retrievedDocIds);
  const hit = gold.filter(id => retrieved.has(id)).length;
  const recall = hit / gold.length;
  const precision = actual.retrievedDocIds.length ? hit / actual.retrievedDocIds.length : 0;
  return { ok: reasons.length === 0, reasons, recall, precision };
}

export async function runEval(options: {
  now?: Date;
  agent?: BrandAgent;
  embedding?: EmbeddingBackendName;
  synthesis?: SynthesisMode;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  allowNetwork?: boolean;
  caseSet?: CaseSet;
} = {}): Promise<EvalReport> {
  const caseSet = options.caseSet ?? 'main';
  const cases = caseSet === 'holdout' ? HOLDOUT_CASES : EVAL_CASES;
  const env = options.env ?? process.env;
  const synthesis = options.synthesis ?? 'extractive';
  const initStarted = performance.now();
  const agent = options.agent ?? await BrandAgent.create({
    backend: options.embedding ?? resolveEmbeddingBackend(env),
    env,
    fetchImpl: options.fetchImpl,
  });
  const indexInitMs = performance.now() - initStarted;
  let networkCalls = 0;
  const results: CaseResult[] = [];
  for (const evalCase of cases) {
    const started = performance.now();
    const session = openSession(agent);
    for (const turn of evalCase.setup ?? []) await session.ask(turn);
    let actual = await session.ask(evalCase.question);
    if (synthesis === 'openai-compatible') {
      networkCalls += 1;
      const text = await completeChat({
        env,
        question: evalCase.question,
        passages: passagesFor(agent, actual),
        allowNetwork: options.allowNetwork === true,
        fetchImpl: options.fetchImpl,
      });
      actual = {
        ...actual,
        behavior: looksLikeAbstain(text) ? 'abstain' : 'answer',
        answer: text,
      };
    }
    const latencyMs = performance.now() - started;
    const graded = gradeCase(evalCase, actual);
    results.push({
      id: evalCase.id,
      category: evalCase.category,
      question: evalCase.question,
      ok: graded.ok,
      reasons: graded.reasons,
      analysis: graded.ok ? '' : explainFailure(graded.reasons, actual.behavior),
      missStage: graded.ok ? null : missStage(evalCase, actual.retrievedDocIds),
      recall: graded.recall,
      precision: graded.precision,
      latencyMs: round(latencyMs, 3),
      expected: evalCase.expect,
      actual: {
        behavior: actual.behavior,
        reader: actual.reader,
        answer: actual.answer,
        citations: actual.citations,
        retrievedDocIds: actual.retrievedDocIds,
        tools: actual.toolCalls.map(call => call.name),
      },
    });
  }
  return buildReport(results, agent, options.now ?? new Date(), { caseSet, synthesis, networkCalls, indexInitMs });
}

function passagesFor(agent: BrandAgent, actual: AgentResult): { id: string; text: string }[] {
  const docs = actual.retrievedDocIds.flatMap(id => {
    const doc = agent.knowledge.getById(id);
    return doc ? [{ id: doc.id, text: doc.text }] : [];
  });
  const tools = actual.toolCalls
    .filter(call => call.name !== 'search_knowledge')
    .map(call => `${call.name}: ${call.observation}`)
    .join('\n');
  if (!tools) return docs;
  return [...docs, { id: 'tool-observations', text: tools }];
}

export function looksLikeAbstain(text: string): boolean {
  return /i don'?t know|i do not know|i don'?t have evidence|no supporting sentence|cannot answer|can'?t answer/i.test(text);
}

function buildReport(
  results: CaseResult[],
  agent: BrandAgent,
  now: Date,
  meta: { caseSet: CaseSet; synthesis: SynthesisMode; networkCalls: number; indexInitMs: number },
): EvalReport {
  const passed = results.filter(row => row.ok).length;
  const judged = results.filter(row => row.recall !== null);
  const latencies = results.map(row => row.latencyMs);
  const categories: EvalCategory[] = ['fact', 'definition', 'memory', 'compare', 'tool', 'abstain', 'hard'];
  const byCategory = {} as Record<EvalCategory, CategoryScore>;
  for (const category of categories) {
    const rows = results.filter(row => row.category === category);
    const categoryPassed = rows.filter(row => row.ok).length;
    byCategory[category] = {
      cases: rows.length,
      passed: categoryPassed,
      accuracy: rows.length ? round(categoryPassed / rows.length) : 0,
    };
  }
  const withTools = results.filter(row => row.actual.tools.length > 0).length;
  const failures = results.filter(row => !row.ok);
  return {
    generatedAt: now.toISOString(),
    caseSet: meta.caseSet,
    providerMode: meta.synthesis,
    synthesis: meta.synthesis,
    embedding: agent.embedding,
    networkCalls: meta.networkCalls,
    indexInitMs: round(meta.indexInitMs, 1),
    corpusDocs: agent.knowledge.size,
    cases: results.length,
    passed,
    accuracy: round(passed / results.length),
    retrieval: {
      judgedCases: judged.length,
      meanRecall: round(mean(judged.map(row => row.recall ?? 0))),
      meanPrecision: round(mean(judged.map(row => row.precision ?? 0))),
    },
    toolCallRate: round(withTools / results.length),
    latencyMs: {
      mean: round(mean(latencies), 3),
      p50: round(percentile(latencies, 0.5), 3),
      p95: round(percentile(latencies, 0.95), 3),
      max: round(Math.max(...latencies), 3),
    },
    byCategory,
    failureStages: {
      retrieval: failures.filter(row => row.missStage === 'retrieval').length,
      reader: failures.filter(row => row.missStage === 'reader').length,
    },
    failures,
    results,
  };
}

export function assertEvalFloors(report: EvalReport, floors = EVAL_FLOORS): string[] {
  const problems: string[] = [];
  if (report.accuracy < floors.accuracy) problems.push(`accuracy ${report.accuracy} < ${floors.accuracy}`);
  if (report.byCategory.fact.accuracy < floors.factAccuracy) {
    problems.push(`fact accuracy ${report.byCategory.fact.accuracy} < ${floors.factAccuracy}`);
  }
  if (report.retrieval.meanRecall < floors.meanRecall) {
    problems.push(`mean recall ${report.retrieval.meanRecall} < ${floors.meanRecall}`);
  }
  if (report.synthesis !== 'openai-compatible' && report.failures.length < floors.minFailures) {
    problems.push(`failures ${report.failures.length} < ${floors.minFailures}`);
  }
  if (report.synthesis === 'extractive' && report.networkCalls !== 0) {
    problems.push(`extractive path made ${report.networkCalls} network calls`);
  }
  return problems;
}

export function formatEvalMarkdown(report: EvalReport): string {
  const lines = [
    '# Brand visibility agent eval',
    '',
    `Generated: ${report.generatedAt}`,
    `Case set: ${report.caseSet}`,
    `Provider mode: ${report.providerMode}`,
    `Synthesis: ${report.synthesis} (${report.synthesis === 'extractive' ? 'no chat model was called' : 'answer text came from a chat completion'})`,
    `Embedding: ${report.embedding.backend} (${report.embedding.model}, ${report.embedding.dims} dimensions)`,
    `Chat-completion calls: ${report.networkCalls}`,
    `Index init: ${report.indexInitMs} ms`,
    `Corpus documents: ${report.corpusDocs}`,
    '',
    '## Summary',
    '',
    `| Metric | Value |`,
    `| --- | --- |`,
    `| Cases | ${report.cases} |`,
    `| Task success | ${report.passed}/${report.cases} |`,
    `| Accuracy | ${report.accuracy} |`,
    `| Mean recall | ${report.retrieval.meanRecall} (${report.retrieval.judgedCases} judged cases) |`,
    `| Mean precision | ${report.retrieval.meanPrecision} |`,
    `| Tool-call rate | ${report.toolCallRate} |`,
    `| Failures lost at retrieval / reader | ${report.failureStages.retrieval} / ${report.failureStages.reader} |`,
    `| Latency mean / p50 / p95 / max (ms) | ${report.latencyMs.mean} / ${report.latencyMs.p50} / ${report.latencyMs.p95} / ${report.latencyMs.max} |`,
    '',
    'Recall and precision use the documents the agent kept (adaptive cutoff, max 8 on compare and percentage-point questions). Abstain cases with an empty gold set are not included in the retrieval means.',
    '',
    '## By category',
    '',
    '| Category | Passed | Accuracy |',
    '| --- | --- | --- |',
    ...Object.entries(report.byCategory).map(([category, score]) => `| ${category} | ${score.passed}/${score.cases} | ${score.accuracy} |`),
    '',
    '## Failure cases',
    '',
  ];
  if (!report.failures.length) {
    lines.push('None.', '');
  } else {
    for (const failure of report.failures) {
      lines.push(`### ${failure.id}`, '');
      lines.push(`- Question: ${failure.question}`);
      lines.push(`- Stage: ${failure.missStage}`);
      lines.push(`- Why: ${failure.analysis}`);
      lines.push(`- Reasons: ${failure.reasons.join('; ')}`);
      lines.push(`- Actual (${failure.actual.behavior}, reader ${failure.actual.reader}): ${failure.actual.answer}`);
      lines.push(`- Retrieved: ${failure.actual.retrievedDocIds.join(', ') || '(none)'}`);
      lines.push(`- Tools: ${failure.actual.tools.join(', ') || '(none)'}`);
      lines.push(`- Latency: ${failure.latencyMs} ms`, '');
    }
  }
  lines.push('## How to read this', '');
  lines.push('- Accuracy is exact gold-span and behavior match, not a model judge.');
  lines.push('- Stage `retrieval` means a gold document was not kept. Stage `reader` means every gold document was kept and the answer step still missed.');
  lines.push('- `extractive` copies a retrieved sentence or a tool template. It does not call an LLM, even if ENABLE_REAL_PROVIDERS is set. Opt in with `eval --llm`.');
  lines.push('- Embedding cosine is hybridized with BM25. `minilm` is local ONNX. `hash` is the hashing-trick baseline. `openai` is the only paid embedding backend.');
  lines.push('- `hard` items are paraphrases. Extractive synthesis can still miss them when no retrieved sentence contains the gold span.');
  lines.push('- Fact, definition, memory, compare, tool, and abstain should stay green on the extractive path. A drop there is a regression.');
  lines.push('');
  return lines.join('\n');
}
