import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { MetricCard } from "../src/components/ui.tsx";
import {
  mentionPositionLabel,
  metricSampleQueryCount,
  overviewBannerText,
  overviewScoreCaption,
  overviewTrend,
  rejectedSettledMessage,
  reportSuccessLabel,
  shareHealthScore,
  shareOfVoiceBar,
  shareQueryVerdict,
  shareSourceNotices,
  visibilityBand,
} from "../src/lib/report-scope.ts";

test("分享页样本数只计报告指标口径内的已分析问题", () => {
  const report = {
    // 6 analyzed runs: 4 DISCOVERY plus 2 brand-naming CUSTOM questions the metrics exclude.
    completion: { analyzedRuns: 6 },
    metricsSnapshot: {
      byQuery: [{ analyzed: true }, { analyzed: true }, { analyzed: true }, { analyzed: true }, { analyzed: false }],
    },
  };
  assert.equal(metricSampleQueryCount(report), 4);
});

test("旧报告缺少逐问题快照时退回已分析运行数", () => {
  assert.equal(metricSampleQueryCount({ completion: { analyzedRuns: 3 }, metricsSnapshot: {} }), 3);
});

test("工作台只有真实来源才写成实测", () => {
  assert.equal(overviewScoreCaption("real", true), "基于最新报告实测");
  assert.equal(overviewScoreCaption("demo", true), "演示数据，不是真实模型测量");
  assert.equal(overviewScoreCaption("mixed", true), "最新报告含演示数据");
  assert.equal(overviewScoreCaption("demo", false), "暂无检测报告");
  assert.equal(overviewBannerText("demo"), "最新报告来自演示数据，不是真实模型测量。");
  assert.equal(overviewBannerText("real"), null);
});

test("报告列表用计划总数作为分母，失败或跳过都不能显示为全部成功", () => {
  const partial = { succeededRuns: 1, completedRuns: 1, failedRuns: 1, plannedRuns: 2 };
  assert.equal(reportSuccessLabel(partial), "成功 1/2");
  assert.equal(reportSuccessLabel({ ...partial, failedRuns: 0 }), "成功 1/2");
  assert.equal(reportSuccessLabel({ ...partial, plannedRuns: null }), "成功 1 条");
  assert.equal(reportSuccessLabel({ succeededRuns: 2, completedRuns: 2, plannedRuns: 2 }), "成功 2/2");
});

const baseline = {
  id: "b", benchmarkRunId: "run-b", runType: "REAL", metricSource: "real",
  suiteName: "选型问题", suiteVersion: "1", provider: "deepseek", engineKey: "deepseek",
  requestedModel: "deepseek-chat", responseModel: "deepseek-v4-flash", analysisVersion: "m4-rule-v1",
  competitorSet: null, generatedAt: "2026-12-10T08:00:00Z",
  completion: { partial: false, completedRuns: 20, succeededRuns: 20, failedRuns: 0, analyzedRuns: 20 },
  summary: { visibilityRate: 0.25, recommendationRate: 0, metricQueryFingerprint: "same-questions" },
};
const latest = {
  ...baseline, id: "a", benchmarkRunId: "run-a", generatedAt: "2026-12-11T08:00:00Z",
  summary: { ...baseline.summary, visibilityRate: 0.35, recommendationRate: 0.1 },
};
const demo = {
  ...baseline, metricSource: "demo", runType: "DEMO", provider: "mock", engineKey: "mock",
  requestedModel: "geolens-mock", responseModel: "geolens-mock",
};

test("工作台不将演示或混合报告用于实测趋势", () => {
  for (const other of [demo, { ...baseline, metricSource: "mixed" }, { ...baseline, metricSource: undefined }]) {
    for (const metric of ["visibilityRate", "recommendationRate"]) {
      assert.equal(overviewTrend(latest, other, metric), undefined);
      assert.equal(overviewTrend(other, latest, metric), undefined);
    }
  }
});

test("同一次运行的快照、不同口径和不完整样本不显示趋势", () => {
  for (const change of [
    { benchmarkRunId: latest.benchmarkRunId },
    { suiteName: "其他问题集" }, { suiteVersion: "2" }, { analysisVersion: "m6b-competitors-v1" },
    { provider: "qwen" }, { engineKey: "manual" }, { requestedModel: "other" }, { responseModel: null },
    { competitorSet: { id: "competitors", version: "1" } },
    { completion: { ...baseline.completion, partial: true } },
    { completion: { ...baseline.completion, analyzedRuns: 19 } },
    { completion: { ...baseline.completion, analyzedRuns: 10, succeededRuns: 10, completedRuns: 10 } },
  ]) {
    assert.equal(overviewTrend(latest, { ...baseline, ...change }, "visibilityRate"), undefined, JSON.stringify(change));
  }
});

