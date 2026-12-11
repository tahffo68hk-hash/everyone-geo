import assert from "node:assert/strict";
import test from "node:test";

import { metricSampleQueryCount } from "../src/lib/report-scope.ts";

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
