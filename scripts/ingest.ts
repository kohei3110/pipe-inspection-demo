import { readFile } from "node:fs/promises";
import { ingest } from "../src/domain/ingestion.js";
import { publishLocal } from "../src/infrastructure/local.js";
const input = process.argv[2] ?? "data/sample/input.json";
const output = process.argv[3] ?? "data/published";
const snapshot = ingest(JSON.parse(await readFile(input, "utf8")));
await publishLocal(snapshot, output);
console.log(JSON.stringify({ snapshotId: snapshot.snapshotId, issues: snapshot.issues, output }));
if (snapshot.issues.length) process.exitCode = 2;
