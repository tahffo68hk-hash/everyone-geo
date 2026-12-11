export const SYNTHETIC_EVIDENCE = "SYNTHETIC_EVIDENCE";

export const SYNTHETIC_OUTCOME_NOTE = "模拟证据（mock）：前后变化由模拟数据产生，不代表真实 AI 回答的变化，不计入改进或归因。";

type SnapshotLike = { sourceType?: unknown; provider?: unknown } | null | undefined;

/** Mock evidence is generated locally (MockProvider or the mock retest path), never observed from an engine. */
export function isSyntheticSnapshot(snapshot: SnapshotLike): boolean {
  return Boolean(snapshot) && (snapshot!.sourceType === "mock" || snapshot!.provider === "mock");
}

/**
 * True when an outcome that would otherwise be comparable rests on mock evidence on either side. Checks the
 * stored snapshots as well as the status so rows written before SYNTHETIC_EVIDENCE existed are recognized.
 * Missing-baseline, missing-retest and incompatible outcomes keep their own, more specific status.
 */
export function isSyntheticOutcome(outcome: {
  comparisonStatus?: string | null;
  beforeSnapshot?: unknown;
  afterSnapshot?: unknown;
}): boolean {
  if (outcome.comparisonStatus === SYNTHETIC_EVIDENCE) return true;
  if (outcome.comparisonStatus !== "COMPARABLE" && outcome.comparisonStatus !== "COMPARABLE_WITH_WARNING") return false;
  return (
    isSyntheticSnapshot(outcome.beforeSnapshot as SnapshotLike) ||
    isSyntheticSnapshot(outcome.afterSnapshot as SnapshotLike)
  );
}
