import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { parse } from "yaml";
import { z } from "zod";
import { readSnapshot } from "../src/infrastructure/local.js";
import { assess } from "../src/domain/analytics.js";
import { priority } from "../src/domain/priority.js";
import { accessSchema } from "../src/infrastructure/config.js";

const placementSchema = z.object({ id: z.string(), region: z.string(), kind: z.string(),
  text: z.string().optional(), field_bindings: z.unknown().optional() });
const contractSchema = z.object({ "Design Brief": z.object({
  generated_by: z.literal("powerbi-report-design"), contract_version: z.literal(1),
  pages: z.array(z.object({ name: z.string(), layout_contract: z.object({
    canvas: z.object({ width: z.number(), height: z.number(), margin: z.number(), gutter: z.number() }),
    grid: z.object({ columns: z.number(), rows: z.number(),
      regions: z.record(z.string(), z.tuple([z.number(), z.number(), z.number(), z.number()])) }),
    placements: z.array(placementSchema),
    space_audit: z.object({ unplaced_regions: z.array(z.string()).length(0) })
  }) }))
}) });
async function output(path: string, value: unknown) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, typeof value === "string" ? value : JSON.stringify(value, null, 2) + "\n");
}
const specIndex = process.argv.indexOf("--spec");
if (specIndex >= 0) {
  const text = await readFile(process.argv[specIndex + 1]!, "utf8");
  const block = text.match(/```yaml\s*\n([\s\S]*?)```/)?.[1];
  if (!block) throw new Error("Canonical YAML design contract not found");
  const parsed: unknown = parse(block);
  contractSchema.parse(parsed);
  await output("powerbi/design.json", parsed);
}
const contract = contractSchema.parse(JSON.parse(await readFile("powerbi/design.json", "utf8")))["Design Brief"];
const snapshot = await readSnapshot(process.env.SNAPSHOT_PATH ?? "data/published/current.json");
const assessments = assess(snapshot);
const labels = { uninspected: "未検査", indeterminate: "判定不能", no_data: "データなし",
  excluded: "対象外", unmapped: "未換算", conflict: "要確認：検査日競合", graded: "外観評価" };
