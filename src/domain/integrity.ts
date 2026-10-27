import { createHash } from "node:crypto";
import { snapshotSchema, type Snapshot } from "./schema.js";
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))
      .map(([key, entry]) => [key, canonical(entry)]));
  }
  return value;
}
export function digest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");
}
export function verifySnapshot(value: unknown): Snapshot {
  const snapshot = snapshotSchema.parse(value);
  const { snapshotId, ...payload } = snapshot;
  if (digest(payload) !== snapshotId) throw new Error("Snapshot checksum mismatch");
  return snapshot;
}
