#!/usr/bin/env bash
# The whole CI, on this machine: the same checks as .github/workflows/ci.yml,
# which now only runs once a week (Monday) as a second opinion on a clean machine.
# The checks themselves live in scripts/check.sh: lint, tests, build, the
# scripted eval on both backends and the write-gate check.
#
#   ./scripts/ci-local.sh
#
# On success it records the tree it checked in build/ci-local.passed, and the
# pre-push hook (scripts/hooks/pre-push) lets that exact tree through
# without running everything again.
set -euo pipefail

repo_folder="$(cd "$(dirname "$0")/.." && pwd)"
cd "$repo_folder"
mkdir -p build
rm -f build/ci-local.passed
# Read before the checks run, so a commit made meanwhile is never recorded
# as tested. Untracked files count: they are tested but not pushed.
tested_tree=""
[[ -z "$(git status --porcelain)" ]] && tested_tree="$(git rev-parse 'HEAD^{tree}')"

[[ -d node_modules ]] || npm ci
scripts/check.sh

# Only a clean tree is recorded.
[[ -n "$tested_tree" ]] && echo "$tested_tree" > build/ci-local.passed
echo "Local CI passed."
