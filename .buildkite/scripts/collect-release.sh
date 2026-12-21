#!/usr/bin/env bash
set -Eeuo pipefail
trap 'printf "collector failed at line %s: %s\n" "$LINENO" "$BASH_COMMAND" >&2' ERR
cd "$(dirname "$0")/../.."
source .buildkite/scripts/runner-path.sh
platforms=("$@")
test "${#platforms[@]}" -eq 3
for platform in "${platforms[@]}"; do
  destination="dist/release/candidates/$platform"
  mkdir -p "$destination"
  step="${CANDIDATE_STEP_PREFIX:-candidate}-$platform"
  printf 'collecting platform=%s step=%s destination=%s\n' "$platform" "$step" "$destination"
  buildkite-agent artifact download 'dist/release/artifacts/*' "$destination" --step "$step"
  buildkite-agent artifact download 'dist/release/state/plan.json' "$destination" --step "$step"
  buildkite-agent artifact download 'dist/release/state/verify.json' "$destination" --step "$step"
  find "$destination" -type f -print | sort
done
node .buildkite/scripts/collect-release.mjs "${platforms[@]}"
buildkite-agent artifact upload 'dist/release/collected/*'
