import { z } from "zod";
import { digest } from "./integrity.js";
import { eventSchema, idSchema, inputSchema, type InspectionEvent, type Issue, type Snapshot } from "./schema.js";

function assertUnique(keys: string[], name: string): void {
  if (new Set(keys).size !== keys.length) throw new Error(`Duplicate ${name}`);
}

export function ingest(value: unknown): Snapshot {
  const input = inputSchema.parse(value);
  if (input.publishedAt > input.asOf) throw new Error("Publication exceeds as-of date");
  assertUnique(input.points.map((point) => point.id), "point ID");
  assertUnique(input.documents.map((doc) => `${doc.id}:${doc.version}`), "document version");
  assertUnique(input.repairs.map((repair) => repair.id), "repair ID");
  const points = new Set(input.points.map((point) => point.id));
  for (const document of input.documents) {
    if (!points.has(document.pointId)) throw new Error("Document has unknown point");
  }
  for (const repair of input.repairs) {
    if (!points.has(repair.pointId)) throw new Error("Repair has unknown point");
  }
  const issues: Issue[] = [];
  const versions = new Map<string, InspectionEvent[]>();
  input.events.forEach((raw, index) => {
    const parsed = eventSchema.safeParse(raw);
    if (!parsed.success) {
      const reference = z.object({ pointId: idSchema }).safeParse(raw);
      issues.push({ recordId: `row-${index + 1}`,
        pointId: reference.success && points.has(reference.data.pointId) ? reference.data.pointId : null, code: "INVALID_EVENT",
        detail: parsed.error.issues.map((issue) => issue.path.join(".")).join(", ") });
      return;
    }
    const event = parsed.data;
    const document = input.documents.find((doc) => doc.id === event.documentId
      && doc.version === event.documentVersion && doc.pointId === event.pointId);
    if (!points.has(event.pointId) || !document || event.inspectedAt > event.publishedAt) {
      issues.push({ recordId: event.id, pointId: points.has(event.pointId) ? event.pointId : null, code: "UNRESOLVED_REFERENCE",
        detail: "Point, document version, or inspection/publication ordering is invalid" });
      return;
    }
    if (event.publishedAt > input.asOf) return;
    const entries = versions.get(event.id) ?? [];
    entries.push(event);
    versions.set(event.id, entries);
  });
  const events: InspectionEvent[] = [];
  for (const [id, entries] of versions) {
    const revision = Math.max(...entries.map((event) => event.revision));
    const latest = entries.filter((event) => event.revision === revision);
    if (new Set(latest.map((event) => JSON.stringify(event))).size > 1
      || new Set(entries.map((event) => event.pointId)).size > 1) {
      for (const pointId of new Set(entries.map((entry) => entry.pointId))) {
        issues.push({ recordId: id, pointId, code: "REVISION_CONFLICT", detail: "Conflicting revisions quarantined" });
      }
      continue;
    }
    const event = latest[0]!;
    if (!event.deleted) events.push(event);
  }
  events.sort((a, b) => a.id.localeCompare(b.id));
  const normalized = { ...input, points: [...input.points].sort((a, b) => a.id.localeCompare(b.id)),
    documents: [...input.documents].sort((a, b) => `${a.id}:${a.version}`.localeCompare(`${b.id}:${b.version}`)),
    repairs: [...input.repairs].sort((a, b) => a.id.localeCompare(b.id)), events, issues };
  return { ...normalized, snapshotId: digest(normalized) };
}
