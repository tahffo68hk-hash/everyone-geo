import { BrandAgent } from '../agent';
import { createEmbedder } from '../embeddings';
import { DEFAULT_FUSION, KnowledgeIndex, type Fusion } from '../index-store';
import { runEval, type CaseSet, type EvalReport } from './run';

export const FUSION_VARIANTS: { name: string; fusion: Fusion }[] = [
  { name: 'linear alpha=0.5 (default)', fusion: DEFAULT_FUSION },
  { name: 'linear alpha=0.7', fusion: { kind: 'linear', alpha: 0.7 } },
  { name: 'dense only (alpha=1)', fusion: { kind: 'linear', alpha: 1 } },
  { name: 'BM25 only (alpha=0)', fusion: { kind: 'linear', alpha: 0 } },
  { name: 'RRF k=60', fusion: { kind: 'rrf', k: 60 } },
];

export type AblationRow = {
  variant: string;
  fusion: Fusion;
  caseSet: CaseSet;
  passed: number;
  cases: number;
  accuracy: number;
  hard: string;
  abstain: string;
  meanRecall: number;
  meanPrecision: number;
  failureStages: EvalReport['failureStages'];
  failures: string[];
};

/** Full agent eval per fusion variant, on the main and held-out sets. MiniLM only, no network calls. */
export async function runFusionAblation(now = new Date()): Promise<AblationRow[]> {
  const embedder = await createEmbedder({ backend: 'minilm' });
  const rows: AblationRow[] = [];
  for (const variant of FUSION_VARIANTS) {
    const agent = new BrandAgent(await KnowledgeIndex.create({ embedder, fusion: variant.fusion }));
    for (const caseSet of ['main', 'holdout'] as const) {
      const report = await runEval({ agent, caseSet, now });
      rows.push({
        variant: variant.name,
        fusion: variant.fusion,
        caseSet,
        passed: report.passed,
        cases: report.cases,
        accuracy: report.accuracy,
        hard: `${report.byCategory.hard.passed}/${report.byCategory.hard.cases}`,
        abstain: `${report.byCategory.abstain.passed}/${report.byCategory.abstain.cases}`,
        meanRecall: report.retrieval.meanRecall,
        meanPrecision: report.retrieval.meanPrecision,
        failureStages: report.failureStages,
        failures: report.failures.map(row => row.id),
      });
    }
  }
  return rows;
}

export function formatAblationMarkdown(rows: AblationRow[]): string {
  const lines = [
    '# Retrieval fusion ablation',
    '',
    'MiniLM, extractive reader, no chat model. Every row is the full agent eval with only the fusion changed.',
    '',
    '| Fusion | Set | Passed | Hard | Abstain | Recall | Precision | Lost at retrieval / reader |',
    '| --- | --- | --- | --- | --- | --- | --- | --- |',
    ...rows.map(row => `| ${row.variant} | ${row.caseSet} | ${row.passed}/${row.cases} | ${row.hard} | ${row.abstain} | ${row.meanRecall} | ${row.meanPrecision} | ${row.failureStages.retrieval} / ${row.failureStages.reader} |`),
    '',
    '## Failures per row',
    '',
    ...rows.map(row => `- ${row.variant}, ${row.caseSet}: ${row.failures.join(', ') || 'none'}`),
    '',
  ];
  return lines.join('\n');
}
