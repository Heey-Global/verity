#!/usr/bin/env bash
set -euo pipefail

write_outputs() {
  printf 'evidence=%s\npreflight=%s\ntopology=%s\n' "$@" >> "${GITHUB_OUTPUT:?}"
}

# Diff the exact PR merge checkout. Dispatches and unexpected checkout shapes
# run all proofs. NUL-delimited paths and --no-renames retain both sides of moves.
if [[ -z "${PR_BASE:-}" || -z "${PR_HEAD:-}" ]] ||
  [[ "$(git rev-parse --verify --quiet HEAD^1)" != "$PR_BASE" ||
     "$(git rev-parse --verify --quiet HEAD^2)" != "$PR_HEAD" ]]; then
  write_outputs true true true
  exit 0
fi

paths="$(mktemp)"
trap 'rm -f -- "$paths"' EXIT
if ! git diff --no-renames --name-only -z "$PR_BASE" HEAD -- > "$paths"; then
  write_outputs true true true
  exit 0
fi

evidence=false
preflight=false
topology=false
while IFS= read -r -d '' path; do
  case "$path" in
    .github/workflows/project-egress-boot.yml|.github/actions/reclaim-runner-disk/*|\
    scripts/probes/project-egress/boot-changed-inputs.sh|\
    scripts/probes/project-egress/boot-download-image.sh|\
    scripts/probes/project-egress/vm-pins.env|scripts/probes/project-egress/boot-vm.py)
      evidence=true
      preflight=true
      topology=true
      ;;
    scripts/probes/project-egress/test_boot_*.py|\
    scripts/probes/project-egress/test_native_candidate.py|\
    scripts/probes/project-egress/test_native_profile.py|\
    scripts/probes/project-egress/test_staging_assessment.py|\
    scripts/probes/project-egress/test_staging_wrapper.py)
      evidence=true
      ;;
    scripts/probes/project-egress/*|deploy/docker-compose.yml|deploy/egress/*|\
    deploy/host/verity-egress-provision|scripts/project-egress-install.py|scripts/project-egress-managed.py|\
    packages/server/src/project-egress-build-host.ts|packages/server/src/project-egress-host-*.ts)
      evidence=true
      topology=true
      ;;
    packages/*/package.json|apps/*/package.json)
      topology=true
      ;;
    packages/mobile/*)
      ;;
    packages/*|agent-seed/*|features/*|\
    deploy/Dockerfile|deploy/gvisor-ci.Dockerfile|deploy/verity-sandbox.Dockerfile|deploy/project-relay.Dockerfile|\
    deploy/buildkit/*|deploy/gvisor/*|.dockerignore|.npmrc|\
    package.json|package-lock.json|tsconfig*.json|scripts/build-project-egress-host.mjs|scripts/build-project-egress-release.mjs)
      topology=true
      ;;
  esac
done < "$paths"
write_outputs "$evidence" "$preflight" "$topology"
