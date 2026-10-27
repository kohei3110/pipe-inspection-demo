import { test } from "node:test";
import assert from "node:assert/strict";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { evidencePrincipal } from "../src/infrastructure/evidence-auth.js";
const tenant = "00000000-0000-4000-8000-000000000001";
const userId = "00000000-0000-4000-8000-000000000002";
const audience = "api://synthetic-test-only";
test("evidence tokens require signed delegated scope, correct tenant/audience and expiry", async () => {
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  const jwk = await exportJWK(publicKey);
  const keys = createLocalJWKSet({ keys: [{ ...jwk, kid: "test-only", alg: "RS256" }] });
  const issue = (changes: Record<string, unknown> = {}, aud = audience, expiry = "5m") =>
    new SignJWT({ tid: tenant, oid: userId, scp: "Evidence.Read", ...changes })
      .setProtectedHeader({ alg: "RS256", kid: "test-only" }).setIssuer(`https://login.microsoftonline.com/${tenant}/v2.0`)
      .setAudience(aud).setIssuedAt().setExpirationTime(expiry).sign(privateKey);
  const policy = [{ tenantId: tenant, userId, upn: "test@example.invalid", areas: ["A"] }];
  assert.deepEqual((await evidencePrincipal(await issue(), keys, tenant, audience, policy)).areas, ["A"]);
  await assert.rejects(() => evidencePrincipal("spoofed-header", keys, tenant, audience, policy));
  await assert.rejects(async () => evidencePrincipal(await issue({}, "wrong"), keys, tenant, audience, policy));
  await assert.rejects(async () => evidencePrincipal(await issue({ scp: "other" }), keys, tenant, audience, policy));
  await assert.rejects(async () => evidencePrincipal(await issue({ tid: userId }), keys, tenant, audience, policy));
  await assert.rejects(async () => evidencePrincipal(await issue({}, audience, "-1s"), keys, tenant, audience, policy));
  assert.deepEqual((await evidencePrincipal(await issue(), keys, tenant, audience, [])).areas, []);
});
