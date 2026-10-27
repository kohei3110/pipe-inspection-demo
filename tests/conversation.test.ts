import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { InspectionAgent, type AuditEntry } from "../src/agent/engine.js";
import { DemoPlanner, type Planner } from "../src/agent/planner.js";
import { MAX_RESPONSE_BYTES, renderResponse } from "../src/agent/response.js";
import { ingest } from "../src/domain/ingestion.js";
import { sampleInput } from "../src/domain/sample.js";
import { type DatasetInput, type Snapshot } from "../src/domain/schema.js";
import { LocalStateStore, stateKey } from "../src/infrastructure/state.js";
import { runQuery } from "../src/tools/inspection.js";

const principal = { tenantId: "local", userId: "alice", areas: ["A"] };
const snapshot = ingest(sampleInput());
function largeSnapshot(): Snapshot {
  const input = sampleInput();
  for (let number = 11; number <= 36; number++) {
    input.points.push({ ...input.points[0]!, id: `A-${number}`, mandatoryDue: null });
  }
  return ingest(input);
}
function documentsInput(): DatasetInput {
  const input = sampleInput();
  const template = input.documents[0]!;
  const event = snapshot.events.find((entry) => entry.pointId === "A-01")!;
  input.events = [];
  input.documents = [];
  for (let number = 1; number <= 12; number++) {
    const id = `DOC-TEST-${String(number).padStart(2, "0")}`;
    input.documents.push({ ...template, id, pointId: "A-01", title: "合成原本".repeat(45) });
    input.events.push({ ...event, id: `EV-${number}`, documentId: id });
  }
  return input;
}

test("Markdown preserves exact results and does not expose a JSON dump", () => {
  const response = renderResponse(runQuery(snapshot, principal, { operation: "distribution", scope: { area: "A" } }));
  assert.match(response, /対象 9箇所 ／ 検査実施 6箇所 ／ 検査率 66\.67%/);
  assert.match(response, /\| G2 \| 2 \| 22\.22% \|/);
  assert.match(response, /\| 未検査 \| 1 \| 11\.11% \|/);
  assert.match(response, /\| 判定不能 \| 1 \|/);
  assert.match(response, /対象外：1箇所/);
  assert.ok(response.includes(snapshot.snapshotId));
  assert.match(response, /2026-10-01/);
  assert.doesNotMatch(response, /```json/);
});

test("more than twenty candidates can be paged without duplicates across restarts", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pipe-paging-"));
  const data = largeSnapshot();
  const seen: string[] = [];
  let calls = 0;
  const planner: Planner = { async plan(...args) { calls++; return new DemoPlanner().plan(args[0], args[1]); } };
  try {
    let response = "";
    for (let page = 0; page < 10; page++) {
      const restarted = new InspectionAgent(data, planner, new LocalStateStore(directory), {}, () => {});
      response = await restarted.handle(page === 0 ? "エリアAの優先候補" : "続きを表示", principal, "same");
      assert.ok(Buffer.byteLength(response) <= MAX_RESPONSE_BYTES);
      assert.match(response, /必須対応 1箇所 ／ 要確認 31箇所/);
      seen.push(...[...response.matchAll(/^\| \d+ \| (A-\d{2}) \|/gm)].map((match) => match[1]!));
      if (response.includes("以上で全件です")) break;
    }
    assert.equal(seen.length, 35);
    assert.equal(new Set(seen).size, 35);
    assert.equal(seen[0], "A-01");
    assert.equal(calls, 1, "Continuations must not call a model or replan the query");
    const agent = new InspectionAgent(data, planner, new LocalStateStore(directory), {}, () => {});
    assert.match(await agent.handle("続き", principal, "same"), /全件表示済み/);
    assert.match(await agent.handle("続きを表示", { ...principal, userId: "bob" }, "same"), /この会話に一覧がありません/);
    assert.match(await agent.handle("続きを表示", principal, "other"), /この会話に一覧がありません/);
  } finally { await rm(directory, { recursive: true }); }
});

test("new questions reset paging and permission, data or expiry changes invalidate old cursors", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pipe-invalid-cursor-"));
  try {
    const state = new LocalStateStore(directory);
    const agent = new InspectionAgent(snapshot, new DemoPlanner(), state, {}, () => {});
    await agent.handle("エリアAの優先候補", principal, "same");
    assert.match(await agent.handle("続きを表示", { ...principal, areas: ["B"] }, "same"), /閲覧権限の変更/);
    const changed = ingest({ ...sampleInput(), asOf: "2026-10-02" });
    assert.match(await new InspectionAgent(changed, new DemoPlanner(), state, {}, () => {})
      .handle("続きを表示", principal, "same"), /データ版/);
    await agent.handle("エリアAの分布", principal, "same");
    assert.match(await agent.handle("次のページ", principal, "same"), /全件表示済み/);
    await agent.handle("エリアAの優先候補", principal, "same");
    const key = stateKey(principal, "same");
    const stored = await state.get(key);
    await state.put(key, { ...stored.value!, expiresAt: 0 }, stored.etag);
    assert.match(await agent.handle("続きを表示", principal, "same"), /有効期限切れ/);
  } finally { await rm(directory, { recursive: true }); }
});

test("evidence is linked, paginated and reduced by the exact UTF-8 byte budget", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pipe-evidence-pages-"));
  try {
    const data = ingest(documentsInput());
    const agent = new InspectionAgent(data, new DemoPlanner(), new LocalStateStore(directory),
      { evidenceBase: `https://evidence.example.invalid/${"long-path".repeat(25)}` }, () => {}, { maxResponseBytes: 2400 });
    const ids: string[] = [];
    for (let index = 0; index < 12; index++) {
      const response = await agent.handle(index === 0 ? "A-01の根拠" : "続きを表示", principal, "same");
      assert.ok(Buffer.byteLength(response, "utf8") <= 2400);
      assert.match(response, /\]\(https:\/\/evidence\.example\.invalid/);
      ids.push(...[...response.matchAll(/^\| (DOC-TEST-\d+) ／/gm)].map((match) => match[1]!));
      if (response.includes("以上で全件")) break;
    }
    assert.equal(ids.length, 12);
    assert.equal(new Set(ids).size, 12);
    const tooBig = new InspectionAgent(data, new DemoPlanner(), new LocalStateStore(directory),
      { evidenceBase: `https://evidence.example.invalid/${"x".repeat(12000)}` }, () => {});
    assert.match(await tooBig.handle("A-01の根拠", principal, "too-big"), /RESPONSE_TOO_LARGE/);
    assert.deepEqual(await new LocalStateStore(directory).get(stateKey(principal, "too-big")), {});
  } finally { await rm(directory, { recursive: true }); }
});

