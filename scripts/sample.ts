import { mkdir, writeFile } from "node:fs/promises";
import { sampleInput } from "../src/domain/sample.js";
await mkdir("data/sample", { recursive: true });
await writeFile("data/sample/input.json", JSON.stringify(sampleInput(), null, 2) + "\n");
console.log("Wrote synthetic input: data/sample/input.json");
