import { z } from "zod";
import { distribution, select } from "../domain/analytics.js";
import { priority } from "../domain/priority.js";
import { DomainError, scopeSchema, type Principal, type Snapshot } from "../domain/schema.js";

export const querySchema = z.object({
  operation: z.enum(["distribution", "comparison", "priority", "evidence", "report"]),
  scope: scopeSchema,
  offset: z.number().int().min(0).default(0),
  limit: z.number().int().min(1).max(50).default(20)
}).strict();
export type Query = z.infer<typeof querySchema>;
export interface Links { evidenceBase?: string; reportUrl?: string; reportSnapshotId?: string }

function evidenceUrl(base: string, path: string): string {
  const url = new URL(base);
  const loopback = url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "[::1]";
  if ((url.protocol !== "https:" && !(url.protocol === "http:" && loopback))
    || url.username || url.password || url.search || url.hash) {
    throw new DomainError("INVALID_EVIDENCE_URL", "Evidence URL must be HTTPS or a local loopback URL");
  }
  return `${url.href.replace(/\/$/, "")}${path}`;
}

export function runQuery(snapshot: Snapshot, principal: Principal, input: unknown, links: Links = {}) {
  const query = querySchema.parse(input);
  const rows = select(snapshot, principal, query.scope);
  const metadata = { synthetic: true, snapshotId: snapshot.snapshotId, asOf: snapshot.asOf,
    publishedAt: snapshot.publishedAt, policyVersion: snapshot.policy.version,
    scope: query.scope, areas: [...new Set(rows.map((row) => row.point.area))].sort() };
  const evidence = (pointId: string) => snapshot.events.filter((event) => event.pointId === pointId
    && event.approval === "approved" && event.inspectedAt <= snapshot.asOf)
    .map((event) => {
      const doc = snapshot.documents.find((entry) => entry.id === event.documentId
        && entry.version === event.documentVersion)!;
      return { id: doc.id, version: doc.version, title: doc.title, page: doc.page,
        inspectedAt: event.inspectedAt,
        url: links.evidenceBase ? evidenceUrl(links.evidenceBase,
          `/evidence/${pointId}/${doc.id}/${doc.version}`) : null };
    });
  const page = <T>(items: T[]) => ({ total: items.length, offset: query.offset, limit: query.limit,
    hasMore: query.offset + query.limit < items.length,
    items: items.slice(query.offset, query.offset + query.limit) });
  switch (query.operation) {
    case "distribution": return { operation: "distribution" as const, metadata, result: distribution(rows) };
    case "comparison": return { operation: "comparison" as const, metadata, result: page(rows.map((row) => ({
      pointId: row.point.id, status: row.status, grade: row.grade,
      latestDate: row.latest?.inspectedAt ?? null, previousDate: row.previous?.inspectedAt ?? null,
      comparison: row.comparison, change: row.change, evidence: evidence(row.point.id)
    }))) };
    case "priority": {
      const candidates = priority(snapshot, rows);
      const result = { ...page(candidates.map((row) => ({ ...row, evidence: evidence(row.pointId) }))),
        queueCounts: Object.fromEntries(["required", "needs_review", "priority", "routine"]
          .map((queue) => [queue, candidates.filter((row) => row.queue === queue).length])) };
      return { operation: "priority" as const, metadata, result };
    }
    case "evidence": {
      if (!query.scope.pointId) throw new DomainError("CLARIFICATION_REQUIRED", "Inspection point is required");
      const { items, ...pagination } = page(evidence(query.scope.pointId));
      return { operation: "evidence" as const, metadata,
        result: { pointId: query.scope.pointId, documents: items, ...pagination } };
    }
    case "report":
      if (!links.reportUrl || !links.reportSnapshotId) {
        throw new DomainError("REPORT_NOT_CONFIGURED", "Power BI report is not published/configured");
      }
      if (links.reportSnapshotId !== snapshot.snapshotId) {
        throw new DomainError("REPORT_STALE", "Report data version differs; refresh must be verified");
      }
      {
        const url = new URL(links.reportUrl);
        if (url.protocol !== "https:" || url.hostname !== "app.powerbi.com") {
          throw new DomainError("INVALID_REPORT", "Report URL is not an allowed Power BI URL");
        }
        const filters = [
          query.scope.area && `Points/area eq '${query.scope.area}'`,
          query.scope.rack && `Points/rack eq '${query.scope.rack}'`,
          query.scope.level && `Points/level eq ${query.scope.level}`,
          query.scope.pointId && `Points/pointId eq '${query.scope.pointId}'`
        ].filter(Boolean);
        if (filters.length) url.searchParams.set("filter", filters.join(" and "));
        return { operation: "report" as const, metadata,
          result: { url: url.href, notice: "Report permissions and RLS are enforced separately." } };
      }
  }
}
export type QueryResponse = ReturnType<typeof runQuery>;

export function getDocument(snapshot: Snapshot, principal: Principal, pointId: string, id: string, version: number) {
  select(snapshot, principal, scopeSchema.parse({ pointId }));
  const event = snapshot.events.find((entry) => entry.pointId === pointId
    && entry.documentId === id && entry.documentVersion === version
    && entry.approval === "approved" && entry.inspectedAt <= snapshot.asOf);
  const doc = event && snapshot.documents.find((entry) => entry.id === id && entry.version === version);
  if (!doc) throw new DomainError("NOT_AVAILABLE", "No accessible matching data");
  return doc;
}
