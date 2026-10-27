import type { Assessment, Snapshot } from "./schema.js";

export function priority(snapshot: Snapshot, rows: Assessment[]) {
  const candidates = rows.filter((row) => row.status !== "excluded").map((row) => {
    const reasons: string[] = [];
    const missing: string[] = [];
    if (row.point.emergency) reasons.push("KNOWN_EMERGENCY");
    if (row.point.mandatoryDue && row.point.mandatoryDue <= snapshot.asOf) reasons.push("MANDATORY_DUE");
    if (row.grade !== null && row.grade >= 3) reasons.push("SEVERE_VISUAL_GRADE");
    if (row.change !== null && row.change > 0) reasons.push("COMPARABLE_WORSENING");
    if (row.point.importance === null) missing.push("importance");
    if (row.status !== "graded") missing.push(`inspection:${row.status}`);
    if (row.comparison === "unknown") missing.push("comparison");
    const elapsedDays = row.latest ? Math.floor((Date.parse(snapshot.asOf) - Date.parse(row.latest.inspectedAt)) / 86400000) : null;
    if (elapsedDays !== null && elapsedDays >= snapshot.policy.overdueDays) reasons.push("INSPECTION_OVERDUE");
    if (row.point.importance === 3) reasons.push("HIGH_IMPORTANCE");
    const required = reasons.includes("KNOWN_EMERGENCY") || reasons.includes("MANDATORY_DUE");
    const score = (row.grade ?? 0) * 10 + Math.max(row.change ?? 0, 0) * 5
      + (row.point.importance ?? 0) + (reasons.includes("INSPECTION_OVERDUE") ? 5 : 0);
    const queue = required ? "required" : missing.length > 0 ? "needs_review"
      : reasons.length > 0 ? "priority" : "routine";
    return { pointId: row.point.id, area: row.point.area, queue, score: missing.length > 0 ? null : score,
      reasons, missing, inputs: { grade: row.grade, change: row.change,
        importance: row.point.importance, elapsedDays, mandatoryDue: row.point.mandatoryDue },
      ruleVersion: snapshot.policy.version };
  });
  const queues = ["required", "needs_review", "priority", "routine"];
  candidates.sort((a, b) => queues.indexOf(a.queue) - queues.indexOf(b.queue)
    || (b.score ?? -1) - (a.score ?? -1) || a.pointId.localeCompare(b.pointId));
  let lastKey = "";
  let rank = 0;
  return candidates.map((candidate, index) => {
    const key = `${candidate.queue}:${candidate.score}`;
    if (key !== lastKey) rank = index + 1;
    lastKey = key;
    return { ...candidate, rank };
  });
}
