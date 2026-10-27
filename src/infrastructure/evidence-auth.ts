import { jwtVerify, type JWTVerifyGetKey } from "jose";
import { z } from "zod";
import { DomainError } from "../domain/schema.js";
import { principalFor, type AccessPolicy } from "./config.js";

export async function evidencePrincipal(token: string, key: JWTVerifyGetKey,
  tenantId: string, audience: string, policy: AccessPolicy) {
  const { payload } = await jwtVerify(token, key, {
    issuer: `https://login.microsoftonline.com/${tenantId}/v2.0`,
    audience,
    algorithms: ["RS256"],
    requiredClaims: ["exp", "iat", "tid", "oid", "scp"]
  });
  const claims = z.object({ tid: z.uuid(), oid: z.uuid(), scp: z.string() }).parse(payload);
  if (claims.tid !== tenantId || !claims.scp.split(" ").includes("Evidence.Read")) {
    throw new DomainError("ACCESS_DENIED", "Not available");
  }
  return principalFor(policy, claims.tid, claims.oid);
}
