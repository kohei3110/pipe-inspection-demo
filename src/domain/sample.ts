import type { DatasetInput, InspectionEvent } from "./schema.js";

export function sampleInput(): DatasetInput {
  const points = ["A", "B"].flatMap((area) => Array.from({ length: area === "A" ? 10 : 6 }, (_, i) => ({
    id: `${area}-${String(i + 1).padStart(2, "0")}`, pipeId: `${area}-PIPE-${i + 1}`,
    site: "SYNTHETIC", area, rack: `R${i % 2 + 1}`, level: i % 3 + 1,
    x: i === 5 ? null : i * 10, y: i === 5 ? null : i % 3 * 15,
    importance: area === "B" && i === 3 ? null : 1,
    inScope: !(area === "A" && i === 9),
    dataMissing: area === "A" && i === 4,
    mandatoryDue: area === "A" && i === 0 ? "2026-09-01" : null,
    emergency: area === "B" && i === 0
  })));
  const documents: DatasetInput["documents"] = [];
  const events: InspectionEvent[] = [];
  function add(pointId: string, suffix: string, originalGrade: string | null, inspectedAt = "2026-09-01",
    overrides: Partial<InspectionEvent> = {}) {
    const id = `${pointId}-${suffix}`;
    documents.push({ id: `DOC-${id}`, version: 1, pointId, page: 1,
      title: `合成検査報告 ${id}`,
      text: `SYNTHETIC DATA ONLY\n検査箇所: ${pointId}\n検査日: ${inspectedAt}\n外観評価: ${originalGrade ?? "判定不能"}\n実在の設備・会社・保安判断とは関係ありません。` });
    events.push({ id, revision: 1, pointId, inspectedAt, publishedAt: inspectedAt,
      approval: "approved", deleted: false, method: "visual", basis: "demo.v1", coverage: "full",
      company: "demo-company", originalGrade, outcome: "graded", documentId: `DOC-${id}`,
      documentVersion: 1, measurements: [], finding: "合成データによる外観所見。内部腐食は評価していません。",
      ...overrides });
  }
  add("A-01", "previous", "G2", "2025-09-01");
  add("A-01", "latest", "G4");
  add("A-02", "previous", "G2", "2025-09-01");
  add("A-02", "latest", "G2");
  add("A-04", "latest", null, "2026-09-01", { outcome: "indeterminate" });
  add("A-06", "latest", "UNKNOWN");
  add("A-07", "tie1", "G1");
  add("A-07", "tie2", "G4");
  add("A-08", "previous", "G4", "2025-09-01");
  add("A-08", "latest", "G3");
  add("A-09", "previous", "G1", "2025-09-01", { method: "other-method" });
  add("A-09", "latest", "G2");
  add("B-01", "latest", "G4");
  add("B-03", "latest", "G1", "2024-01-01");
  add("B-04", "latest", "G4");
  add("B-05", "latest", "G2");
  add("B-06", "draft", "G1", "2026-09-01", { approval: "draft" });
  return {
    schemaVersion: 1, synthetic: true, datasetId: "synthetic-v1", asOf: "2026-10-01",
    publishedAt: "2026-10-01", policy: { version: "demo.v1",
      approvedFor: "synthetic-data-only", overdueDays: 365,
      grades: { "demo-company": { G1: 1, G2: 2, G3: 3, G4: 4 } } },
    points, documents, events,
    repairs: [{ id: "REPAIR-A08", pointId: "A-08", date: "2026-02-01", kind: "replacement" }]
  };
}
