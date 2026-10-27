import { z } from "zod";
import { DefaultAzureCredential } from "@azure/identity";
import { ContainerClient } from "@azure/storage-blob";
import { readSnapshot } from "../src/infrastructure/local.js";
import { verifySnapshot } from "../src/domain/integrity.js";
const config = z.object({
  STORAGE_ACCOUNT_URL: z.url().refine((value) => {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname.endsWith(".blob.core.windows.net");
  }),
  STORAGE_CONTAINER: z.string().regex(/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/),
  CONFIRM_SYNTHETIC_UPLOAD: z.literal("yes")
}).parse(process.env);
const snapshot = await readSnapshot(process.env.SNAPSHOT_PATH ?? "data/published/current.json");
const container = new ContainerClient(`${config.STORAGE_ACCOUNT_URL}/${config.STORAGE_CONTAINER}`, new DefaultAzureCredential());
const path = `snapshots/${snapshot.snapshotId}.json`;
const blob = container.getBlockBlobClient(path);
const text = JSON.stringify(snapshot);
try {
  await blob.upload(text, Buffer.byteLength(text), {
    conditions: { ifNoneMatch: "*" }, blobHTTPHeaders: { blobContentType: "application/json" }
  });
} catch (error) {
  if (typeof error !== "object" || error === null || !("code" in error) || error.code !== "BlobAlreadyExists") throw error;
  const existing = verifySnapshot(JSON.parse((await blob.downloadToBuffer()).toString("utf8")));
  if (existing.snapshotId !== snapshot.snapshotId) throw new Error("Existing snapshot does not match");
}
console.log(JSON.stringify({ uploaded: path, synthetic: true, snapshotId: snapshot.snapshotId }));
