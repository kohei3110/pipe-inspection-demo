import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { createServer } from "node:net";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { ingest } from "../src/domain/ingestion.js";
import { sampleInput } from "../src/domain/sample.js";

const directory = await mkdtemp(join(tmpdir(), "pipe-local-check-"));
const listener = createServer();
listener.listen(0, "127.0.0.1");
await once(listener, "listening");
const address = listener.address();
if (!address || typeof address === "string") throw new Error("Could not allocate a local TCP port");
const port = address.port;
await new Promise<void>((resolve, reject) => listener.close((error) => error ? reject(error) : resolve()));
const snapshot = ingest(sampleInput());
const snapshotPath = join(directory, "snapshot.json");
await writeFile(snapshotPath, JSON.stringify(snapshot));
const env: NodeJS.ProcessEnv = { ...process.env, RUNTIME_MODE: "playground", NODE_ENV: "test", PORT: String(port),
  SNAPSHOT_PATH: snapshotPath, LOCAL_STATE_DIRECTORY: join(directory, "state") };
for (const key of Object.keys(env)) {
  if (/^(?:clientId|clientSecret|tenantId|authType|MicrosoftApp|BOT_|Connections__|ConnectionsMap__)/i.test(key)) {
    delete env[key];
  }
}
const server = spawn(process.execPath, ["dist/src/server.js"], { env, stdio: ["ignore", "pipe", "pipe"] });
const closed = once(server, "close");
let log = "";
server.stdout.on("data", (chunk: Buffer) => { log += chunk.toString(); });
server.stderr.on("data", (chunk: Buffer) => { log += chunk.toString(); });
try {
  let ready = false;
  for (let attempt = 0; attempt < 60; attempt++) {
    if (server.exitCode !== null || server.signalCode !== null) throw new Error(`Local server exited:\n${log}`);
    try {
      const response = await fetch(`http://127.0.0.1:${port}/health/ready`, { signal: AbortSignal.timeout(1000) });
      if (response.ok) { ready = true; break; }
    } catch (error) {
      if (!(error instanceof TypeError) && !(error instanceof DOMException)) throw error;
    }
    await delay(100);
  }
  if (!ready) throw new Error(`Local server did not become ready:\n${log}`);
  const result = await promisify(execFile)(process.execPath, ["--import", "tsx", "scripts/test-channel.ts"], {
    env: { ...env, BOT_ENDPOINT: `http://127.0.0.1:${port}/api/messages` },
    timeout: 60000, maxBuffer: 1024 * 1024
  });
  console.log(result.stdout.trim());
  await mkdir("artifacts/local-verification", { recursive: true });
  await writeFile("artifacts/local-verification/server.log", log);
  const channel: unknown = JSON.parse(await readFile("artifacts/local-verification/channel.json", "utf8"));
  await writeFile("artifacts/local-verification/result.json", JSON.stringify({
    checkedAt: new Date().toISOString(), transport: "Agents SDK / Agents Playground",
    model: "offline-deterministic", synthetic: true, snapshotId: snapshot.snapshotId,
    loopbackOnly: true, channel, cloudPublication: "not performed"
  }, null, 2));
  console.log("Local verification passed; results: artifacts/local-verification/result.json");
} finally {
  if (server.exitCode === null && server.signalCode === null) {
    server.kill("SIGTERM");
    const timer = setTimeout(() => server.kill("SIGKILL"), 5000);
    try { await closed; } finally { clearTimeout(timer); }
  }
  await rm(directory, { recursive: true });
}
