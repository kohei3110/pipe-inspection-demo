import { z } from "zod";
import type { Principal } from "../domain/schema.js";

export const accessSchema = z.array(z.object({
  tenantId: z.uuid(), userId: z.uuid(), upn: z.email(), areas: z.array(z.string().regex(/^[A-Za-z0-9_.-]+$/)).min(1)
}).strict()).superRefine((users, context) => {
  const ids = new Set<string>();
  const upns = new Set<string>();
  for (const user of users) {
    const key = `${user.tenantId}:${user.userId}`;
    if (ids.has(key) || upns.has(user.upn.toLowerCase())) {
      context.addIssue({ code: "custom", message: "Duplicate identity or UPN in access policy" });
    }
    ids.add(key);
    upns.add(user.upn.toLowerCase());
  }
});
export type AccessPolicy = z.infer<typeof accessSchema>;
export function principalFor(policy: AccessPolicy, tenantId: string, userId: string): Principal {
  const user = policy.find((entry) => entry.tenantId === tenantId && entry.userId === userId);
  return { tenantId, userId, areas: user?.areas ?? [] };
}
export const productionSchema = z.object({
  tenantId: z.uuid(),
  clientId: z.uuid(),
  FOUNDRY_BASE_URL: z.url(),
  FOUNDRY_MODEL: z.string().min(1),
  STORAGE_ACCOUNT_URL: z.url().refine((value) => {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname.endsWith(".blob.core.windows.net");
  }),
  STORAGE_CONTAINER: z.string().regex(/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/),
  SNAPSHOT_BLOB: z.string().regex(/^snapshots\/[a-f0-9]{64}\.json$/),
  ACCESS_POLICY_JSON: z.string().transform((value) => accessSchema.parse(JSON.parse(value))),
  EVIDENCE_BASE_URL: z.url().refine((value) => new URL(value).protocol === "https:"),
  EVIDENCE_AUDIENCE: z.string().min(1),
  EVIDENCE_EASYAUTH: z.enum(["true", "false"]).default("false"),
  POWERBI_REPORT_URL: z.url().optional(),
  POWERBI_SNAPSHOT_ID: z.string().regex(/^[a-f0-9]{64}$/).optional()
});
export type ProductionConfig = z.infer<typeof productionSchema>;
