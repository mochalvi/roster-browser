/**
 * Puts the Antigravity OAuth client into the repository secret AGY_CLIENTS,
 * read from the 9router installed on this computer. The values go straight to
 * `gh` over stdin and are never printed.
 *
 *   node scripts/set-agy-secret.mjs --check   only looks for the client
 *   node scripts/set-agy-secret.mjs           sets the secret
 */
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const REPO = "mochalvi/roster-browser";
const PAIR =
  /clientId:\s*"(1071006060591-[a-z0-9]+\.apps\.googleusercontent\.com)",\s*clientSecret:\s*"([^"]+)"/;

function npmRoot() {
  return execFileSync("npm root -g", { shell: true, encoding: "utf8" }).trim();
}

const root = path.join(npmRoot(), "9router");
let pair = null;
for (const entry of readdirSync(root, {
  recursive: true,
  withFileTypes: true,
})) {
  if (!entry.isFile() || !entry.name.endsWith(".js")) continue;
  pair = readFileSync(path.join(entry.parentPath, entry.name), "utf8").match(
    PAIR,
  );
  if (pair) break;
}
if (!pair) {
  console.error(`No Antigravity client found in ${root}`);
  process.exit(1);
}
console.log("Antigravity client found in 9router.");

if (!process.argv.includes("--check")) {
  const value = JSON.stringify([
    { nama: "consumer", clientId: pair[1], clientSecret: pair[2] },
  ]);
  execFileSync("gh", ["secret", "set", "AGY_CLIENTS", "-R", REPO], {
    input: value,
    stdio: ["pipe", "inherit", "inherit"],
  });
  console.log(`Secret AGY_CLIENTS is set on ${REPO}.`);
}
