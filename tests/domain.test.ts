import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ingest } from "../src/domain/ingestion.js";
import { sampleInput } from "../src/domain/sample.js";
import { assess, distribution, select } from "../src/domain/analytics.js";
import { priority } from "../src/domain/priority.js";
import { DomainError, eventSchema } from "../src/domain/schema.js";
import { getDocument, runQuery } from "../src/tools/inspection.js";
import { csv, publishLocal, readSnapshot } from "../src/infrastructure/local.js";
import { verifySnapshot } from "../src/domain/integrity.js";
const principal = { tenantId: "local", userId: "a", areas: ["A"] };
const snapshot = ingest(sampleInput());
test("fixed population, states, grades and rounding match independent expectations", () => {
  const result = distribution(select(snapshot, principal, { area: "A" }));
  assert.equal(result.population, 9);
  assert.equal(result.excluded, 1);
  assert.equal(result.inspected, 6);
  assert.equal(result.inspectionRate, 66.67);
  assert.deepEqual(result.groups, [
    { status: "conflict", count: 1, percentage: 11.11 },
    { status: "G2", count: 2, percentage: 22.22 },
    { status: "G3", count: 1, percentage: 11.11 },
    { status: "G4", count: 1, percentage: 11.11 },
    { status: "indeterminate", count: 1, percentage: 11.11 },
    { status: "no_data", count: 1, percentage: 11.11 },
    { status: "uninspected", count: 1, percentage: 11.11 },
    { status: "unmapped", count: 1, percentage: 11.11 }
  ]);
});
test("comparison requires matching method and no intervening equipment change", () => {
  const rows = assess(snapshot);
  assert.equal(rows.find((row) => row.point.id === "A-01")?.change, 2);
  assert.equal(rows.find((row) => row.point.id === "A-08")?.comparison, "equipment_changed");
  assert.equal(rows.find((row) => row.point.id === "A-09")?.comparison, "method_changed");
  assert.equal(rows.find((row) => row.point.id === "A-07")?.status, "conflict");
  assert.equal(rows.find((row) => row.point.id === "B-06")?.status, "uninspected");
});
test("idempotent duplicates, correction, tombstone and invalid event isolation", () => {
  const input = sampleInput();
  input.events.push(input.events[0]);
  assert.equal(ingest(input).snapshotId, snapshot.snapshotId);
  const original = eventSchema.parse(input.events.find((event) => eventSchema.parse(event).id === "A-01-latest"));
  input.events.push({ ...original, revision: 2, originalGrade: "G3" });
  assert.equal(assess(ingest(input)).find((row) => row.point.id === "A-01")?.grade, 3);
  input.events.push({ ...original, revision: 3, deleted: true });
  assert.equal(assess(ingest(input)).find((row) => row.point.id === "A-01")?.grade, 2);
  input.events.push({ arbitrary: "bad" });
  assert.equal(ingest(input).issues[0]?.code, "INVALID_EVENT");
});
test("unresolved IDs and conflicting revisions are quarantined", () => {
  const input = sampleInput();
  const first = eventSchema.parse(input.events[0]);
  input.events.push({ ...first, originalGrade: "G4" });
  input.events.push({ ...first, id: "unknown", pointId: "NOT-FOUND" });
  const result = ingest(input);
  assert.ok(result.issues.some((issue) => issue.code === "REVISION_CONFLICT"));
  assert.ok(result.issues.some((issue) => issue.code === "UNRESOLVED_REFERENCE"));
  assert.ok(!result.events.some((event) => event.id === first.id));
});
test("mandatory candidates and incomplete inputs are never treated as low risk", () => {
  const result = priority(snapshot, select(snapshot, principal, {}));
  assert.equal(result[0]?.pointId, "A-01");
  assert.equal(result[0]?.queue, "required");
  assert.ok(result[0]?.reasons.includes("MANDATORY_DUE"));
  assert.equal(result.find((row) => row.pointId === "A-03")?.queue, "needs_review");
  assert.equal(result.find((row) => row.pointId === "A-03")?.score, null);
  const a = result.find((row) => row.pointId === "A-02")!;
  const b = result.find((row) => row.pointId === "A-09")!;
  assert.equal(a.rank, b.rank);
  assert.deepEqual(result, priority(snapshot, select(snapshot, principal, {})));
  const paged = runQuery(snapshot, principal, { operation: "priority", scope: {}, limit: 1 });
  assert.ok(JSON.stringify(paged).includes('"needs_review":5'));
});
test("authorization applies before all aggregates, candidates and evidence", () => {
  for (const operation of ["distribution", "comparison", "priority", "evidence", "report"]) {
    assert.throws(() => runQuery(snapshot, principal, { operation, scope: { pointId: "B-01" } }),
      (error: unknown) => error instanceof DomainError && error.code === "NOT_AVAILABLE");
  }
  assert.throws(() => select(snapshot, { ...principal, areas: [] }, {}), DomainError);
  assert.throws(() => getDocument(snapshot, principal, "B-01", "DOC-B-01-latest", 1), DomainError);
  assert.throws(() => getDocument(snapshot, principal, "A-01", "DOC-B-01-latest", 1), DomainError);
  assert.equal(getDocument(snapshot, principal, "A-01", "DOC-A-01-latest", 1).page, 1);
});
test("report link requires matching snapshot and allowed host", () => {
  const query = { operation: "report", scope: { area: "A" } };
  assert.throws(() => runQuery(snapshot, principal, query), DomainError);
  assert.throws(() => runQuery(snapshot, principal, query, { reportUrl: "https://app.powerbi.com/groups/x/reports/y", reportSnapshotId: "old" }), DomainError);
  assert.throws(() => runQuery(snapshot, principal, query, { reportUrl: "https://attacker.invalid", reportSnapshotId: snapshot.snapshotId }), DomainError);
  const result = runQuery(snapshot, principal, query, {
    reportUrl: "https://app.powerbi.com/groups/x/reports/y", reportSnapshotId: snapshot.snapshotId });
  assert.ok(JSON.stringify(result).includes("Points%2Farea"));
});
test("date and query input validation fails explicitly", () => {
  assert.throws(() => ingest({ ...sampleInput(), asOf: "2026-02-30" }));
  assert.throws(() => runQuery(snapshot, principal, { operation: "sql", scope: {} }));
  assert.throws(() => runQuery(snapshot, principal, { operation: "distribution", scope: { area: "A' or 1=1" } }));
  assert.throws(() => runQuery(snapshot, principal, { operation: "priority", scope: {}, limit: 0 }));
});
test("published snapshot survives restart and repeated import", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pipe-test-"));
  try {
    await publishLocal(snapshot, directory);
    await publishLocal(snapshot, directory);
    assert.deepEqual(await readSnapshot(join(directory, "current.json")), snapshot);
  } finally { await rm(directory, { recursive: true }); }
});
test("checksums, post-inspection replacement and quarantines fail conservatively", () => {
  assert.throws(() => verifySnapshot({ ...snapshot, asOf: "2026-10-02" }), /checksum/);
  const input = sampleInput();
  input.repairs.push({ id: "AFTER", pointId: "A-01", date: "2026-09-15", kind: "replacement" });
  const row = assess(ingest(input)).find((entry) => entry.point.id === "A-01")!;
  assert.equal(row.status, "no_data");
  assert.equal(row.grade, null);
  input.repairs.push({ id: "RETIRED", pointId: "A-02", date: "2026-09-15", kind: "retirement" });
  const retired = ingest(input);
  assert.equal(assess(retired).find((entry) => entry.point.id === "A-02")?.status, "excluded");
  assert.ok(!priority(retired, assess(retired)).some((entry) => entry.pointId === "A-02"));
  input.events.push({ pointId: "A-09", invalid: true });
  assert.equal(assess(ingest(input)).find((entry) => entry.point.id === "A-09")?.status, "no_data");
});
test("an active publisher lock prevents partial snapshot switching", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pipe-publish-"));
  try {
    await writeFile(join(directory, ".publish.lock"), "");
    await assert.rejects(() => publishLocal(snapshot, directory),
      (error: unknown) => error instanceof DomainError && error.code === "PUBLISH_CONFLICT");
  } finally { await rm(directory, { recursive: true }); }
});
test("CSV escaping protects text formulas without corrupting numeric values", () => {
  assert.equal(csv([{ text: "=1+1", number: -2 }]), '\uFEFF"text","number"\r\n"\'=1+1","-2"\r\n');
});
