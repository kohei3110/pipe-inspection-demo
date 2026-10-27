import { z } from "zod";

export const idSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/);
export const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => {
    const date = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
  }, "Invalid calendar date");
export const pointSchema = z.object({
  id: idSchema,
  pipeId: idSchema,
  site: idSchema,
  area: idSchema,
  rack: idSchema,
  level: z.number().int().min(1),
  x: z.number().finite().nullable(),
  y: z.number().finite().nullable(),
  importance: z.number().int().min(1).max(3).nullable(),
  inScope: z.boolean(),
  dataMissing: z.boolean(),
  mandatoryDue: dateSchema.nullable(),
  emergency: z.boolean()
}).strict();
export const documentSchema = z.object({
  id: idSchema,
  version: z.number().int().positive(),
  pointId: idSchema,
  title: z.string().min(1).max(200),
  text: z.string().min(1).max(20000),
  page: z.number().int().positive()
}).strict();
export const eventSchema = z.object({
  id: idSchema,
  revision: z.number().int().positive(),
  pointId: idSchema,
  inspectedAt: dateSchema,
  publishedAt: dateSchema,
  approval: z.enum(["approved", "draft", "rejected"]),
  deleted: z.boolean(),
  method: idSchema,
  basis: idSchema,
  coverage: idSchema,
  company: idSchema,
  originalGrade: z.string().min(1).max(40).nullable(),
  outcome: z.enum(["graded", "indeterminate"]),
  documentId: idSchema,
  documentVersion: z.number().int().positive(),
  measurements: z.array(z.object({
    item: idSchema, value: z.number().finite(), unit: idSchema
  }).strict()),
  finding: z.string().max(1000)
}).strict();
export const repairSchema = z.object({
  id: idSchema, pointId: idSchema, date: dateSchema,
  kind: z.enum(["repair", "replacement", "retirement"])
}).strict();
export const policySchema = z.object({
  version: z.literal("demo.v1"),
  approvedFor: z.literal("synthetic-data-only"),
  overdueDays: z.number().int().positive(),
  grades: z.record(idSchema, z.record(z.string(), z.number().int().min(1).max(4)))
}).strict();
export const inputSchema = z.object({
  schemaVersion: z.literal(1),
  datasetId: idSchema,
  asOf: dateSchema,
  publishedAt: dateSchema,
  synthetic: z.literal(true),
  policy: policySchema,
  points: z.array(pointSchema).min(1),
  documents: z.array(documentSchema),
  repairs: z.array(repairSchema),
  events: z.array(z.unknown())
}).strict();
export const snapshotSchema = inputSchema.extend({
  events: z.array(eventSchema),
  snapshotId: z.string().regex(/^[a-f0-9]{64}$/),
  issues: z.array(z.object({
    recordId: z.string(), pointId: idSchema.nullable(), code: z.string(), detail: z.string()
  }).strict())
}).strict();
export type Point = z.infer<typeof pointSchema>;
export type InspectionEvent = z.infer<typeof eventSchema>;
export type DatasetInput = z.infer<typeof inputSchema>;
export type Snapshot = z.infer<typeof snapshotSchema>;
export type Issue = Snapshot["issues"][number];
export type Status = "graded" | "uninspected" | "indeterminate" | "no_data"
  | "excluded" | "unmapped" | "conflict";
export interface Assessment {
  point: Point;
  status: Status;
  grade: number | null;
  latest: InspectionEvent | null;
  previous: InspectionEvent | null;
  comparison: "comparable" | "no_previous" | "method_changed" | "equipment_changed" | "unknown";
  change: number | null;
}
export const scopeSchema = z.object({
  area: idSchema.optional(),
  rack: idSchema.optional(),
  level: z.number().int().positive().optional(),
  pointId: idSchema.optional()
}).strict();
export type Scope = z.infer<typeof scopeSchema>;
export interface Principal { tenantId: string; userId: string; areas: readonly string[] }
export class DomainError extends Error {
  constructor(public code: string, message: string) { super(message); this.name = "DomainError"; }
}
