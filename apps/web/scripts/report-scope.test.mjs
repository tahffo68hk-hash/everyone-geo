import assert from "node:assert/strict";
import test from "node:test";

import {
  mentionPositionLabel,
  metricSampleQueryCount,
  overviewBannerText,
  overviewScoreCaption,
  rejectedSettledMessage,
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
