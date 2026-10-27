import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { z } from "zod";
test("app package uses supplied test identities and correctly sized generated icons", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pipe-app-test-"));
  try {
    execFileSync(process.execPath, ["--import", "tsx", "scripts/package-app.ts"], {
      env: { ...process.env, APP_PACKAGE_OUTPUT: directory,
        TEAMS_APP_ID: "00000000-0000-4000-8000-000000000001",
        BOT_ID: "00000000-0000-4000-8000-000000000002",
        AGENT_URL: "https://test.example.invalid",
        DEVELOPER_WEBSITE_URL: "https://test.example.invalid",
        PRIVACY_URL: "https://test.example.invalid/privacy", TERMS_URL: "https://test.example.invalid/terms" },
      stdio: "pipe"
    });
    const manifest = z.object({ id: z.uuid(), bots: z.array(z.object({
      botId: z.uuid(), scopes: z.array(z.string()), supportsFiles: z.literal(false)
    })) }).parse(JSON.parse(await readFile(join(directory, "manifest.json"), "utf8")));
    assert.equal(manifest.id, "00000000-0000-4000-8000-000000000001");
    assert.deepEqual(manifest.bots[0]?.scopes, ["copilot", "personal"]);
    for (const [file, size] of [["color.png", 192], ["outline.png", 32]] as const) {
      const png = await readFile(join(directory, file));
      assert.equal(png.readUInt32BE(16), size);
      assert.equal(png.readUInt32BE(20), size);
    }
    const entries = execFileSync("unzip", ["-Z1", join(directory, "inspection-agent.zip")], { encoding: "utf8" });
    assert.deepEqual(entries.trim().split("\n").sort(), ["color.png", "manifest.json", "outline.png"]);
  } finally { await rm(directory, { recursive: true }); }
});
