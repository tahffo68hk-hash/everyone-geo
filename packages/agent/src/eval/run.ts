import { performance } from 'node:perf_hooks';
import { BrandAgent, openSession, type AgentResult } from '../agent';
import { KnowledgeIndex } from '../index-store';
import { EVAL_CASES, type EvalCase, type EvalCategory } from './dataset';
import { mean, percentile, round } from './metrics';

export const EVAL_FLOORS = {
  accuracy: 0.75,
  factAccuracy: 1,
  meanRecall: 0.7,
  minFailures: 1,
} as const;

export type CaseResult = {
  id: string;
  category: EvalCategory;
  question: string;
  ok: boolean;
  reasons: string[];
  analysis: string;
  recall: number | null;
  precision: number | null;
  latencyMs: number;
  expected: EvalCase['expect'];
  actual: {
    behavior: AgentResult['behavior'];
    answer: string;
    citations: string[];
    retrievedDocIds: string[];
    tools: string[];
  };
};

export type CategoryScore = { cases: number; passed: number; accuracy: number };

export type EvalReport = {
  generatedAt: string;
  providerMode: 'local-stub';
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
  failures: CaseResult[];
  results: CaseResult[];
};

export function explainFailure(reasons: string[], behavior: AgentResult['behavior']): string {
  if (reasons.some(reason => reason.startsWith('behavior')) && behavior === 'abstain') {
    return 'Retrieval ran, then no sentence cleared the overlap threshold. The local stub does not paraphrase, so unseen wording abstains.';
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

export function runEval(options: { now?: Date; agent?: BrandAgent } = {}): EvalReport {
  const index = new KnowledgeIndex();
  const agent = options.agent ?? new BrandAgent(index);
  const results: CaseResult[] = [];
  for (const evalCase of EVAL_CASES) {
    const started = performance.now();
    const session = openSession(agent);
    for (const turn of evalCase.setup ?? []) session.ask(turn);
    const actual = session.ask(evalCase.question);
    const latencyMs = performance.now() - started;
    const graded = gradeCase(evalCase, actual);
    results.push({
      id: evalCase.id,
      category: evalCase.category,
      question: evalCase.question,
      ok: graded.ok,
      reasons: graded.reasons,
      analysis: graded.ok ? '' : explainFailure(graded.reasons, actual.behavior),
      recall: graded.recall,
      precision: graded.precision,
      latencyMs: round(latencyMs, 3),
      expected: evalCase.expect,
      actual: {
        behavior: actual.behavior,
        answer: actual.answer,
        citations: actual.citations,
        retrievedDocIds: actual.retrievedDocIds,
        tools: actual.toolCalls.map(call => call.name),
      },
    });
  }
  return buildReport(results, index.size, options.now ?? new Date());
}

function buildReport(results: CaseResult[], corpusDocs: number, now: Date): EvalReport {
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
  return {
    generatedAt: now.toISOString(),
    providerMode: 'local-stub',
    corpusDocs,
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
    failures: results.filter(row => !row.ok),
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
  if (report.failures.length < floors.minFailures) problems.push(`failures ${report.failures.length} < ${floors.minFailures}`);
  return problems;
}

export function formatEvalMarkdown(report: EvalReport): string {
  const lines = [
    '# Brand visibility agent eval',
    '',
    `Generated: ${report.generatedAt}`,
    `Provider mode: ${report.providerMode} (hashing-trick embeddings, no network)`,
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
      lines.push(`- Why: ${failure.analysis}`);
      lines.push(`- Reasons: ${failure.reasons.join('; ')}`);
      lines.push(`- Actual (${failure.actual.behavior}): ${failure.actual.answer}`);
      lines.push(`- Retrieved: ${failure.actual.retrievedDocIds.join(', ') || '(none)'}`);
      lines.push(`- Tools: ${failure.actual.tools.join(', ') || '(none)'}`);
      lines.push(`- Latency: ${failure.latencyMs} ms`, '');
    }
  }
  lines.push('## How to read this', '');
  lines.push('- Accuracy is exact gold-span and behavior match, not a model judge.');
  lines.push('- `hard` items are paraphrases outside the corpus vocabulary. Misses there are expected for this stub and are the failure analysis.');
  lines.push('- Fact, definition, memory, compare, tool, and abstain should stay green. A drop there is a regression.');
  lines.push('');
  return lines.join('\n');
}
