import { mkdir, readFile, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { deflateSync } from "node:zlib";
import { resolve } from "node:path";
import { z } from "zod";
const config = z.object({
  TEAMS_APP_ID: z.uuid(), BOT_ID: z.uuid(), AGENT_URL: z.url(),
  DEVELOPER_WEBSITE_URL: z.url(), PRIVACY_URL: z.url(), TERMS_URL: z.url()
}).parse(process.env);
for (const url of [config.AGENT_URL, config.DEVELOPER_WEBSITE_URL, config.PRIVACY_URL, config.TERMS_URL]) {
  if (new URL(url).protocol !== "https:") throw new Error("App URLs must use HTTPS");
}
const template = z.record(z.string(), z.unknown()).parse(JSON.parse(await readFile("appPackage/manifest.template.json", "utf8")));
const manifest = {
  ...template, id: config.TEAMS_APP_ID,
  developer: { name: "配管設備保全支援デモ", websiteUrl: config.DEVELOPER_WEBSITE_URL,
    privacyUrl: config.PRIVACY_URL, termsOfUseUrl: config.TERMS_URL },
  copilotAgents: { customEngineAgents: [{ type: "bot", id: config.BOT_ID }] },
  bots: [{ botId: config.BOT_ID, scopes: ["copilot", "personal"], supportsFiles: false,
    isNotificationOnly: false, supportsTargetedMessages: false,
    commandLists: [{ scopes: ["copilot", "personal"], commands: [
      { title: "エリアAの分布", description: "検査状態・外観グレードと母数を確認します" },
      { title: "エリアAの優先候補", description: "デモルールの適用理由と不足情報を確認します" }
    ] }] }],
  validDomains: [new URL(config.AGENT_URL).hostname]
};
function crc32(data: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
  const name = Buffer.from(type), length = Buffer.alloc(4), crc = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  crc.writeUInt32BE(crc32(Buffer.concat([name, data])));
  return Buffer.concat([length, name, data, crc]);
}
function icon(size: number, outline: boolean): Buffer {
  const data = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const pipe = (Math.abs(y - size / 2) < size / 9 && x > size / 5 && x < size * 4 / 5)
        || (Math.abs(x - size * 3 / 4) < size / 9 && y > size / 3 && y < size * 2 / 3);
      const offset = y * (size * 4 + 1) + 1 + x * 4;
      const rgba = pipe ? [255, 255, 255, 255] : outline ? [0, 0, 0, 0] : [20, 93, 160, 255];
      data.set(rgba, offset);
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0); header.writeUInt32BE(size, 4); header[8] = 8; header[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header), chunk("IDAT", deflateSync(data)), chunk("IEND", Buffer.alloc(0))]);
}
const directory = resolve(process.env.APP_PACKAGE_OUTPUT ?? "appPackage/build");
await mkdir(directory, { recursive: true });
await writeFile(`${directory}/manifest.json`, JSON.stringify(manifest, null, 2));
await writeFile(`${directory}/color.png`, icon(192, false));
await writeFile(`${directory}/outline.png`, icon(32, true));
execFileSync("zip", ["-q", "-j", `${directory}/inspection-agent.zip`,
  `${directory}/manifest.json`, `${directory}/color.png`, `${directory}/outline.png`]);
console.log(`Created ${directory}/inspection-agent.zip. Packaging is not tenant validation or publication.`);
