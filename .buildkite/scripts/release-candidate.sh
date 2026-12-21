#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
if [ -n "${CYNA:-}" ] && [ "${CYNA#*/}" != "$CYNA" ]; then
  export PATH="$(dirname "$CYNA"):$PATH"
fi
export PATH="/opt/neucine-release-tools/bun/bin:$HOME/.cargo/bin:/opt/homebrew/bin:$HOME/.bun/bin:$HOME/.cyna/current/bin:$PATH"
for node_bin in "$HOME"/.nvm/versions/node/v22*/bin /opt/neucine-release-tools/node*/bin; do
  if [ -x "$node_bin/npm" ]; then
    export PATH="$node_bin:$PATH"
    break
  fi
done
for tool in node npm bun cargo; do
  command -v "$tool" >/dev/null || { echo "Missing $tool on $HOSTNAME" >&2; exit 1; }
done
platform="${1:?expected macos or linux}"
case "$platform:$(uname -s):$(uname -m)" in
  macos:Darwin:arm64)
    cyna_host="aarch64-apple-darwin"
    ;;
  linux:Linux:x86_64)
    cyna_host="x86_64-unknown-linux-gnu"
    ;;
  *) echo "Wrong runner for $platform" >&2; exit 1 ;;
esac
branch="${BUILDKITE_BRANCH:?Buildkite branch required}"
if [[ "$branch" =~ ^release/v([0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?)$ ]]; then
  version="${BASH_REMATCH[1]}"
elif [ "$branch" = main ]; then
  version="$(buildkite-agent meta-data get release_version)"
else
  echo "Expected release/vX.Y.Z or merged main build" >&2; exit 1
fi
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$ ]] || exit 1
test "$(git rev-parse HEAD)" = "${BUILDKITE_COMMIT:?Buildkite commit required}"
cyna_version="${CYNA_VERSION:-0.10.0}"
expected_cyna_version="${CYNA_EXPECT_VERSION:-$cyna_version}"
cyna_root="$HOME/.cyna/$expected_cyna_version"
if [ "${CYNA_REUSE_CACHE:-0}" != 1 ]; then
  rm -rf "$cyna_root"
fi
if ! installed_cyna="$(cyna version 2>&1)"; then
  installed_cyna=""
fi
if [ "$installed_cyna" != "cyna $expected_cyna_version" ]; then
  cyna_exe="$cyna_root/bin/cyna"
  if [ ! -x "$cyna_exe" ]; then
    cyna_archive="$(mktemp "${TMPDIR:-/tmp}/cyna.XXXXXX")"
    cyna_staging="$(mktemp -d "${TMPDIR:-/tmp}/cyna.XXXXXX")"
    curl --fail --location --retry 2 --silent --show-error \
      "https://downloads.cyna.dev/distributions/$expected_cyna_version/$cyna_host.tar.gz" \
      --output "$cyna_archive"
    mkdir -p "$cyna_root"
    tar -xzf "$cyna_archive" -C "$cyna_staging"
    cp -R "$cyna_staging/$cyna_host/." "$cyna_root/"
    rm -rf "$cyna_staging" "$cyna_archive"
  fi
  export PATH="$cyna_root/bin:$cyna_root/llvm/bin:$PATH"
  installed_cyna="$(cyna version 2>&1)"
fi
if [ "$installed_cyna" != "cyna $expected_cyna_version" ]; then
  echo "Expected Cyna $expected_cyna_version on $HOSTNAME, found $installed_cyna. Prepare the runner before starting the build." >&2
  exit 1
fi
npm ci --ignore-scripts --no-audit --no-fund
npm run format:check
npm ci --prefix packages/vscode-extension --ignore-scripts --no-audit --no-fund
npm test --prefix packages/vscode-extension
node tools/release.mjs plan --version="$version" --preflight-only
if [ "$platform" = linux ]; then
  cyna_prefix="$HOME/.cyna/current"
  if [ -n "${CYNA:-}" ] && [ "${CYNA#*/}" != "$CYNA" ]; then
    cyna_prefix="$(cd "$(dirname "$CYNA")/.." && pwd)"
  fi
  "$cyna_prefix/llvm/bin/clang" --version
  cyna check cyna.release.linux.toml
  npm run build:cyna
fi
node tools/release.mjs plan --version="$version"
node tools/release.mjs verify
buildkite-agent artifact upload 'dist/release/artifacts/*'
buildkite-agent artifact upload 'dist/release/state/*.json'
