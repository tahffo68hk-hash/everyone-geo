-- Outcomes whose baseline or retest evidence is mock were stored as COMPARABLE and could be attributed
-- LIKELY_RELATED. Mock evidence is generated, not observed, so reclassify them from the stored snapshots.
UPDATE "outcome_comparisons"
SET "comparison_status" = 'SYNTHETIC_EVIDENCE',
    "summary" = '模拟证据（mock）：前后变化由模拟数据产生，不代表真实 AI 回答的变化，不计入改进或归因。 ' || "summary"
WHERE "comparison_status" IN ('COMPARABLE', 'COMPARABLE_WITH_WARNING')
  AND (
    "before_snapshot"->>'sourceType' = 'mock' OR "before_snapshot"->>'provider' = 'mock'
    OR "after_snapshot"->>'sourceType' = 'mock' OR "after_snapshot"->>'provider' = 'mock'
  );

UPDATE "outcome_attributions"
SET "status" = 'INSUFFICIENT_EVIDENCE',
    "observed_change_type" = 'NO_CHANGE',
    "reasons" = '["SYNTHETIC_EVIDENCE"]'::jsonb,
    "explanation" = '基线或重测证据为模拟数据（mock），前后变化由模拟生成，不代表真实 AI 回答的变化，不能用于归因，判定为“证据不足”。'
WHERE "outcome_comparison_id" IN (
  SELECT "id" FROM "outcome_comparisons" WHERE "comparison_status" = 'SYNTHETIC_EVIDENCE'
);

-- Learning observations derived from those outcomes describe the mock delta; they are regenerated on demand.
DELETE FROM "learning_observations"
WHERE "observation_type" <> 'MEASUREMENT_LIMITATION'
  AND "outcome_comparison_id" IN (
    SELECT "id" FROM "outcome_comparisons" WHERE "comparison_status" = 'SYNTHETIC_EVIDENCE'
  );
UPDATE "learning_observations"
SET "attribution_status" = 'INSUFFICIENT_EVIDENCE'
WHERE "outcome_comparison_id" IN (
  SELECT "id" FROM "outcome_comparisons" WHERE "comparison_status" = 'SYNTHETIC_EVIDENCE'
);
