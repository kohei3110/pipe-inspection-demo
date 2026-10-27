import express, { type ErrorRequestHandler } from "express";
import { randomUUID } from "node:crypto";
import { DefaultAzureCredential } from "@azure/identity";
import { ContainerClient } from "@azure/storage-blob";
import { createRemoteJWKSet, errors as joseErrors } from "jose";
import { z } from "zod";
import { InspectionAgent } from "./agent/engine.js";
import { DemoPlanner, FoundryPlanner } from "./agent/planner.js";
import { DomainError, type Principal } from "./domain/schema.js";
import { verifySnapshot } from "./domain/integrity.js";
import { getDocument } from "./tools/inspection.js";
import { readSnapshot } from "./infrastructure/local.js";
import { BlobStateStore, LocalStateStore } from "./infrastructure/state.js";
import { principalFor, productionSchema } from "./infrastructure/config.js";
import { evidencePrincipal } from "./infrastructure/evidence-auth.js";

// Initialize jose's ESM dependencies before the SDK's CommonJS JWT middleware requires them.
const { AgentApplication, CloudAdapter, authorizeJWT, loadAuthConfigFromEnv } =
  await import("@microsoft/agents-hosting");

const local = process.env.RUNTIME_MODE === "playground";
const port = z.coerce.number().int().min(1024).max(65535).parse(process.env.PORT ?? 3978);
if (local && process.env.NODE_ENV === "production") throw new Error("Playground mode is forbidden in production");
if (!local && process.env.RUNTIME_MODE !== "production") {
  throw new Error("Set RUNTIME_MODE to playground (loopback-only) or production (authenticated)");
}
const production = local ? undefined : productionSchema.parse({
  ...process.env,
  EVIDENCE_BASE_URL: process.env.EVIDENCE_BASE_URL
    || (process.env.CONTAINER_APP_HOSTNAME ? `https://${process.env.CONTAINER_APP_HOSTNAME}` : undefined)
});
if (production && production.ACCESS_POLICY_JSON.some((entry) => entry.tenantId !== production.tenantId)) {
  throw new Error("Access policy contains a different tenant");
}
const credential = production ? new DefaultAzureCredential() : undefined;
const container = production && credential
  ? new ContainerClient(`${production.STORAGE_ACCOUNT_URL}/${production.STORAGE_CONTAINER}`, credential) : undefined;
const snapshot = container && production ? verifySnapshot(JSON.parse(
  (await container.getBlobClient(production.SNAPSHOT_BLOB).downloadToBuffer()).toString("utf8")))
  : await readSnapshot(process.env.SNAPSHOT_PATH ?? "data/published/current.json");
const planner = production ? new FoundryPlanner(production.FOUNDRY_BASE_URL, production.FOUNDRY_MODEL) : new DemoPlanner();
const state = container ? new BlobStateStore(container)
  : new LocalStateStore(process.env.LOCAL_STATE_DIRECTORY ?? "artifacts/state");
