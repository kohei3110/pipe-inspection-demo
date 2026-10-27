import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DomainError, type Snapshot } from "../domain/schema.js";
import { verifySnapshot } from "../domain/integrity.js";
import { assess } from "../domain/analytics.js";
import { priority } from "../domain/priority.js";

export function csv(rows: Record<string, unknown>[], columns?: string[]): string {
  const keys = columns ?? [...new Set(rows.flatMap((row) => Object.keys(row)))];
  const cell = (value: unknown) => {
    const text = String(value ?? "");
    const safe = typeof value === "string" && /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
    return `"${safe.replaceAll('"', '""')}"`;
  };
  return "\uFEFF" + [keys.map(cell).join(","), ...rows.map((row) =>
    keys.map((key) => cell(row[key])).join(","))].join("\r\n") + "\r\n";
}

export async function publishLocal(snapshot: Snapshot, directory: string): Promise<void> {
  verifySnapshot(snapshot);
  await mkdir(join(directory, "snapshots"), { recursive: true });
  const lockPath = join(directory, ".publish.lock");
  const lock = await open(lockPath, "wx").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "EEXIST") throw new DomainError("PUBLISH_CONFLICT", "Another import is publishing");
    throw error;
  });
  try {
    await writeBundle(snapshot, directory);
  } finally {
    await lock.close();
    await unlink(lockPath);
  }
}
async function writeBundle(snapshot: Snapshot, directory: string): Promise<void> {
  const serialized = JSON.stringify(snapshot, null, 2) + "\n";
  const immutable = async (path: string, text: string) => writeFile(path, text, { flag: "wx" })
    .catch(async (error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error;
      if (await readFile(path, "utf8") !== text) throw new Error("Immutable snapshot collision");
    });
  await immutable(join(directory, "snapshots", `${snapshot.snapshotId}.json`), serialized);
  const exports = join(directory, "snapshots", snapshot.snapshotId);
  await mkdir(exports, { recursive: true });
  const rows = assess(snapshot);
  const candidates = priority(snapshot, rows);
  await immutable(join(exports, "Points.csv"), csv(rows.map((row) => ({
    pointId: row.point.id, pipeId: row.point.pipeId, site: row.point.site, area: row.point.area,
    rack: row.point.rack, level: row.point.level, x: row.point.x, y: row.point.y,
    status: row.status, grade: row.grade, inScope: row.status !== "excluded" ? 1 : 0,
    inspected: row.latest ? 1 : 0, latestDate: row.latest?.inspectedAt ?? "",
    previousDate: row.previous?.inspectedAt ?? "", comparison: row.comparison, change: row.change,
    snapshotId: snapshot.snapshotId, asOf: snapshot.asOf, publishedAt: snapshot.publishedAt
  }))));
  await immutable(join(exports, "Priority.csv"), csv(candidates.map((row) => ({
    pointId: row.pointId, area: row.area, queue: row.queue, rank: row.rank, score: row.score,
    reasons: row.reasons.join(";"), missing: row.missing.join(";"), ruleVersion: row.ruleVersion
  })), ["pointId", "area", "queue", "rank", "score", "reasons", "missing", "ruleVersion"]));
  await immutable(join(exports, "Events.csv"), csv(snapshot.events.filter((event) =>
    event.approval === "approved").map((event) => ({
      eventId: event.id, pointId: event.pointId, inspectedAt: event.inspectedAt,
      method: event.method, basis: event.basis, originalGrade: event.originalGrade,
      documentId: event.documentId, documentVersion: event.documentVersion, finding: event.finding
    })), ["eventId", "pointId", "inspectedAt", "method", "basis", "originalGrade",
      "documentId", "documentVersion", "finding"]));
  await immutable(join(exports, "issues.json"), JSON.stringify(snapshot.issues, null, 2));
  const temporary = join(directory, `current.${randomUUID()}.tmp`);
  await writeFile(temporary, serialized);
  await rename(temporary, join(directory, "current.json"));
}
export async function readSnapshot(path: string): Promise<Snapshot> {
  return verifySnapshot(JSON.parse(await readFile(path, "utf8")));
}
