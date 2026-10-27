import type { QueryResponse } from "../tools/inspection.js";

export const MAX_RESPONSE_BYTES = 12000;
export const CHAT_PAGE_SIZE = 5;
const statusLabels: Record<string, string> = {
  graded: "外観評価", uninspected: "未検査", indeterminate: "判定不能",
  no_data: "データなし", excluded: "対象外", unmapped: "未換算", conflict: "検査日・改訂の競合"
};
const comparisonLabels: Record<string, string> = {
  comparable: "比較可能", no_previous: "前回データなし", method_changed: "方法・範囲・基準が異なる",
  equipment_changed: "補修・交換あり", unknown: "情報不足・競合により比較不可"
};
const queueLabels: Record<string, string> = {
  required: "必須対応", needs_review: "要確認", priority: "重点候補", routine: "通常"
};
const reasonLabels: Record<string, string> = {
  KNOWN_EMERGENCY: "既知の緊急対応", MANDATORY_DUE: "必須検査期限到来",
  SEVERE_VISUAL_GRADE: "外観グレードG3以上", COMPARABLE_WORSENING: "比較可能な悪化",
  INSPECTION_OVERDUE: "検査からの経過日数超過", HIGH_IMPORTANCE: "設備重要度が高い"
};
function text(value: unknown): string {
  return String(value ?? "—").replace(/\s+/g, " ").replace(/[\\`*_[\]<>|]/g, "\\$&");
}
function table(headers: string[], rows: string[][]): string {
  return [headers, headers.map(() => "---"), ...rows].map((row) => `| ${row.join(" | ")} |`).join("\n");
}
function missingLabel(value: string): string {
  if (value.startsWith("inspection:")) return statusLabels[value.slice(11)] ?? value;
  return value === "importance" ? "設備重要度" : value === "comparison" ? "比較情報" : value;
}
function link(title: string, url: string): string {
  // URL delimiters must not be interpreted as Markdown supplied by a document title or path.
  return `[${text(title)}](${url.replace(/[()<>\s]/g, (char) => encodeURIComponent(char))})`;
}
export function responsePage(response: QueryResponse) {
  if (response.operation === "comparison" || response.operation === "priority") {
    return { ...response.result, delivered: response.result.items.length };
  }
  if (response.operation === "evidence") {
    return { ...response.result, delivered: response.result.documents.length };
  }
  return undefined;
}
export function renderResponse(response: QueryResponse): string {
  const { metadata } = response;
  const { scope } = metadata;
  const conditions = [
    scope.area ? `エリア ${text(scope.area)}` : `閲覧可能エリア ${metadata.areas.map(text).join("、")}`,
    scope.pointId && `検査箇所 ${text(scope.pointId)}`,
    scope.rack && `ラック ${text(scope.rack)}`, scope.level && `${scope.level}段`
  ].filter(Boolean).join(" ／ ");
  const heading = {
    distribution: "検査状態の分布", comparison: "前回検査との比較",
    priority: "追加検査の優先候補", evidence: "検査の根拠文書", report: "Power BIレポート"
  }[response.operation];
  const sections = [
    "**合成データ専用デモ／実業務の安全判断には使用不可**",
    `## ${heading}`,
    `対象・条件：${conditions}`,
    `基準日：${metadata.asOf} ／ データ公開日：${metadata.publishedAt}`,
    `データ版：\`${metadata.snapshotId}\` ／ 評価ルール：\`${text(metadata.policyVersion)}\``
  ];
  switch (response.operation) {
    case "distribution": {
      const result = response.result;
      sections.push(`**対象 ${result.population}箇所 ／ 検査実施 ${result.inspected}箇所 ／ 検査率 ${
        result.inspectionRate === null ? "算出不可（母数0）" : `${result.inspectionRate}%`}**\n\n対象外：${result.excluded}箇所（母数に含めない）`);
      sections.push(table(["状態・外観グレード", "箇所数", "対象母数に対する割合"], result.groups.map((group) =>
        [text(statusLabels[group.status] ?? group.status), String(group.count),
          group.percentage === null ? "算出不可" : `${group.percentage}%`])));
      sections.push("未検査・判定不能・データなし・未換算・競合は、異常なしを意味しません。");
      break;
    }
    case "comparison":
      sections.push(table(["検査箇所", "最新日", "前回日", "状態", "比較可否", "変化"], response.result.items.map((row) => [
        text(row.pointId), text(row.latestDate), text(row.previousDate),
        text(row.grade === null ? statusLabels[row.status] : `G${row.grade}`),
        text(comparisonLabels[row.comparison]),
        row.change === null ? "比較不可" : row.change > 0 ? `+${row.change}（悪化）`
          : row.change < 0 ? `${row.change}（改善）` : "0（変化なし）"
      ])));
      sections.push("根拠を確認するには、検査箇所を指定して「A-01の根拠」のように質問してください。");
      break;
    case "priority": {
      const { queueCounts } = response.result;
      sections.push(`**必須対応 ${queueCounts.required}箇所 ／ 要確認 ${queueCounts.needs_review}箇所 ／ 重点候補 ${queueCounts.priority}箇所 ／ 通常 ${queueCounts.routine}箇所**（全候補の内訳）`);
      sections.push(table(["順位", "検査箇所", "区分", "適用理由", "不足情報", "評価に使用した値"], response.result.items.map((row) => [
        String(row.rank), text(row.pointId), text(queueLabels[row.queue]),
        text(row.reasons.length ? row.reasons.map((reason) => reasonLabels[reason] ?? reason).join("、") : "該当なし"),
        text(row.missing.length ? row.missing.map(missingLabel).join("、") : "なし"),
        text(`外観${row.inputs.grade === null ? "未確定" : `G${row.inputs.grade}`}／変化${
          row.inputs.change === null ? "比較不可" : row.inputs.change}／重要度${row.inputs.importance ?? "未確認"}／経過${
          row.inputs.elapsedDays === null ? "不明" : `${row.inputs.elapsedDays}日`}${
          row.inputs.mandatoryDue ? `／必須期限${row.inputs.mandatoryDue}` : ""}`)
      ])));
      sections.push("要確認は低リスクを意味しません。通常も安全判定ではありません。根拠は検査箇所を指定して照会できます。");
      break;
    }
    case "evidence":
      if (response.result.documents.length === 0) {
        sections.push("参照可能な承認済みの根拠文書は0件です。根拠不足のため安全とは判断できません。");
      } else {
        sections.push(table(["原本ID・版", "検査日", "ページ", "原本"], response.result.documents.map((doc) =>
          [`${text(doc.id)} ／ 版${doc.version}`, doc.inspectedAt, String(doc.page),
            doc.url ? link(doc.title, doc.url) : `${text(doc.title)}（原本リンク未設定）`])));
      }
      break;
    case "report":
      sections.push(link("指定条件のPower BIレポートを開く", response.result.url),
        "レポートの閲覧権限・RLSはPower BI側でも検証されます。");
      break;
  }
  const page = responsePage(response);
  if (page && page.total > 0) {
    sections.push(`表示：${page.offset + 1}〜${page.offset + page.delivered}件 ／ 全${page.total}件`);
    sections.push(page.hasMore ? "残りの結果は「続きを表示」と入力してください。"
      : "以上で全件です。");
  }
  sections.push("検査事実と優先候補を区別し、最終判断は保全・保安責任者が行ってください。");
  return sections.join("\n\n");
}
