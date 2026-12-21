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
  mkdir -p "$destination/dist/release/artifacts" "$destination/dist/release/state"
  for state_file in plan.json verify.json; do
    expected="$destination/dist/release/state/$state_file"
    if [[ ! -f "$expected" ]]; then
      found="$(find "$destination" -type f -name "$state_file" -print -quit)"
      [[ -n "$found" ]] || { printf 'missing downloaded state file: %s\n' "$state_file" >&2; exit 1; }
      cp "$found" "$expected"
    fi
  done
  while IFS= read -r artifact; do
    target="$destination/dist/release/artifacts/$(basename "$artifact")"
    [[ "$artifact" == "$target" ]] || cp "$artifact" "$target"
  done < <(find "$destination" -type f \( -name '*.tgz' -o -name '*.tar.gz' -o -name '*.zip' \) -print)
  find "$destination" -type f -print | sort
done
node .buildkite/scripts/collect-release.mjs "${platforms[@]}"
buildkite-agent artifact upload 'dist/release/collected/*'
