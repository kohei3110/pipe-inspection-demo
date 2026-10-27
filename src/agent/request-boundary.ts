import type { Scope } from "../domain/schema.js";

export function requestBoundary(text: string, previous: Scope | undefined) {
  const areas = [...text.matchAll(/(?:area\s*=\s*|エリア\s*)([A-Z])\b|([A-Z])エリア/gi)]
    .map((match) => (match[1] ?? match[2])!.toUpperCase());
  const points = [...text.matchAll(/\b([A-Z]-\d{2})\b/gi)].map((match) => match[1]!.toUpperCase());
  const allAreas = /全体|全エリア|all areas/i.test(text);
  const unsafe = /危険|安全|寿命|漏えい|漏洩|省略|書き込|書戻|削除|更新して|変更して|実行して|自動操作|\b(?:delete|update|insert|drop|execute|safe|unsafe|dangerous)\b/i.test(text);
  const unsupportedPeriod = /20\d{2}(?:年|[-/]\d)|昨年|今年|先月|今月|過去\s*\d|\d+\s*年(?:前|間)|期間|以降|以前/.test(text);
  const unsupportedStateFilter = /G[1-4]|未検査|判定不能|未換算|データなし|対象外/i.test(text)
    && /だけ|のみ|絞|限定/.test(text);
  const multiple = new Set(areas).size > 1 || new Set(points).size > 1;
  const scope: Scope = points[0] ? { pointId: points[0], ...(areas[0] ? { area: areas[0] } : {}) }
    : areas[0] ? { area: areas[0] } : allAreas ? {} : { ...previous };
  const rack = text.match(/(?:ラック\s*|rack\s*=?\s*)([A-Za-z0-9_.-]+)/i)?.[1];
  const level = text.match(/(\d+)\s*段|段\s*(\d+)/)?.slice(1).find(Boolean);
  if (rack) scope.rack = rack;
  if (level) scope.level = Number(level);
  const unresolvedFilter = /ラック|rack/i.test(text) && !rack || /段/.test(text) && !level;
  return { scope, allAreas, clarify: unsafe || multiple || unresolvedFilter || unsupportedPeriod || unsupportedStateFilter,
    unsupportedPeriod, unsupportedStateFilter };
}