test("untrusted evidence titles cannot inject Markdown or HTML", () => {
  const input = sampleInput();
  input.documents[0]!.title = "[偽リンク](javascript:alert(1)) | <script>bad</script>\n# header";
  const result = runQuery(ingest(input), principal, { operation: "evidence", scope: { pointId: "A-01" } },
    { evidenceBase: "https://evidence.example.invalid" });
  const response = renderResponse(result);
  assert.ok(response.includes("\\[偽リンク\\]"));
  assert.ok(response.includes("\\|"));
  assert.doesNotMatch(response, /<script>/);
  assert.doesNotMatch(response, /\n# header/);
  assert.throws(() => runQuery(snapshot, principal, { operation: "evidence", scope: { pointId: "A-01" } },
    { evidenceBase: "javascript:alert(1)" }));
  assert.throws(() => runQuery(snapshot, principal, { operation: "evidence", scope: { pointId: "A-01" } },
    { evidenceBase: "http://untrusted.invalid" }));
});

test("timeout aborts planning, records failure and never commits a late result", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pipe-timeout-"));
  let receivedSignal: AbortSignal | undefined;
  const audit: AuditEntry[] = [];
  const slow: Planner = { async plan(text, previous, _context, signal) {
    receivedSignal = signal;
    await delay(50);
    return new DemoPlanner().plan(text, previous);
  } };
  try {
    const state = new LocalStateStore(directory);
    const agent = new InspectionAgent(snapshot, slow, state, {}, (entry) => audit.push(entry), { plannerTimeoutMs: 5 });
    const response = await agent.handle("エリアAの分布", principal, "slow");
    assert.match(response, /REQUEST_TIMEOUT/);
    assert.match(response, /同じ質問で再試行/);
    assert.equal(receivedSignal?.aborted, true);
    await delay(60);
    assert.deepEqual(await state.get(stateKey(principal, "slow")), {});
    assert.equal(audit.length, 1);
    assert.equal(audit[0]?.outcome, "REQUEST_TIMEOUT");
  } finally { await rm(directory, { recursive: true }); }
});

test("expired legacy state cannot resume a page and a missing report is explicitly explained", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pipe-legacy-state-"));
  try {
    const state = new LocalStateStore(directory);
    await state.put(stateKey(principal, "legacy"), {
      scope: { area: "A" }, snapshotId: snapshot.snapshotId, expiresAt: Date.now() + 60000
    });
    const agent = new InspectionAgent(snapshot, new DemoPlanner(), state, {}, () => {});
    assert.match(await agent.handle("続きを表示", principal, "legacy"), /対象を指定して再照会/);
    assert.match(await agent.handle("エリアAのレポート", principal, "report"), /設定・公開されていません/);
  } finally { await rm(directory, { recursive: true }); }
});

test("all-authorized-area scope survives a follow-up without broadening access", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pipe-all-scope-"));
  try {
    const agent = new InspectionAgent(snapshot, new DemoPlanner(), new LocalStateStore(directory), {}, () => {});
    assert.match(await agent.handle("全体の分布", principal, "same"), /対象 9箇所/);
    const followup = await agent.handle("前回比較", principal, "same");
    assert.match(followup, /前回検査との比較/);
    assert.doesNotMatch(followup, /B-01/);
    assert.match(await agent.handle("続きを表示", { ...principal, areas: [] }, "same"), /ACCESS_DENIED/);
  } finally { await rm(directory, { recursive: true }); }
});

test("report rendering produces a real Markdown link only for the confirmed snapshot", () => {
  const response = renderResponse(runQuery(snapshot, principal, { operation: "report", scope: { area: "A" } }, {
    reportUrl: "https://app.powerbi.com/groups/synthetic/reports/test-only",
    reportSnapshotId: snapshot.snapshotId
  }));
  assert.match(response, /\[指定条件のPower BIレポートを開く\]\(https:\/\/app\.powerbi\.com/);
  assert.ok(response.includes(snapshot.snapshotId));
  assert.ok(response.includes("Points%2Farea"));
});
