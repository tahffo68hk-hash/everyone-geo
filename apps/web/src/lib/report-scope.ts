export type ReportSampleInput = {
  completion: { analyzedRuns: number };
  metricsSnapshot?: { byQuery?: Array<{ analyzed: boolean }> | null } | null;
};

/**
 * Analyzed questions inside the report's metric scope. `completion.analyzedRuns` also counts
 * brand-check and brand-naming questions that the visibility metrics exclude.
 */
export function metricSampleQueryCount(report: ReportSampleInput): number {
  const byQuery = report.metricsSnapshot?.byQuery;
  if (Array.isArray(byQuery)) return byQuery.filter(q => q.analyzed).length;
  return report.completion.analyzedRuns;
}
