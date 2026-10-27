import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, writeFile } from "node:fs/promises";
import { MAX_RESPONSE_BYTES } from "../src/agent/response.js";
const { TestClient }: typeof import("@microsoft/m365agentsplayground-cli") =
  createRequire(import.meta.url)("@microsoft/m365agentsplayground-cli");
const endpoint = process.env.BOT_ENDPOINT ?? "http://127.0.0.1:3978/api/messages";
const client = new TestClient({ botEndpoint: endpoint,
  timeout: 15000, deliveryMode: "expectReplies", disableTelemetry: true });
const transcript: { question: string; response: string; bytes: number }[] = [];
async function ask(question: string): Promise<string> {
  const replies = await client.sendMessage(question);
  assert.equal(replies.length, 1, JSON.stringify(replies));
  const response = replies[0]!.text ?? "";
  const bytes = Buffer.byteLength(response, "utf8");
  assert.ok(bytes > 0 && bytes <= MAX_RESPONSE_BYTES, `Invalid response size: ${bytes}`);
  assert.doesNotMatch(response, /```json/);
  transcript.push({ question, response, bytes });
  return response;
}
await client.start();
try {
  client.newConversation();
  assert.match(await ask("エリアAの分布"), /対象 9箇所.*検査率 66\.67%/);
  assert.match(await ask("前回比較"), /前回検査との比較/);
  assert.match(await ask("続きを表示"), /表示：6〜10件 ／ 全10件/);
  client.newConversation();
  assert.match(await ask("前回比較"), /対象と照会内容/);
  assert.match(await ask("エリアBの分布"), /NOT_AVAILABLE/);
  const first = await ask("エリアAの優先候補");
  assert.match(first, /表示：1〜5件 ／ 全9件/);
  const second = await ask("続きを表示");
  assert.match(second, /表示：6〜9件 ／ 全9件/);
  const ids = [...(first + "\n" + second).matchAll(/^\| \d+ \| (A-\d{2}) \|/gm)].map((match) => match[1]);
  assert.equal(ids.length, 9);
  assert.equal(new Set(ids).size, 9);
  assert.match(await ask("続き"), /全件表示済み/);
  const evidence = await ask("A-01の根拠");
  const url = new URL("/evidence/A-01/DOC-A-01-latest/1", endpoint).href;
  assert.ok(evidence.includes(`](${url})`), evidence);
  const document = await fetch(url);
  assert.equal(document.status, 200);
  assert.match(await document.text(), /SYNTHETIC DATA ONLY/);
  assert.equal((await fetch(new URL("/evidence/B-01/DOC-B-01-latest/1", endpoint))).status, 404);
  assert.match(await ask("A-01は安全ですか"), /安全判定/);
  assert.match(await ask("エリアAのレポート"), /REPORT_NOT_CONFIGURED/);
  await mkdir("artifacts/local-verification", { recursive: true });
  await writeFile("artifacts/local-verification/channel.json", JSON.stringify({
    mode: "local-offline", turns: transcript.length, evidenceAllowed: 200, evidenceDenied: 404,
    maxBytes: Math.max(...transcript.map((entry) => entry.bytes)), transcript
  }, null, 2));
  console.log(`Agents Playground channel: ${transcript.length} turns, paging, clickable evidence and authorization passed.`);
} finally { await client.stop(); }
// Playground 0.2.27 leaves keep-alive handles after stop(); this bounded CLI owns them.
process.exit(0);
