#!/usr/bin/env bash
# Start verity-script-sandbox the way a project Sandbox does, under the pinned gVisor.
#
#   run.sh <seccomp-profile.json>
#
# DOCKER_HOST must name a daemon with the pinned `runsc-project` registration
# (deploy/gvisor-ci.Dockerfile). The container gets exactly the project Sandbox's
# hardening: runsc-project, every capability dropped except the Runner's broker set,
# no-new-privileges, an unprivileged user, and the seccomp profile the Server passes
# (packages/server/src/project-sandbox-seccomp.ts). Inside it the attested helper must
# pass its own startup probe, confine a command, and confine a nested one.
#
# This is what failed in production after the gVisor bump to release-20261123.1: runsc
# began enforcing the container's seccomp profile, Docker's default refused the
# helper's namespace calls, and every agent turn died with "unshare user namespace:
# Operation not permitted". Unit tests cannot see that; only the real runtime can.
set -euo pipefail

profile=${1:?usage: run.sh <seccomp-profile.json>}
repo="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../../.." && pwd)"
# shellcheck source=../../../deploy/gvisor/versions.env
source "$repo/deploy/gvisor/versions.env"

case "$(uname -m)" in
  x86_64) arch=amd64 ;;
  aarch64 | arm64) arch=arm64 ;;
  *) echo "unsupported architecture: $(uname -m)" >&2; exit 1 ;;
esac
prebuilt="$repo/features/verity-sandbox-toolkit/prebuilt"
context="$(mktemp -d)"
tag="verity-script-sandbox-gvisor-probe:$$"
cleanup() {
  docker image rm --force "$tag" >/dev/null 2>&1 || true
  rm -rf "$context"
}
trap cleanup EXIT INT TERM

# The attested artifact the toolkit installs, checked as install.sh checks it.
(cd "$prebuilt" && grep "  linux-$arch/verity-script-sandbox\$" sha256sums.txt | sha256sum --check --strict --quiet)
install -m 0755 "$prebuilt/linux-$arch/verity-script-sandbox" "$context/verity-script-sandbox"
# The Server image's own pinned base (deploy/Dockerfile), unless the caller names another.
base="${VERITY_SCRIPT_SANDBOX_PROBE_BASE:-$(sed -n 's/^FROM \([^ ]*\) AS runtime$/\1/p' "$repo/deploy/Dockerfile")}"
[[ -n $base ]] || { echo 'no runtime base image found in deploy/Dockerfile' >&2; exit 1; }
printf 'FROM %s\nCOPY verity-script-sandbox /usr/local/bin/verity-script-sandbox\n' \
  "$base" >"$context/Dockerfile"
docker build --quiet --tag "$tag" "$context" >/dev/null

# The provisioner's spec for a project Sandbox (provisioner.ts, RUNNER_BROKER_CAPABILITIES).
sandbox=(--rm --runtime runsc-project --network none
  --cap-drop ALL --cap-add CHOWN --cap-add SETUID --cap-add SETGID --cap-add KILL --cap-add SETPCAP
  --security-opt no-new-privileges=true --security-opt "seccomp=$profile"
  --user 1000:1000 --tmpfs /work:rw,exec,uid=1000,gid=1000,mode=0700
  --entrypoint /bin/sh "$tag")

run() {
  local name=$1 script=$2 expected=$3 output
  if ! output="$(docker run "${sandbox[@]}" -c "$script" 2>&1)" || [[ $output != *"$expected"* ]]; then
    printf 'script sandbox under runsc-project failed (%s):\n%s\n' "$name" "$output" >&2
    exit 1
  fi
  printf 'ok: %s\n' "$name"
}

run 'startup probe' 'verity-script-sandbox --probe && echo probe-ok' probe-ok
run 'confined command' '
  echo confined-ok >/work/marker
  verity-script-sandbox --root /work --cwd /work --loading isolated -- /bin/cat /work/marker' confined-ok
# Outside the approved root nothing is mounted: the confined command must not see it.
# /etc/passwd exists, but as the helper's own two-line file, not the image's.
run 'hidden path' '
  verity-script-sandbox --root /work --cwd /work --loading isolated -- /bin/sh -c \
    "test ! -e /home && ! grep -q ^daemon: /etc/passwd && echo hidden-ok"' hidden-ok
# Without an account entry ssh, ssh-keygen and id abort with "No user exists for uid".
run 'account lookup' '
  verity-script-sandbox --root /work --cwd /work --loading isolated -- /bin/sh -c \
    "id -un >/dev/null && test \$(wc -l </etc/passwd) -eq 2 && echo accounts-ok"' accounts-ok
run 'nested sandbox' '
  mkdir -p /work/inner && echo nested-ok >/work/inner/marker && cp /usr/local/bin/verity-script-sandbox /work/vss
  verity-script-sandbox --root /work --cwd /work --loading isolated -- \
    /work/vss --root /work/inner --cwd /work/inner --loading isolated -- /bin/cat /work/inner/marker' nested-ok
echo "verity-script-sandbox runs under $RUNSC_RELEASE (runsc-project) with the project Sandbox profile"
