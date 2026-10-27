import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { randomUUID } from "node:crypto";
import { InspectionAgent } from "../src/agent/engine.js";
import { DemoPlanner, FoundryPlanner } from "../src/agent/planner.js";
import { readSnapshot } from "../src/infrastructure/local.js";
import { LocalStateStore } from "../src/infrastructure/state.js";
const snapshot = await readSnapshot(process.env.SNAPSHOT_PATH ?? "data/published/current.json");
const live = process.env.PLANNER_MODE === "foundry";
if (live && (!process.env.FOUNDRY_BASE_URL || !process.env.FOUNDRY_MODEL)) {
  throw new Error("FOUNDRY_BASE_URL and FOUNDRY_MODEL are required");
}
const planner = live ? new FoundryPlanner(process.env.FOUNDRY_BASE_URL!, process.env.FOUNDRY_MODEL!) : new DemoPlanner();
const agent = new InspectionAgent(snapshot, planner, new LocalStateStore("artifacts/state"));
const principal = { tenantId: "local-only", userId: "demo-a", areas: ["A"] };
const conversation = randomUUID();
console.log(live ? "Foundry planner / local synthetic identity" : "OFFLINE deterministic demo planner (not an LLM). Type /exit to quit.");
if (process.argv[2]) {
  console.log(await agent.handle(process.argv.slice(2).join(" "), principal, conversation));
} else {
  const rl = createInterface({ input: stdin, output: stdout });
  try {
    for (;;) {
      const text = await rl.question("> ");
      if (text === "/exit") break;
      console.log(await agent.handle(text, principal, conversation));
    }
  } finally { rl.close(); }
}
