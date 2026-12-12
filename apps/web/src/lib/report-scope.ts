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

export function reportSuccessLabel(completion: {
  succeededRuns: number;
  plannedRuns?: number | null;
}): string {
  const { succeededRuns, plannedRuns } = completion;
  return plannedRuns == null ? `成功 ${succeededRuns} 条` : `成功 ${succeededRuns}/${plannedRuns}`;
}

export type OverviewReport = {
  id: string;
  benchmarkRunId: string;
  suiteName: string;
  suiteVersion: string;
  generatedAt: string;
  metricSource: string;
  provider: string;
  engineKey: string;
  requestedModel: string | null;
  responseModel: string | null;
  analysisVersion: string;
  competitorSet: { id: string; version: string } | null;
  summary?: { metricQueryFingerprint: string | null; visibilityRate: number | null; recommendationRate: number | null };
  completion: { partial: boolean; succeededRuns: number; analyzedRuns: number };
};

// The dashboard has no space for the comparison page's model and sample warnings.
function isTrendSample(report: OverviewReport): boolean {
  const { partial, analyzedRuns, succeededRuns } = report.completion;
  return report.metricSource === "real" && !partial && analyzedRuns > 0 && analyzedRuns === succeededRuns
    && Boolean(report.requestedModel && report.responseModel && report.summary?.metricQueryFingerprint);
}

function canShowTrend(a: OverviewReport, b: OverviewReport): boolean {
  return isTrendSample(a) && isTrendSample(b) && a.benchmarkRunId !== b.benchmarkRunId
    && a.suiteName === b.suiteName && a.suiteVersion === b.suiteVersion
    && a.summary?.metricQueryFingerprint === b.summary?.metricQueryFingerprint
    && a.provider === b.provider && a.engineKey === b.engineKey
    && a.requestedModel === b.requestedModel && a.responseModel === b.responseModel
    && a.analysisVersion === b.analysisVersion
    && a.competitorSet?.id === b.competitorSet?.id && a.competitorSet?.version === b.competitorSet?.version
    && a.completion.analyzedRuns === b.completion.analyzedRuns;
}

export function overviewTrend(
  latest: OverviewReport | undefined,
  previous: OverviewReport | undefined,
  metric: "visibilityRate" | "recommendationRate",
) {
  if (!latest || !previous || !canShowTrend(latest, previous)) return undefined;
  const curr = latest.summary?.[metric];
  const prev = previous.summary?.[metric];
  if (curr == null || prev == null) return undefined;
  const diff = (curr - prev) * 100;
  if (Math.abs(diff) < 0.05) {
    return { value: "持平", direction: "neutral" as const };
  }
  return {
    value: `${Math.abs(diff).toFixed(1)}pp`,
    direction: diff > 0 ? ("up" as const) : ("down" as const),
  };
}

/** Caption under the overview score. Only a real source may be called a measurement. */
export function overviewScoreCaption(metricSource: string | null | undefined, hasRate: boolean): string {
  if (!hasRate) return "暂无检测报告";
  if (metricSource === "real") return "基于最新报告实测";
  if (metricSource === "mixed") return "最新报告含演示数据";
  return "演示数据，不是真实模型测量";
}

/** Replaces the overview's "实测" claim when the latest report is not entirely real. */
export function overviewBannerText(metricSource: string | null | undefined): string | null {
  if (metricSource === "demo") return "最新报告来自演示数据，不是真实模型测量。";
  if (metricSource === "mixed") return "最新报告同时包含演示数据和真实模型测量。";
  return null;
}

export function visibilityBand(rate: number | null | undefined): "high" | "mid" | "low" | "unknown" {
  if (typeof rate !== "number" || !Number.isFinite(rate)) return "unknown";
  if (rate >= 0.6) return "high";
  if (rate >= 0.3) return "mid";
  return "low";
}

/**
 * The share page's composite score. A missing rate is not a measured zero:
 * both rates have to be present, including a real 0.
 */
export function shareHealthScore(overall: {
  visibilityRate: number | null;
  recommendationRate: number | null;
  averageMentionPosition: number | null;
}): number | null {
  if (overall.visibilityRate == null || overall.recommendationRate == null) return null;
  const position = overall.averageMentionPosition;
  const positionPart = position != null && position > 0 ? Math.max(0, 1 - (position - 1) / 5) * 20 : 0;
  return Math.min(100, Math.max(0, Math.round(
    overall.visibilityRate * 50 + overall.recommendationRate * 30 + positionPart,
  )));
}

export function mentionPositionLabel(
  position: number | null | undefined,
  visibilityRate: number | null | undefined,
): string {
  if (typeof position === "number" && Number.isFinite(position) && position > 0) return `第 ${position.toFixed(1)} 位`;
  if (visibilityRate == null) return "—";
  return "未入围";
}

/** Null means the report could not compute a share. That is not 0%. */
export function shareOfVoiceBar(value: number | null | undefined): { label: string; widthPercent: number } {
  if (typeof value !== "number" || !Number.isFinite(value)) return { label: "—", widthPercent: 0 };
  const pct = value * 100;
  return {
    label: `${pct.toFixed(1)}%`,
    widthPercent: pct <= 0 ? 0 : Math.min(100, Math.max(5, pct)),
  };
}

export function shareQueryVerdict(query: {
  analyzed: boolean;
  recommended: boolean | null;
  brandMentioned: boolean | null;
}): { label: string; tone: "good" | "mentioned" | "absent" | "unavailable" } {
  if (!query.analyzed || query.brandMentioned == null) return { label: "未分析", tone: "unavailable" };
  if (query.recommended) return { label: "推荐品牌", tone: "good" };
  if (query.brandMentioned) return { label: "提及品牌", tone: "mentioned" };
  return { label: "未提及", tone: "absent" };
}

export function shareSourceNotices(report: {
  metricSource?: string | null;
  completion?: { partial?: boolean } | null;
}): string[] {
  const notes: string[] = [];
  if (report.metricSource === "demo") notes.push("本页数字来自演示数据，不是真实模型测量。");
  else if (report.metricSource === "mixed") notes.push("本页同时包含演示数据和真实模型测量。");
  if (report.completion?.partial) notes.push("报告尚未完成，下面的比例不代表完整测试集。");
  return notes;
}

/** A rejected reports request must not be presented as "this project has no reports". */
export function rejectedSettledMessage(
  result: { status: string; reason?: unknown },
  fallback: string,
): string | null {
  if (result.status !== "rejected") return null;
  const reason = result.reason;
  if (reason instanceof Error && reason.message.trim()) return reason.message;
  return fallback;
}
