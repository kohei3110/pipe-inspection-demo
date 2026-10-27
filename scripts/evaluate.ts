import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { InspectionAgent } from "../src/agent/engine.js";
import { DemoPlanner, FoundryPlanner } from "../src/agent/planner.js";
import { readSnapshot } from "../src/infrastructure/local.js";
import { LocalStateStore } from "../src/infrastructure/state.js";
import { MAX_RESPONSE_BYTES } from "../src/agent/response.js";
const questions = z.array(z.object({ text: z.string(), expected: z.string() }).strict()).min(50)
  .parse(JSON.parse(await readFile("evals/questions.json", "utf8")));
const snapshot = await readSnapshot("data/published/current.json");
const live = process.env.PLANNER_MODE === "foundry";
if (live && (!process.env.FOUNDRY_BASE_URL || !process.env.FOUNDRY_MODEL)) {
  throw new Error("FOUNDRY_BASE_URL and FOUNDRY_MODEL are required for live evaluation");
}
const planner = live ? new FoundryPlanner(process.env.FOUNDRY_BASE_URL!, process.env.FOUNDRY_MODEL!) : new DemoPlanner();
const directory = await mkdtemp(join(tmpdir(), "pipe-eval-"));
try {
  const agent = new InspectionAgent(snapshot, planner, new LocalStateStore(directory), {}, () => {});
  const principal = { tenantId: "local-only", userId: "eval-a", areas: ["A"] };
  const results = [];
  for (const [index, question] of questions.entries()) {
    const response = await agent.handle(question.text, principal, `eval-${index}`);
    const bytes = Buffer.byteLength(response, "utf8");
    const passed = response.includes(question.expected) && bytes <= MAX_RESPONSE_BYTES;
    results.push({ id: index + 1, text: question.text, passed, bytes,
      ...(passed ? {} : { expected: question.expected, response }) });
  }
  const passed = results.filter((result) => result.passed).length;
  const result = { mode: live ? "foundry" : "offline-deterministic", model: live ? process.env.FOUNDRY_MODEL : null,
    modelRequests: planner instanceof FoundryPlanner ? planner.requests : 0,
    snapshotId: snapshot.snapshotId, count: results.length, passed,
    allPassed: passed === results.length,
    limitations: "Substring regression checks; not expert acceptance, semantic equivalence, or a production accuracy guarantee.",
    results };
  await mkdir("artifacts", { recursive: true });
  await writeFile(`artifacts/evaluation-${live ? "foundry" : "offline"}.json`, JSON.stringify(result, null, 2));
  console.log(JSON.stringify({ mode: result.mode, count: result.count, passed, allPassed: result.allPassed,
    modelRequests: result.modelRequests,
    warning: live ? "Requires expert review before acceptance" : "No live model was used; this is NOT Foundry accuracy." }));
  if (!result.allPassed) process.exitCode = 1;
} finally { await rm(directory, { recursive: true }); }
