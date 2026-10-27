import { DomainError, type Assessment, type InspectionEvent, type Principal,
  type Scope, type Snapshot } from "./schema.js";

export function authorize(principal: Principal): void {
  if (!principal.tenantId || !principal.userId || principal.areas.length === 0) {
    throw new DomainError("ACCESS_DENIED", "Access is not available");
  }
}

export function assess(snapshot: Snapshot): Assessment[] {
  return snapshot.points.map((point) => {
    const base: Assessment = { point, status: "uninspected", grade: null, latest: null,
      previous: null, comparison: "no_previous", change: null };
    if (!point.inScope || snapshot.repairs.some((entry) => entry.pointId === point.id
      && entry.kind === "retirement" && entry.date <= snapshot.asOf)) return { ...base, status: "excluded" };
    const issues = snapshot.issues.filter((issue) => issue.pointId === point.id);
    if (issues.length) return { ...base,
      status: issues.some((issue) => issue.code === "REVISION_CONFLICT") ? "conflict" : "no_data",
      comparison: "unknown" };
    if (point.dataMissing) return { ...base, status: "no_data" };
    const events = snapshot.events.filter((event) => event.pointId === point.id
      && event.approval === "approved" && event.inspectedAt <= snapshot.asOf)
      .sort((a, b) => b.inspectedAt.localeCompare(a.inspectedAt) || a.id.localeCompare(b.id));
    const latest = events[0];
    if (!latest) return base;
    if (snapshot.repairs.some((entry) => entry.pointId === point.id
      && entry.date > latest.inspectedAt && entry.date <= snapshot.asOf)) {
      return { ...base, status: "no_data", comparison: "equipment_changed" };
    }
    if (events.filter((event) => event.inspectedAt === latest.inspectedAt).length > 1) {
      return { ...base, status: "conflict", comparison: "unknown" };
    }
    const gradeOf = (event: InspectionEvent): number | null => event.originalGrade === null ? null
      : snapshot.policy.grades[event.company]?.[event.originalGrade] ?? null;
    const grade = gradeOf(latest);
    const status = latest.outcome === "indeterminate" ? "indeterminate" : grade === null ? "unmapped" : "graded";
    const previous = events.find((event) => event.inspectedAt < latest.inspectedAt) ?? null;
    let comparison: Assessment["comparison"] = "no_previous";
    let change: number | null = null;
    if (previous) {
      const previousTies = events.filter((event) => event.inspectedAt === previous.inspectedAt).length > 1;
      const repair = snapshot.repairs.some((entry) => entry.pointId === point.id
        && entry.date >= previous.inspectedAt && entry.date <= latest.inspectedAt);
      comparison = repair ? "equipment_changed" : previous.method !== latest.method
        || previous.coverage !== latest.coverage || previous.basis !== latest.basis ? "method_changed"
        : previousTies || status !== "graded" || previous.outcome !== "graded"
          || gradeOf(previous) === null ? "unknown" : "comparable";
      if (comparison === "comparable") change = grade! - gradeOf(previous)!;
    }
    return { point, status, grade: status === "graded" ? grade : null,
      latest, previous, comparison, change };
  });
}

export function select(snapshot: Snapshot, principal: Principal, scope: Scope): Assessment[] {
  authorize(principal);
  const visible = assess(snapshot).filter((row) => principal.areas.includes(row.point.area)
    && (!scope.area || row.point.area === scope.area)
    && (!scope.rack || row.point.rack === scope.rack)
    && (!scope.level || row.point.level === scope.level)
    && (!scope.pointId || row.point.id === scope.pointId));
  if (visible.length === 0) throw new DomainError("NOT_AVAILABLE", "No accessible matching data");
  return visible;
}

export function distribution(rows: Assessment[]) {
  const included = rows.filter((row) => row.status !== "excluded");
  const inspected = included.filter((row) => row.latest !== null);
  const groups = new Map<string, number>();
  for (const row of included) {
    const key = row.status === "graded" ? `G${row.grade}` : row.status;
    groups.set(key, (groups.get(key) ?? 0) + 1);
  }
  const percentage = (count: number) => included.length === 0 ? null
    : Math.round(count * 10000 / included.length) / 100;
  return { unit: "inspection-point", population: included.length, excluded: rows.length - included.length,
    inspected: inspected.length, inspectionRate: percentage(inspected.length),
    groups: [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([status, count]) =>
      ({ status, count, percentage: percentage(count) })) };
}
