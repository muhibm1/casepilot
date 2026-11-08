// Builds the core in the repository root when its compiled CLI is missing, so `npm start`, `npm run smoke`
// and `npm run dist` work from a fresh checkout. Installs the root dependencies first if they are absent.
import { existsSync } from "node:fs";
import { execFileSync } from "node:child_process";

const root = new URL("../..", import.meta.url).pathname;
const npm = process.platform === "win32" ? "npm.cmd" : "npm";

if (existsSync(`${root}dist/cli.js`)) process.exit(0);
console.log("The core is not built yet; building it in the repository root.");
if (!existsSync(`${root}node_modules/typescript`)) {
  execFileSync(npm, ["ci", "--no-audit", "--no-fund"], { cwd: root, stdio: "inherit" });
}
execFileSync(npm, ["run", "build"], { cwd: root, stdio: "inherit" });
