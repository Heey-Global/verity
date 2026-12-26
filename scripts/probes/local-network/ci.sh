#!/usr/bin/env bash
# Disposable GitHub Actions runner only. Never attach to a production Docker daemon.
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true ]] || { echo 'This launcher requires a disposable GitHub Actions runner.' >&2; exit 1; }
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../../.." && pwd)
work=$(mktemp -d "${RUNNER_TEMP:?}/local-network.XXXXXX")
name="verity-local-network-${GITHUB_RUN_ID:?}-${GITHUB_RUN_ATTEMPT:?}"
cleanup() {
  status=$?
  trap - EXIT
  docker rm --force --volumes "$name" >/dev/null 2>&1 || true
  exit "$status"
}
trap cleanup EXIT
cd "$root"

# The guard as built, with the packages the Server image gives it.
mkdir "$work/guard"
npx esbuild packages/server/src/local-network-guard-main.ts --bundle --platform=node --format=esm \
  --outfile="$work/guard/local-network-guard-main.js"
echo '{"type":"module"}' >"$work/guard/package.json"
npx esbuild packages/server/src/local-network-guard-spec.ts --bundle --platform=node --format=esm \
  --outfile="$work/spec.mjs"
node --input-type=module -e "
  const { guardContainerSpec } = await import('file://$work/spec.mjs');
  console.log(JSON.stringify(guardContainerSpec({ image: 'guard:local', dataVolume: 'verity-data', gid: 1000 })));
" >"$work/spec.json"
# Packages are not compiled here, so @verity/store comes from its source.
npx esbuild scripts/probes/local-network/fence-rules.ts --bundle --platform=node --format=esm \
  --alias:@verity/store=./packages/store/src/project-egress.ts \
  --banner:js='import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' \
  --outfile="$work/fence-rules.mjs"
node "$work/fence-rules.mjs" >"$work/fence.nft"
cp scripts/probes/local-network/probe.py "$work/"

export_image() {
  local id
  id=$(docker create "$1" true)
  docker export "$id" -o "$2"
  docker rm "$id" >/dev/null
}
# The nft the Server image ships, from the same stage.
docker build -t "$name-nft" --target nftables -f deploy/Dockerfile .
docker build -t "$name-guard" --build-arg "NFTABLES_IMAGE=$name-nft" -f scripts/probes/local-network/Guard.Dockerfile "$work"
export_image "$name-guard" "$work/guard.tar"
docker build -t "$name-probe" -f scripts/probes/local-network/Probe.Dockerfile "$work"
export_image "$name-probe" "$work/probe.tar"
docker build -t "$name-runtime" -f deploy/gvisor-ci.Dockerfile .
docker build -t "$name-host" --build-arg "RUNTIME_IMAGE=$name-runtime" \
  -f scripts/probes/local-network/Host.Dockerfile "$work"

docker run --privileged --name "$name" --memory 4g --memory-swap 4g --network none \
  --mount "type=bind,src=$work,dst=/probe,readonly" --mount type=volume,dst=/var/lib/docker \
  "$name-host"