const agent = new InspectionAgent(snapshot, planner, state, production ? {
  evidenceBase: production.EVIDENCE_BASE_URL,
  ...(production.POWERBI_REPORT_URL ? { reportUrl: production.POWERBI_REPORT_URL } : {}),
  ...(production.POWERBI_SNAPSHOT_ID ? { reportSnapshotId: production.POWERBI_SNAPSHOT_ID } : {})
} : { evidenceBase: `http://127.0.0.1:${port}` });
const auth = loadAuthConfigFromEnv();
if (production) {
  auth.validateIssuer = true;
  for (const settings of auth.connections?.values() ?? []) settings.validateIssuer = true;
}
const adapter = new CloudAdapter(auth, undefined, undefined, { validateServiceUrl: !local });
const application = new AgentApplication({ adapter });
application.onActivity("message", async (context) => {
  const channel = z.object({ tenant: z.object({ id: z.string() }) }).safeParse(context.activity.channelData);
  const userId = context.activity.from?.aadObjectId;
  const principal: Principal = local ? { tenantId: "local-only", userId: "playground-a", areas: ["A"] }
    : production && channel.success && userId
      ? principalFor(production.ACCESS_POLICY_JSON, channel.data.tenant.id, userId)
      : { tenantId: "", userId: "", areas: [] };
  await context.sendActivity(await agent.handle(context.activity.text ?? "", principal,
    context.activity.conversation?.id ?? ""));
});
adapter.onTurnError = async (context, error) => {
  const correlationId = randomUUID();
  console.error(JSON.stringify({ correlationId, operation: "channel", outcome: "CHANNEL_FAILED", type: error.name }));
  await context.sendActivity(`チャネル処理に失敗しました。照会ID: ${correlationId}。再試行してください。`);
};
const app = express();
app.disable("x-powered-by");
app.use(express.json({ limit: "256kb" }));
app.use((_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  next();
});
app.get("/health/live", (_req, res) => { res.json({ status: "ok" }); });
app.get("/health/ready", (_req, res) => { res.json({ status: "ready", synthetic: true, mode: local ? "playground" : "production" }); });
app.post("/api/messages", authorizeJWT(auth), async (req, res, next) => {
  try { await adapter.process(req, res, (context) => application.run(context)); }
  catch (error) { next(error); }
});
const jwks = production ? createRemoteJWKSet(new URL(
  `https://login.microsoftonline.com/${production.tenantId}/discovery/v2.0/keys`)) : undefined;
app.get("/evidence/:point/:document/:version", async (req, res) => {
  try {
    let principal: Principal;
    if (production && jwks) {
      const authorization = req.headers.authorization;
      const easyAuth = production.EVIDENCE_EASYAUTH === "true";
      const token = authorization?.startsWith("Bearer ") ? authorization.slice(7)
        : !authorization && easyAuth ? req.get("x-ms-token-aad-access-token") : undefined;
      if (!token) {
        if (!authorization && easyAuth && !req.get("x-ms-client-principal-id")) {
          res.redirect(302, `/.auth/login/aad?${new URLSearchParams({ post_login_redirect_uri: req.path })}`);
        } else {
          console.error(JSON.stringify({ operation: "evidence-auth", outcome: "DELEGATED_TOKEN_REQUIRED" }));
          res.status(401).json({ error: "A delegated Evidence.Read token is required; check authentication token-store configuration." });
        }
        return;
      }
      principal = await evidencePrincipal(token, jwks, production.tenantId,
        production.EVIDENCE_AUDIENCE, production.ACCESS_POLICY_JSON);
    } else { principal = { tenantId: "local-only", userId: "playground-a", areas: ["A"] }; }
    const doc = getDocument(snapshot, principal, String(req.params.point), String(req.params.document), Number(req.params.version));
    res.type("text/plain").send(`${doc.title}\n版: ${doc.version} / ページ: ${doc.page}\n\n${doc.text}`);
  } catch (error) {
    console.error(JSON.stringify({ operation: "evidence", outcome: "EVIDENCE_NOT_AVAILABLE",
      type: error instanceof Error ? error.name : "unknown" }));
    if (error instanceof DomainError) res.status(404).json({ error: "Not available" });
    else if (error instanceof joseErrors.JOSEError || error instanceof z.ZodError) {
      res.status(401).json({ error: "Invalid authentication or request" });
    } else res.status(500).json({ error: "Evidence retrieval failed" });
  }
});
const errors: ErrorRequestHandler = (error: unknown, _req, res, _next) => {
  console.error(JSON.stringify({ operation: "http", outcome: "REQUEST_FAILED",
    type: error instanceof Error ? error.name : "unknown" }));
  res.status(500).json({ error: "Request failed" });
};
app.use(errors);
const server = app.listen(port, local ? "127.0.0.1" : "0.0.0.0", () =>
  console.log(JSON.stringify({ event: "listening", port, mode: local ? "playground" : "production" })));
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, () => server.close(() => process.exit(0)));
}
