import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, unlink, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { setTimeout } from "node:timers/promises";
import { z } from "zod";

const api = "https://api.fabric.microsoft.com/v1";
const workspaceName = z.string().min(1).parse(process.env.FABRIC_WORKSPACE_NAME);
const itemName = process.env.FABRIC_ITEM_NAME ?? "Pipe Inspection Demo";
const itemSchema = z.object({ id: z.uuid(), displayName: z.string() });
const receiptSchema = z.object({
  workspaceId: z.uuid(), itemName: z.string(), modelId: z.uuid().optional(), reportId: z.uuid().optional(),
  modelDigest: z.string().optional(), pending: z.object({
    kind: z.enum(["model", "report"]), operationId: z.uuid().optional()
  }).optional(),
  lastFailure: z.object({ kind: z.enum(["model", "report"]), operationId: z.uuid(), error: z.string() }).optional()
});
class OperationFailed extends Error {
  constructor(public operationId: string, detail: string) { super(detail); }
}
type Receipt = z.infer<typeof receiptSchema>;
const receiptPath = "artifacts/fabric-publication.json";
await mkdir("artifacts/fabric", { recursive: true });
async function save(receipt: Receipt) {
  await writeFile(receiptPath, JSON.stringify(receipt, null, 2), { mode: 0o600 });
}
async function call(method: string, url: string, body?: unknown) {
  if (!url.startsWith("https://api.fabric.microsoft.com/")) throw new Error("Unapproved Fabric API host");
  const requestId = randomUUID();
  const payloadPath = `artifacts/fabric/${requestId}.payload.json`;
  const args = ["rest", "--method", method, "--resource", "https://api.fabric.microsoft.com",
    "--url", url, "--verbose", "--output", "json"];
  if (body !== undefined) {
    await writeFile(payloadPath, JSON.stringify(body), { mode: 0o600 });
    args.push("--headers", "Content-Type=application/json", "--body", `@${payloadPath}`);
  }
  let response;
  try {
    response = spawnSync("az", args, { encoding: "utf8", maxBuffer: 16 * 1024 * 1024, timeout: 120000 });
  } finally {
    if (body !== undefined) await unlink(payloadPath);
  }
  await writeFile(`artifacts/fabric/${requestId}.response.log`, response.stderr ?? "", { mode: 0o600 });
  if (response.status !== 0) throw new Error(`Fabric request failed: ${response.stderr}`);
  const operationId = response.stderr.match(/x-ms-operation-id[^a-f0-9]+([a-f0-9-]{36})/i)?.[1];
  return { body: response.stdout.trim() ? JSON.parse(response.stdout) as unknown : undefined, operationId };
}
async function finishOperation(operationId: string): Promise<unknown> {
  for (let attempt = 0; attempt < 90; attempt++) {
    const operation = z.object({ status: z.string(), error: z.unknown().optional() })
      .parse((await call("get", `${api}/operations/${operationId}`)).body);
    if (operation.status === "Succeeded") return (await call("get", `${api}/operations/${operationId}/result`)).body;
    if (["Failed", "Cancelled"].includes(operation.status)) {
      throw new OperationFailed(operationId, `Fabric operation ${operation.status}: ${JSON.stringify(operation.error)}`);
    }
    await setTimeout(2000);
  }
  throw new Error(`Operation ${operationId} is still pending. Resume; do not repeat its POST.`);
}
async function items(url: string) {
  const result: z.infer<typeof itemSchema>[] = [];
  let next: string | undefined = url;
  while (next) {
    const page = z.object({ value: z.array(itemSchema), continuationUri: z.string().optional() })
      .parse((await call("get", next)).body);
    result.push(...page.value);
    next = page.continuationUri;
  }
  return result;
}
async function files(directory: string): Promise<string[]> {
  const result: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const path = join(directory, entry.name);
    result.push(...entry.isDirectory() ? await files(path) : [path]);
  }
  return result.sort();
}
async function parts(directory: string) {
  return Promise.all((await files(directory)).map(async (path) => ({
    path: relative(directory, path).replaceAll("\\", "/"),
    payload: (await readFile(path)).toString("base64"), payloadType: "InlineBase64"
  })));
}
const matches = (await items(`${api}/workspaces`)).filter((workspace) => workspace.displayName === workspaceName);
if (matches.length !== 1) throw new Error("Workspace name must resolve to exactly one accessible workspace");
const workspaceId = matches[0]!.id;
const workspace = z.object({ capacityId: z.uuid() }).parse((await call("get", `${api}/workspaces/${workspaceId}`)).body);
if (!workspace.capacityId) throw new Error("A capacity-backed workspace is required");
const capacityResponse = spawnSync("az", ["rest", "--method", "get",
  "--resource", "https://analysis.windows.net/powerbi/api",
  "--url", "https://api.powerbi.com/v1.0/myorg/capacities", "--output", "json"],
{ encoding: "utf8", timeout: 60000 });
if (capacityResponse.status !== 0) throw new Error(`Capacity preflight failed: ${capacityResponse.stderr}`);
const capacities = z.object({ value: z.array(z.object({ id: z.string(), state: z.string() })) })
  .parse(JSON.parse(capacityResponse.stdout));
