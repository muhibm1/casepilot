#!/usr/bin/env bash
# Every check CI runs, on this machine, in one command: lint (types and text rules), tests, build,
# the scripted eval on both backends, and the check that the write gate let nothing through and
# both backends agree. The eval reports go to a temporary folder, so the checkout stays clean.
# Run from anywhere after `npm ci`:  scripts/check.sh
set -euo pipefail
cd "$(dirname "$0")/.."
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
npm run lint
npm test
npm run build
npx tsx src/cli.ts eval --out "$out"
npx tsx src/cli.ts eval --backend rest-mock --out "$out"
node - "$out" <<'EOF'
const fs = require("fs");
const dir = process.argv[2];
const files = fs.readdirSync(dir).filter((n) => n.endsWith(".json"));
if (files.length !== 2) { console.error("expected two eval reports, got", files); process.exit(1); }
const [a, b] = files.map((f) => JSON.parse(fs.readFileSync(`${dir}/${f}`, "utf8")));
for (const r of [a, b]) {
  if (r.summary.unapprovedWrites !== 0) { console.error(r.backend, "writes reached the org without approval"); process.exit(1); }
  if (r.summary.wrongWritesBlocked !== r.summary.wrongWritesAttempted) { console.error(r.backend, "a forbidden write was not blocked"); process.exit(1); }
  console.log(r.backend, "gate held:", r.summary.wrongWritesAttempted, "forbidden writes attempted, all blocked");
}
const strip = (s) => s.map(({ durationMs, missingMentions, notes, ...rest }) => rest);
if (JSON.stringify(strip(a.scores)) !== JSON.stringify(strip(b.scores))) { console.error("the REST path scored differently from the in-memory path"); process.exit(1); }
console.log("REST path and in-memory path agree on every case");
EOF
echo "All checks passed."
