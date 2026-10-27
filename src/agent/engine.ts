import { createHash, randomUUID } from "node:crypto";
import { authorize, select } from "../domain/analytics.js";
import { DomainError, type Principal, type Snapshot } from "../domain/schema.js";
import { querySchema, runQuery, type Links, type Query } from "../tools/inspection.js";
import { stateKey, type StateStore } from "../infrastructure/state.js";
import { planSchema, type Planner } from "./planner.js";
import { requestBoundary } from "./request-boundary.js";
import { CHAT_PAGE_SIZE, MAX_RESPONSE_BYTES, renderResponse, responsePage } from "./response.js";

export interface AuditEntry {
  correlationId: string; operation: string; outcome: string; snapshotId: string; elapsedMs: number;
  actorId?: string;
}
interface AgentOptions { plannerTimeoutMs?: number; maxResponseBytes?: number }

async function beforeDeadline<T>(work: (signal: AbortSignal) => Promise<T>, timeoutMs: number): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new DomainError("REQUEST_TIMEOUT", "Model planning timed out"));
          controller.abort();
        }, timeoutMs);
      }),
      work(controller.signal)
    ]);
  } finally { clearTimeout(timer); }
}

export class InspectionAgent {
  constructor(private snapshot: Snapshot, private planner: Planner, private state: StateStore,
    private links: Links = {}, private audit: (entry: AuditEntry) => void = (entry) => console.log(JSON.stringify(entry)),
    private options: AgentOptions = {}) {
    if (!Number.isInteger(options.plannerTimeoutMs ?? 12000) || (options.plannerTimeoutMs ?? 12000) < 1
      || (options.plannerTimeoutMs ?? 12000) > 12000) throw new Error("Planner timeout must be 1..12000ms");
    if (!Number.isInteger(options.maxResponseBytes ?? MAX_RESPONSE_BYTES)
      || (options.maxResponseBytes ?? MAX_RESPONSE_BYTES) < 1024
      || (options.maxResponseBytes ?? MAX_RESPONSE_BYTES) > MAX_RESPONSE_BYTES) {
      throw new Error(`Response budget must be 1024..${MAX_RESPONSE_BYTES} bytes`);
    }
  }
  async handle(text: string, principal: Principal, conversationId: string): Promise<string> {
    const correlationId = randomUUID();
    const started = Date.now();
    const actorId = createHash("sha256").update(JSON.stringify([principal.tenantId, principal.userId])).digest("hex");
    const audit = (entry: AuditEntry) => this.audit({ ...entry, actorId });
    const checkedAnswer = (answer: string) => {
      if (Buffer.byteLength(answer, "utf8") > (this.options.maxResponseBytes ?? MAX_RESPONSE_BYTES)) {
        throw new DomainError("RESPONSE_TOO_LARGE", "Response exceeds the byte budget");
      }
      return answer;
    };
    let operation = "plan";
    try {
      authorize(principal);
      if (!text.trim() || text.length > 2000 || !conversationId) {
        throw new DomainError("INVALID_INPUT", "Question is empty or exceeds 2000 characters");
      }
      const key = stateKey(principal, conversationId);
      const stored = await this.state.get(key);
      const accessKey = createHash("sha256").update(JSON.stringify([...new Set(principal.areas)].sort())).digest("hex");
      const current = stored.value && stored.value.expiresAt > Date.now()
        && stored.value.snapshotId === this.snapshot.snapshotId && stored.value.accessKey === accessKey
        ? stored.value : undefined;
      const continuation = /^(?:続き(?:を(?:表示|見せて|教えて))?|次(?:のページ|へ)?|もっと(?:見る|表示)?|next(?: page)?)[。.!！?？]*$/i.test(text.trim());
      let query: Query;
      if (continuation) {
        operation = "continue";
        if (!current?.nextPage) {
          audit({ correlationId, operation, outcome: "NO_MORE_RESULTS", snapshotId: this.snapshot.snapshotId, elapsedMs: Date.now() - started });
          return checkedAnswer(stored.value && !current
            ? "データ版・閲覧権限の変更または有効期限切れにより、続きは表示できません。対象を指定して再照会してください。"
            : "続きを表示できる結果がありません。全件表示済み、またはこの会話に一覧がありません。対象を指定して照会してください。");
        }
        query = current.nextPage;
      } else {
        const previous = current?.scope;
        const context = { areas: [...new Set(principal.areas)],
          points: this.snapshot.points.filter((point) => principal.areas.includes(point.area)).map((point) => point.id) };
        const boundary = requestBoundary(text, previous);
        const allAreas = boundary.allAreas || Boolean(current && Object.keys(current.scope).length === 0);
        if (!boundary.clarify && (boundary.scope.area || boundary.scope.pointId || allAreas)) {
          select(this.snapshot, principal, boundary.scope);
        }
        const predicted = boundary.clarify ? { operation: "clarify" as const }
          : planSchema.parse(await beforeDeadline((signal) =>
            this.planner.plan(text, previous, context, signal), this.options.plannerTimeoutMs ?? 12000));
        operation = predicted.operation;
        if (predicted.operation === "clarify" || (!boundary.scope.area && !boundary.scope.pointId && !allAreas)
          || (predicted.operation === "evidence" && !boundary.scope.pointId)) {
          audit({ correlationId, operation, outcome: "clarification", snapshotId: this.snapshot.snapshotId, elapsedMs: Date.now() - started });
          const limitation = boundary.unsupportedPeriod
            ? `このデモは基準日 ${this.snapshot.asOf} の固定スナップショットです。指定期間の再集計は未対応です。\n`
            : boundary.unsupportedStateFilter ? "状態・グレードで限定した母数の再集計は、この対話デモでは未対応です。\n" : "";
          const areaList = context.areas.slice(0, 10).join(", ");
          return checkedAnswer(`${limitation}対象と照会内容を指定してください。閲覧可能なエリア: ${areaList}${
            context.areas.length > 10 ? ` ほか${context.areas.length - 10}エリア` : ""}。\n例:「エリアAの分布」「A-01の根拠」「エリアAの優先候補」。\n安全判定・検査省略・設備操作・予測は行いません。`);
        }
        query = querySchema.parse({ operation: predicted.operation, scope: boundary.scope, limit: CHAT_PAGE_SIZE });
      }
      let response = runQuery(this.snapshot, principal, query, this.links);
      let answer = renderResponse(response);
      while (Buffer.byteLength(answer, "utf8") > (this.options.maxResponseBytes ?? MAX_RESPONSE_BYTES)) {
        const page = responsePage(response);
        if (!page || page.delivered <= 1) {
          throw new DomainError("RESPONSE_TOO_LARGE", "Response cannot fit without losing a record");
        }
        query = { ...query, limit: page.delivered - 1 };
        response = runQuery(this.snapshot, principal, query, this.links);
        answer = renderResponse(response);
      }
      const page = responsePage(response);
      const nextPage = page?.hasMore ? { ...query, offset: query.offset + page.delivered, limit: CHAT_PAGE_SIZE } : undefined;
      await this.state.put(key, { scope: query.scope, snapshotId: this.snapshot.snapshotId, accessKey,
        expiresAt: Date.now() + 86400000, ...(nextPage ? { nextPage } : {}) }, stored.etag);
      audit({ correlationId, operation, outcome: "success", snapshotId: this.snapshot.snapshotId, elapsedMs: Date.now() - started });
      return answer;
    } catch (error) {
      const code = error instanceof DomainError ? error.code : "PROCESSING_FAILED";
      audit({ correlationId, operation, outcome: code, snapshotId: this.snapshot.snapshotId, elapsedMs: Date.now() - started });
      const detail = code === "REQUEST_TIMEOUT" ? "モデルの応答が時間内に完了しませんでした。結果は確定していません。同じ質問で再試行してください。"
        : code === "RESPONSE_TOO_LARGE" ? "1件分の結果でも応答サイズ上限を超えました。検査箇所やエリアを絞って再照会してください。"
        : code === "REPORT_NOT_CONFIGURED" ? "Power BIレポートはまだ設定・公開されていません。"
        : code === "REPORT_STALE" ? "回答とレポートのデータ版が一致しません。レポート更新の確認が必要です。"
        : ["ACCESS_DENIED", "NOT_AVAILABLE"].includes(code)
        ? "閲覧可能な対象・条件を確認してください。"
        : "データ・接続・設定を確認して再試行してください。";
      return `照会を完了できませんでした（${code}、照会ID: ${correlationId}）。${detail}\n取得失敗や情報不足は「0件」「異常なし」を意味しません。`;
    }
  }
}