const points = assessments.map((row) => ({
  pointId: row.point.id, pipeId: row.point.pipeId, area: row.point.area, rack: row.point.rack,
  level: row.point.level, x: row.point.x, y: row.point.y, statusLabel: row.grade === null ? labels[row.status] : `G${row.grade}`,
  grade: row.grade, inScope: row.status === "excluded" ? 0 : 1, inspected: row.latest ? 1 : 0,
  latestDate: row.latest?.inspectedAt ?? null, previousDate: row.previous?.inspectedAt ?? null,
  comparison: row.comparison, change: row.change, snapshotId: snapshot.snapshotId, asOf: snapshot.asOf
}));
const candidates = priority(snapshot, assessments).map((row) => ({
  pointId: row.pointId, queue: row.queue, rank: row.rank, score: row.score,
  reasons: row.reasons.join(";"), missing: row.missing.join(";"), ruleVersion: row.ruleVersion
}));
const baseURL = process.env.EVIDENCE_BASE_URL;
if (baseURL && new URL(baseURL).protocol !== "https:") throw new Error("Evidence base must use HTTPS");
const events = snapshot.events.filter((event) => event.approval === "approved").map((event) => ({
  eventId: event.id, pointId: event.pointId, inspectedAt: event.inspectedAt,
  originalGrade: event.originalGrade, method: event.method, documentId: event.documentId,
  documentVersion: event.documentVersion, evidenceUrl: baseURL
    ? `${baseURL}/evidence/${event.pointId}/${event.documentId}/${event.documentVersion}` : null
}));
const policy = process.env.ACCESS_POLICY_JSON ? accessSchema.parse(JSON.parse(process.env.ACCESS_POLICY_JSON)) : [];
const access = policy.flatMap((user) => user.areas.map((area) => ({ upn: user.upn.toLowerCase(), area })));
type Column = { type: "string" | "int64" | "double" | "dateTime"; hidden?: boolean; category?: string };
type Table = { rows: Record<string, unknown>[]; columns: Record<string, Column> };
const string: Column = { type: "string" };
const integer: Column = { type: "int64" };
const date: Column = { type: "dateTime" };
const tables: Record<string, Table> = {
  Points: { rows: points, columns: {
    pointId: string, pipeId: string, area: string, rack: string, level: integer,
    x: { type: "double" }, y: { type: "double" }, statusLabel: string, grade: integer,
    inScope: { type: "int64", hidden: true }, inspected: { type: "int64", hidden: true },
    latestDate: date, previousDate: date, comparison: string, change: integer,
    snapshotId: string, asOf: date
  } },
  Events: { rows: events, columns: {
    eventId: string, pointId: string, inspectedAt: date, originalGrade: string, method: string,
    documentId: string, documentVersion: integer, evidenceUrl: { type: "string", category: "WebUrl" }
  } },
  Priority: { rows: candidates, columns: {
    pointId: string, queue: string, rank: integer, score: integer, reasons: string, missing: string, ruleVersion: string
  } },
  UserAccess: { rows: access, columns: { upn: string, area: string } }
};
const modelRoot = "powerbi/Inspection.SemanticModel";
const reportRoot = "powerbi/Inspection.Report";
const schemaRoot = "https://developer.microsoft.com/json-schemas/fabric/item/report/definition/";
for (const [root, type] of [[modelRoot, "SemanticModel"], [reportRoot, "Report"]]) {
  const hash = createHash("sha256").update(root!).digest("hex").slice(0, 32);
  await output(join(root!, ".platform"), {
    $schema: "https://developer.microsoft.com/json-schemas/fabric/gitIntegration/platformProperties/2.0.0/schema.json",
    metadata: { type, displayName: "配管検査デモ" },
    config: { version: "2.0", logicalId: `${hash.slice(0, 8)}-${hash.slice(8, 12)}-${hash.slice(12, 16)}-${hash.slice(16, 20)}-${hash.slice(20)}` }
  });
}
await output("powerbi/Inspection.pbip", {
  $schema: "https://developer.microsoft.com/json-schemas/fabric/pbip/pbipProperties/1.0.0/schema.json",
  version: "1.0", artifacts: [{ report: { path: "Inspection.Report" } }], settings: { enableAutoRecovery: true }
});
await output(join(modelRoot, "definition.pbism"), {
  $schema: "https://developer.microsoft.com/json-schemas/fabric/item/semanticModel/definitionProperties/1.0.0/schema.json",
  version: "4.2", settings: { qnaEnabled: false }
});
await output(join(modelRoot, "definition/database.tmdl"),
  "database Inspection\n\tcompatibilityLevel: 1702\n\tcompatibilityMode: powerBI\n");
