import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { accessSchema, principalFor, productionSchema } from "../src/infrastructure/config.js";
const user = { tenantId: "00000000-0000-4000-8000-000000000001",
  userId: "00000000-0000-4000-8000-000000000002", upn: "test@example.invalid", areas: ["A"] };
test("production config never supplies fake values or demo identities", () => {
  assert.equal(productionSchema.safeParse({}).success, false);
  assert.equal(accessSchema.safeParse([{ ...user, userId: "playground-a" }]).success, false);
  assert.equal(accessSchema.safeParse([user, user]).success, false);
  assert.equal(accessSchema.safeParse([user, { ...user, userId: "00000000-0000-4000-8000-000000000003" }]).success, false);
  const policy = accessSchema.parse([user]);
  assert.deepEqual(principalFor(policy, user.tenantId, user.userId).areas, ["A"]);
  assert.deepEqual(principalFor(policy, user.tenantId, "unknown").areas, []);
});
test("production cannot start the anonymous playground transport", () => {
  const result = spawnSync(process.execPath, ["--import", "tsx", "src/server.ts"], {
    env: { ...process.env, RUNTIME_MODE: "playground", NODE_ENV: "production" }, encoding: "utf8"
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Playground mode is forbidden in production/);
});
