import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";

const REQUIRED_PWA_ASSETS = ["manifest.webmanifest", "icon.svg"];

// Cache the complete built site, including fingerprinted fonts, PWA metadata, and the local atlas.
const assets = readdirSync("dist", { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && entry.name !== "sw.js")
  .map((entry) => `${entry.parentPath}/${entry.name}`.slice("dist/".length))
  .sort();
for (const required of REQUIRED_PWA_ASSETS) {
  if (!assets.includes(required)) {
    throw new Error(`Missing required PWA asset in dist/: ${required}`);
  }
}
const hash = createHash("sha256");
for (const path of assets) {
  hash.update(path).update(readFileSync(`dist/${path}`));
}
hash.update(readFileSync("worker.js"));
const version = hash.digest("hex");
writeFileSync(
  "dist/sw.js",
  `const version = "${version}";\nconst assets = ${JSON.stringify(assets)};\n${readFileSync("worker.js", "utf8")}`,
);