await output(join(modelRoot, "definition/model.tmdl"), [
  "model Model", "\tculture: ja-JP", "\tdefaultPowerBIDataSourceVersion: powerBI_V3",
  "\tsourceQueryCulture: en-US", "\tdiscourageImplicitMeasures", "",
  ...Object.keys(tables).map((name) => `ref table ${name}`), "ref table Dates", "ref role Viewer", ""
].join("\n"));
for (const [name, table] of Object.entries(tables)) {
  const measures = name === "Points" ? [
    "\tmeasure '対象箇所数' = CALCULATE(COUNTROWS('Points'), KEEPFILTERS('Points'[inScope] = 1))",
    "\t\tformatString: #,##0", "",
    "\tmeasure '検査実施数' = CALCULATE(SUM('Points'[inspected]), KEEPFILTERS('Points'[inScope] = 1))",
    "\t\tformatString: #,##0", "",
    "\tmeasure '検査率' = DIVIDE([検査実施数], [対象箇所数])", "\t\tformatString: 0.00%", ""
  ] : [];
  const columns = Object.entries(table.columns).flatMap(([column, options]) => [
    `\tcolumn ${column}`, `\t\tdataType: ${options.type}`, "\t\tsummarizeBy: none",
    `\t\tsourceColumn: ${column}`, ...(options.hidden ? ["\t\tisHidden"] : []),
    ...(options.category ? [`\t\tdataCategory: ${options.category}`] : []),
    ...(options.type === "dateTime" ? ["\t\tformatString: yyyy-MM-dd"] : []), ""
  ]);
  const types = Object.entries(table.columns).map(([column, options]) =>
    `{"${column}", ${options.type === "int64" ? "Int64.Type" : options.type === "double" ? "type number"
      : options.type === "dateTime" ? "type date" : "type text"}}`).join(", ");
  const encoded = Buffer.from(JSON.stringify(table.rows)).toString("base64");
  await output(join(modelRoot, `definition/tables/${name}.tmdl`), [
    `/// Synthetic immutable snapshot ${snapshot.snapshotId}. Never use for real safety decisions.`,
    `table ${name}`, ...(name === "UserAccess" ? ["\tisHidden"] : []), "",
    ...measures, ...columns, `\tpartition ${name} = m`, "\t\tmode: import", "\t\tsource =",
    "\t\t\tlet",
    `\t\t\t\tRows = Json.Document(Binary.FromText("${encoded}", BinaryEncoding.Base64)),`,
    `\t\t\t\tSource = Table.FromRecords(Rows, ${JSON.stringify(Object.keys(table.columns)).replaceAll("[", "{").replaceAll("]", "}")}, MissingField.UseNull),`,
    `\t\t\t\tTyped = Table.TransformColumnTypes(Source, {${types}}, "en-US")`,
    "\t\t\tin", "\t\t\t\tTyped", ""
  ].join("\n"));
}
await output(join(modelRoot, "definition/tables/Dates.tmdl"), [
  "table Dates", "\tdataCategory: Time", "\tcolumn Date", "\t\tdataType: dateTime",
  "\t\tisKey", "\t\tformatString: yyyy-MM-dd", "\t\tsummarizeBy: none", "\t\tsourceColumn: Date",
  "\tpartition Dates = m", "\t\tmode: import", "\t\tsource =",
  `\t\t\tTable.TransformColumnTypes(Table.FromList(List.Dates(#date(2024,1,1), Duration.Days(#date(${snapshot.asOf.replaceAll("-", ",")}) - #date(2024,1,1)) + 1, #duration(1,0,0,0)), Splitter.SplitByNothing(), {"Date"}), {{"Date", type date}})`, ""
].join("\n"));
await output(join(modelRoot, "definition/relationships.tmdl"), [
  "relationship EventsPoints", "\tfromColumn: Events.pointId", "\ttoColumn: Points.pointId", "",
  "relationship PriorityPoints", "\tfromColumn: Priority.pointId", "\ttoColumn: Points.pointId", "",
  "relationship EventsDates", "\tfromColumn: Events.inspectedAt", "\ttoColumn: Dates.Date", ""
].join("\n"));
await output(join(modelRoot, "definition/roles/Viewer.tmdl"), [
  "role Viewer", "\tmodelPermission: read", "",
  "\ttablePermission UserAccess = LOWER('UserAccess'[upn]) = LOWER(USERPRINCIPALNAME())", "",
  "\ttablePermission Points = 'Points'[area] IN SELECTCOLUMNS(FILTER('UserAccess', LOWER('UserAccess'[upn]) = LOWER(USERPRINCIPALNAME())), \"AllowedArea\", 'UserAccess'[area])", ""
].join("\n"));
await output(join(reportRoot, "definition.pbir"), {
  $schema: `${schemaRoot}../definitionProperties/2.0.0/schema.json`.replace("/definition/../", "/"),
  version: "4.0", datasetReference: { byPath: { path: "../Inspection.SemanticModel" } }
});
await output(join(reportRoot, "definition/version.json"), {
  $schema: `${schemaRoot}versionMetadata/1.0.0/schema.json`, version: "2.0.0"
});
await output(join(reportRoot, "definition/report.json"), {
  $schema: `${schemaRoot}report/3.3.0/schema.json`,
  themeCollection: {
    customTheme: { name: "InspectionTheme-01acb3d4.json", type: "RegisteredResources",
      reportVersionAtImport: { visual: "2.9.0", report: "3.3.0", page: "2.1.0" } }
  },
  resourcePackages: [{ name: "RegisteredResources", type: "RegisteredResources",
    items: [{ name: "InspectionTheme-01acb3d4.json", path: "InspectionTheme-01acb3d4.json", type: "CustomTheme" }] }]
});
await output(join(reportRoot, "StaticResources/RegisteredResources/InspectionTheme-01acb3d4.json"), {
  name: "InspectionTheme-01acb3d4.json", dataColors: ["#145DA0", "#A54800", "#6B4C9A", "#007F82", "#4D5966", "#993D4B"],
  foreground: "#172B4D", background: "#F3F6FA", tableAccent: "#145DA0",
  textClasses: { title: { fontFace: "Segoe UI", fontSize: 16, color: "#172B4D" },
    label: { fontFace: "Segoe UI", fontSize: 12, color: "#172B4D" } },
  visualStyles: {
    textbox: { "*": { padding: [{ top: 0, bottom: 0, left: 0, right: 0 }],
      background: [{ show: false }], border: [{ show: false }] } },
    tableEx: { "*": { columnHeaders: [{ autoSizeColumnWidth: true, columnAdjustment: "growToFit" }] } },
    pivotTable: { "*": { columnHeaders: [{ autoSizeColumnWidth: true, columnAdjustment: "growToFit" }] } }
  }
});
const hex = (value: string) => createHash("sha256").update(value).digest("hex").slice(0, 20);
const literal = (value: string) => ({ expr: { Literal: { Value: value } } });
const fieldLabels: Record<string, string> = { pointId: "検査箇所", pipeId: "配管", area: "エリア", rack: "ラック",
  level: "段", statusLabel: "検査状態・外観グレード", snapshotId: "データ版", asOf: "基準日",
  grade: "外観グレード", latestDate: "最新検査日", previousDate: "前回検査日", comparison: "比較可否",
  change: "比較可能な変化", inspectedAt: "検査日", originalGrade: "原グレード", method: "検査方法",
  documentId: "原本ID", documentVersion: "原本版", evidenceUrl: "根拠リンク", queue: "確認区分",
  rank: "順位", reasons: "適用理由", missing: "不足項目", x: "構内X座標", y: "構内Y座標" };
