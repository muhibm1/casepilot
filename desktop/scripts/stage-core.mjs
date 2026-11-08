// Stages what the core needs at run time next to the app: its package.json (the dist files are ES modules)
// and its production node_modules, installed from the core's own lockfile. Everything stays under desktop/.
import { copyFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";

if (!existsSync("../dist/cli.js")) throw new Error("The core is not built. Run `npm run build` in the repository root first.");
rmSync("stage/core", { recursive: true, force: true });
mkdirSync("stage/core", { recursive: true });
for (const f of ["package.json", "package-lock.json"]) copyFileSync(`../${f}`, `stage/core/${f}`);
execFileSync("npm", ["ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"], { cwd: "stage/core", stdio: "inherit" });