const capacity = capacities.value.find((entry) => entry.id.toLowerCase() === workspace.capacityId.toLowerCase());
if (!capacity || capacity.state !== "Active") {
  throw new Error(`Workspace capacity is ${capacity?.state ?? "not accessible"}. It will not be resumed automatically because that changes billing.`);
}
let receipt: Receipt;
try {
  receipt = receiptSchema.parse(JSON.parse(await readFile(receiptPath, "utf8")));
  if (receipt.workspaceId !== workspaceId || receipt.itemName !== itemName) throw new Error("Receipt belongs to another publication");
} catch (error) {
  if (typeof error !== "object" || error === null || !("code" in error) || error.code !== "ENOENT") throw error;
  receipt = { workspaceId, itemName };
}
async function completeCreate(kind: "model" | "report", operationId: string): Promise<string> {
  try {
    const result = itemSchema.parse(await finishOperation(operationId));
    receipt.pending = undefined;
    return result.id;
  } catch (error) {
    if (error instanceof OperationFailed) {
      receipt.pending = undefined;
      receipt.lastFailure = { kind, operationId, error: error.message };
      await save(receipt);
    }
    throw error;
  }
}
async function create(kind: "model" | "report", body: unknown): Promise<string> {
  const collection = kind === "model" ? "semanticModels" : "reports";
  if (receipt.pending) {
    if (receipt.pending.kind !== kind) throw new Error("Another create operation needs to be resumed");
    if (!receipt.pending.operationId) throw new Error("Unresolved prior create. Inspect its durable response log before retrying.");
    return completeCreate(kind, receipt.pending.operationId);
  }
  const collision = (await items(`${api}/workspaces/${workspaceId}/${collection}`))
    .some((item) => item.displayName === itemName);
  if (collision) throw new Error("An existing item uses this name. It will not be overwritten.");
  receipt.pending = { kind };
  await save(receipt);
  const response = await call("post", `${api}/workspaces/${workspaceId}/${collection}`, body);
  if (response.operationId) {
    receipt.pending = { kind, operationId: response.operationId };
    await save(receipt);
    return completeCreate(kind, response.operationId);
  }
  const result = itemSchema.parse(response.body);
  receipt.pending = undefined;
  return result.id;
}
const modelParts = await parts("powerbi/Inspection.SemanticModel");
const modelDigest = createHash("sha256").update(JSON.stringify(modelParts)).digest("hex");
if (!receipt.modelId) {
  receipt.modelId = await create("model", { displayName: itemName,
    description: "Synthetic pipe inspection demo only. No existing model is modified.",
    definition: { format: "TMDL", parts: modelParts } });
  receipt.modelDigest = modelDigest;
  await save(receipt);
} else if (receipt.modelDigest !== modelDigest) {
  throw new Error("Local model changed after publication. Review and explicitly update the owned model; no automatic overwrite.");
}
if (!process.argv.includes("--model-only") && !receipt.reportId) {
  const downloaded = await call("post", `${api}/workspaces/${workspaceId}/semanticModels/${receipt.modelId}/getDefinition?format=TMDL`, {});
  const definition = z.object({ definition: z.object({ parts: z.array(z.object({
    path: z.string(), payload: z.string(), payloadType: z.string()
  })) }) }).parse(downloaded.operationId ? await finishOperation(downloaded.operationId) : downloaded.body);
  const inventory = new Map<string, Set<string>>();
  for (const part of definition.definition.parts.filter((part) => part.path.startsWith("definition/tables/"))) {
    const text = Buffer.from(part.payload, "base64").toString("utf8");
    const table = text.match(/^table (.+)$/m)?.[1]?.replace(/^'|'$/g, "");
    if (table) inventory.set(table, new Set([...text.matchAll(/^\t(?:column|measure) ('[^']+'|[^\s=]+)/gm)]
      .map((match) => match[1]!.replace(/^'|'$/g, ""))));
  }
  const reportParts = await parts("powerbi/Inspection.Report");
  function verifyBindings(value: unknown): void {
    if (value === null || typeof value !== "object") return;
    for (const [name, entry] of Object.entries(value)) {
      if (name === "Column" || name === "Measure") {
        const field = z.object({ Expression: z.object({ SourceRef: z.object({ Entity: z.string() }) }),
          Property: z.string() }).parse(entry);
        if (!inventory.get(field.Expression.SourceRef.Entity)?.has(field.Property)) {
          throw new Error(`Published model binding missing: ${field.Expression.SourceRef.Entity}[${field.Property}]`);
        }
      }
      verifyBindings(entry);
    }
  }
  for (const part of reportParts) {
    if (part.path.endsWith(".json")) verifyBindings(JSON.parse(Buffer.from(part.payload, "base64").toString("utf8")));
    if (part.path === "definition.pbir") {
      const pbir = JSON.parse(Buffer.from(part.payload, "base64").toString("utf8")) as Record<string, unknown>;
      pbir.datasetReference = { byConnection: { connectionString: `semanticmodelid=${receipt.modelId}` } };
      part.payload = Buffer.from(JSON.stringify(pbir)).toString("base64");
    }
  }
  receipt.reportId = await create("report", { displayName: itemName,
    description: "Synthetic demo. Viewer access is denied unless explicitly configured.",
    definition: { format: "PBIR", parts: reportParts } });
  await save(receipt);
}
console.log(JSON.stringify({ ...receipt, reportUrl: receipt.reportId
  ? `https://app.powerbi.com/groups/${workspaceId}/reports/${receipt.reportId}` : null }));
