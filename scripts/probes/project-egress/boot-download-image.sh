#!/usr/bin/env bash
set -euo pipefail

source scripts/probes/project-egress/vm-pins.env
image="${RUNNER_TEMP:?}/egress-base.img"

verify_image() {
  printf '%s  %s\n' "$EGRESS_VM_SHA256" "$1" | sha256sum --check
}

if [[ -f "$image" ]] && verify_image "$image"; then
  exit 0
fi

rm -f -- "$image"
download="$(mktemp "$image.XXXXXX")"
trap 'rm -f -- "$download"' EXIT
curl --fail --location --retry 3 "$EGRESS_VM_URL" -o "$download"
verify_image "$download"
mv -- "$download" "$image"