test("同名同版本且题数相同，实际问题不同或不详时不比较", () => {
  for (const metricQueryFingerprint of ["different-questions", null, undefined]) {
    const other = { ...baseline, summary: { ...baseline.summary, metricQueryFingerprint } };
    assert.equal(overviewTrend(latest, other, "visibilityRate"), undefined);
  }
});

test("两份人工报告都缺少模型身份时不能推定为同一模型", () => {
  const manual = { provider: "manual", engineKey: "manual-web-ui", requestedModel: null, responseModel: null };
  assert.equal(overviewTrend({ ...latest, ...manual }, { ...baseline, ...manual }, "visibilityRate"), undefined);
});

test("可比报告的变化用百分点，零值可比较，缺失值不比较", () => {
  const visibility = overviewTrend(latest, baseline, "visibilityRate");
  assert.equal(visibility.direction, "up");
  assert.equal(visibility.value, "10.0pp");
  const recommendation = overviewTrend(baseline, latest, "recommendationRate");
  assert.equal(recommendation.direction, "down");
  assert.equal(recommendation.value, "10.0pp");
  assert.equal(overviewTrend(latest, undefined, "visibilityRate"), undefined);
  assert.equal(overviewTrend(latest, { ...baseline, summary: { ...baseline.summary, visibilityRate: null } }, "visibilityRate"), undefined);
});

test("持平的指标卡不显示上升或下降箭头", () => {
  const trend = overviewTrend(latest, { ...baseline, summary: latest.summary }, "visibilityRate");
  assert.equal(trend.direction, "neutral");
  const html = renderToStaticMarkup(createElement(MetricCard, { label: "AI 可见度", value: "35.0%", trend }));
  assert.doesNotMatch(html, /↑|↓|metric-trend-(up|down)/);
  assert.match(html, /持平/);
});

test("缺少可见度时不按 0% 涂成最差", () => {
  assert.equal(visibilityBand(null), "unknown");
  assert.equal(visibilityBand(0), "low");
  assert.equal(visibilityBand(0.3), "mid");
  assert.equal(visibilityBand(0.6), "high");
});

test("分享页缺少指标时不显示 0 分和严重截流", () => {
  assert.equal(shareHealthScore({ visibilityRate: null, recommendationRate: null, averageMentionPosition: null }), null);
  assert.equal(shareHealthScore({ visibilityRate: 0.5, recommendationRate: null, averageMentionPosition: null }), null);
  assert.equal(shareHealthScore({ visibilityRate: 0, recommendationRate: 0, averageMentionPosition: null }), 0);
  assert.equal(shareHealthScore({ visibilityRate: 1, recommendationRate: 1, averageMentionPosition: 1 }), 100);
  assert.equal(mentionPositionLabel(null, null), "—");
  assert.equal(mentionPositionLabel(null, 0), "未入围");
});

test("无法计算的声量份额不是 0%，未分析的问题不是未提及", () => {
  assert.deepEqual(shareOfVoiceBar(null), { label: "—", widthPercent: 0 });
  assert.deepEqual(shareOfVoiceBar(0), { label: "0.0%", widthPercent: 0 });
  assert.equal(shareQueryVerdict({ analyzed: false, recommended: null, brandMentioned: null }).label, "未分析");
  assert.equal(shareQueryVerdict({ analyzed: true, recommended: false, brandMentioned: false }).label, "未提及");
  assert.equal(shareQueryVerdict({ analyzed: true, recommended: true, brandMentioned: true }).label, "推荐品牌");
});

test("演示数据和未完成报告要在分享页标明", () => {
  assert.deepEqual(shareSourceNotices({ metricSource: "demo", completion: { partial: false } }), [
    "本页数字来自演示数据，不是真实模型测量。",
  ]);
  assert.deepEqual(shareSourceNotices({ metricSource: "real", completion: { partial: true } }), [
    "报告尚未完成，下面的比例不代表完整测试集。",
  ]);
  assert.deepEqual(shareSourceNotices({ metricSource: "real", completion: { partial: false } }), []);
});

test("报告列表请求失败不能当成还没有报告", () => {
  assert.equal(rejectedSettledMessage({ status: "rejected", reason: new Error("网络错误") }, "工作台加载失败"), "网络错误");
  assert.equal(rejectedSettledMessage({ status: "rejected", reason: "nope" }, "工作台加载失败"), "工作台加载失败");
  assert.equal(rejectedSettledMessage({ status: "fulfilled" }, "工作台加载失败"), null);
});
