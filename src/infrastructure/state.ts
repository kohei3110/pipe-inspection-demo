import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ContainerClient } from "@azure/storage-blob";
import { z } from "zod";
import { DomainError, scopeSchema, type Principal } from "../domain/schema.js";
import { querySchema } from "../tools/inspection.js";

const stateSchema = z.object({
  scope: scopeSchema, snapshotId: z.string(), expiresAt: z.number(),
  accessKey: z.string().optional(), nextPage: querySchema.optional()
}).strict();
export type ConversationState = z.infer<typeof stateSchema>;
export interface StoredState { value?: ConversationState; etag?: string }
export interface StateStore {
  get(key: string): Promise<StoredState>;
  put(key: string, value: ConversationState, etag?: string): Promise<void>;
}
export function stateKey(principal: Principal, conversationId: string): string {
  return createHash("sha256").update(JSON.stringify([principal.tenantId, principal.userId, conversationId])).digest("hex");
}
function code(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error ? String(error.code) : undefined;
}
export class LocalStateStore implements StateStore {
  constructor(private directory: string) {}
  async get(key: string): Promise<StoredState> {
    try {
      const text = await readFile(join(this.directory, `${key}.json`), "utf8");
      return { value: stateSchema.parse(JSON.parse(text)), etag: createHash("sha256").update(text).digest("hex") };
    } catch (error) {
      if (code(error) === "ENOENT") return {};
      throw error;
    }
  }
  async put(key: string, value: ConversationState, etag?: string): Promise<void> {
    await mkdir(this.directory, { recursive: true });
    const lock = join(this.directory, `${key}.lock`);
    const handle = await open(lock, "wx").catch((error: unknown) => {
      if (code(error) === "EEXIST") throw new DomainError("STATE_CONFLICT", "Another turn is processing");
      throw error;
    });
    try {
      const current = await this.get(key);
      if (current.etag !== etag) throw new DomainError("STATE_CONFLICT", "Conversation changed; retry");
      const temporary = join(this.directory, `${key}.${randomUUID()}.tmp`);
      await writeFile(temporary, JSON.stringify(stateSchema.parse(value)));
      await rename(temporary, join(this.directory, `${key}.json`));
    } finally {
      await handle.close();
      await unlink(lock);
    }
  }
}
export class BlobStateStore implements StateStore {
  constructor(private container: ContainerClient) {}
  async get(key: string): Promise<StoredState> {
    try {
      const response = await this.container.getBlobClient(`state/${key}.json`).download();
      if (!response.readableStreamBody || !response.etag) throw new Error("Incomplete state response");
      const chunks: Buffer[] = [];
      for await (const chunk of response.readableStreamBody) chunks.push(Buffer.from(chunk));
      return { value: stateSchema.parse(JSON.parse(Buffer.concat(chunks).toString("utf8"))), etag: response.etag };
    } catch (error) {
      if (code(error) === "BlobNotFound") return {};
      throw error;
    }
  }
  async put(key: string, value: ConversationState, etag?: string): Promise<void> {
    const text = JSON.stringify(stateSchema.parse(value));
    try {
      await this.container.getBlockBlobClient(`state/${key}.json`).upload(text, Buffer.byteLength(text), {
        conditions: etag ? { ifMatch: etag } : { ifNoneMatch: "*" },
        blobHTTPHeaders: { blobContentType: "application/json" }
      });
    } catch (error) {
      if (["ConditionNotMet", "BlobAlreadyExists"].includes(code(error) ?? "")) {
        throw new DomainError("STATE_CONFLICT", "Conversation changed; retry");
      }
      throw error;
    }
  }
}