function projection(binding: string, aggregate = false) {
  const match = binding.match(/^(\w+)\[([^\]]+)\]$/);
  if (!match) throw new Error(`Invalid field binding: ${binding}`);
  const table = match[1]!, property = match[2]!;
  const isMeasure = ["対象箇所数", "検査実施数", "検査率"].includes(property);
  const expression = { [isMeasure ? "Measure" : "Column"]: { Expression: { SourceRef: { Entity: table } }, Property: property } };
  return { field: aggregate ? { Aggregation: { Expression: expression, Function: 3 } } : expression,
    queryRef: `${table}.${property}`, nativeQueryRef: property, displayName: fieldLabels[property] ?? property };
}
const pageOrder: string[] = [];
for (const page of contract.pages) {
  const pageId = hex(page.name);
  pageOrder.push(pageId);
  const pagePath = join(reportRoot, "definition/pages", pageId);
  const layout = page.layout_contract;
  await output(join(pagePath, "page.json"), { $schema: `${schemaRoot}page/2.1.0/schema.json`,
    name: pageId, displayName: page.name, displayOption: "FitToPage",
    width: layout.canvas.width, height: layout.canvas.height,
    objects: { background: [{ properties: { color: { solid: { color: literal("'#F3F6FA'") } }, transparency: literal("0D") } }] }
  });
  for (const [index, placement] of layout.placements.entries()) {
    const region = layout.grid.regions[placement.region];
    if (!region) throw new Error(`Unknown layout region: ${placement.region}`);
    const [c1, r1, c2, r2] = region;
    const { margin, gutter, width, height } = layout.canvas;
    const dx = (width - 2 * margin + gutter) / layout.grid.columns;
    const dy = (height - 2 * margin + gutter) / layout.grid.rows;
    const snap = (value: number) => Math.round(value / 8) * 8;
    const objects: Record<string, unknown> = {};
    let query: unknown;
    if (placement.kind === "textbox") {
      objects.general = [{ properties: { paragraphs: [{ textRuns: [
        { value: `${placement.text}\n合成データ専用・安全判定不可`, textStyle: { fontFamily: "Segoe UI", fontSize: "22px", color: "#172B4D" } }
      ] }] } }];
    } else {
      const binding = placement.field_bindings;
      const roles: Record<string, unknown> = {};
      if (typeof binding === "string") roles.Values = { projections: [projection(binding)] };
      else if (Array.isArray(binding)) roles.Values = { projections: z.array(z.string()).parse(binding).map((entry) => projection(entry)) };
      else {
        for (const [role, fields] of Object.entries(z.record(z.string(), z.union([z.string(), z.array(z.string())])).parse(binding))) {
          roles[role] = { projections: (Array.isArray(fields) ? fields : [fields])
            .map((entry) => projection(entry, placement.kind === "scatterChart" && ["X", "Y"].includes(role))) };
        }
      }
      query = { queryState: roles };
      if (placement.kind === "slicer") {
        objects.data = [{ properties: { mode: literal("'Dropdown'") } }];
        objects.header = [{ properties: { show: literal("false") } }];
      }
      if (["tableEx", "pivotTable"].includes(placement.kind)) {
        objects.columnHeaders = [{ properties: { autoSizeColumnWidth: literal("true"),
          columnAdjustment: literal("'growToFit'") } }];
      }
      if (placement.kind === "barChart") {
        objects.dataPoint = [{ properties: { defaultColor: { solid: { color: literal("'#145DA0'") } } } }];
      }
    }
    const visualId = hex(`${page.name}:${placement.id}`);
    await output(join(pagePath, "visuals", visualId, "visual.json"), {
      $schema: `${schemaRoot}visualContainer/2.9.0/schema.json`, name: visualId,
      position: { x: snap(margin + (c1 - 1) * dx), y: snap(margin + (r1 - 1) * dy),
        width: snap((c2 - c1) * dx - gutter), height: snap((r2 - r1) * dy - gutter),
        z: index * 1000, tabOrder: index * 1000 },
      visual: { visualType: placement.kind, ...(query ? { query } : {}), objects,
        visualContainerObjects: { general: [{ properties: {
          altText: literal(`'${placement.text ?? `${page.name}: ${placement.id}。データ版・基準日を確認してください。`}'`)
        } }] } }
    });
  }
}
await output(join(reportRoot, "definition/pages/pages.json"), {
  $schema: `${schemaRoot}pagesMetadata/1.0.0/schema.json`, pageOrder, activePageName: pageOrder[0]
});
await output("powerbi/snapshot.json", { snapshotId: snapshot.snapshotId, asOf: snapshot.asOf,
  synthetic: true, userAccessConfigured: access.length > 0, rendered: false, published: false });
console.log(JSON.stringify({ modelRoot, reportRoot, pages: pageOrder.length, snapshotId: snapshot.snapshotId,
  warning: "Generated only. DAX execution, rendering, RLS users and publication require a live Power BI environment." }));
