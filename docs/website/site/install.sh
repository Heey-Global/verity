#!/usr/bin/env bash
# Public one-command Verity bootstrap, served as https://verity.build/install.sh.
set -euo pipefail

IMAGE_REPOSITORY=ghcr.io/heey-global/verity/verity-server
# VARITY_IMAGE_TAG is a temporary compatibility fallback for bootstrap
# automation created before the product spelling was corrected to Verity.
IMAGE_TAG=${VERITY_IMAGE_TAG:-${VARITY_IMAGE_TAG:-latest}}
INSTALL_MISSING=0
PREFLIGHT_ONLY=0
REQUEST_REINSTALL=0
REQUEST_UPDATE=0
# Pins from the upstream cosign_checksums.txt release asset; update together.
COSIGN_VERSION=v3.1.3
COSIGN_SHA256_AMD64=4629c757b7618056f8ddd7e2625ae9fdd94c0372a65049520bc7d9df9efc7f71
COSIGN_SHA256_ARM64=c5d324e091826b0d7a78eb16fef316450b4eb9aaec045611c08ba06f5e73220a

die() {
  printf 'verity-install: %s\n' "$*" >&2
  exit 1
}

valid_image_override() {
  local digest=${1#"$IMAGE_REPOSITORY"@sha256:}
  [ "$1" = "$IMAGE_REPOSITORY@sha256:$digest" ] &&
    [[ "$digest" =~ ^[a-f0-9]{64}$ ]]
}

progress() {
  if [ -t 1 ] && [ -z "${NO_COLOR:-}" ] && [ "${TERM:-}" != dumb ]; then
    printf '\033[38;2;25;200;255mverity-install: [%s/4]\033[0m %s\n' "$1" "$2"
  else
    printf 'verity-install: [%s/4] %s\n' "$1" "$2"
  fi
}

usage() {
  cat <<'EOF'
Usage: install.sh [bootstrap options] [verity-install options]

Bootstrap options:
  --preflight         Check every host prerequisite and exit without changing anything
                      (with --install-missing, install the missing tools first).
  --install-missing   Install missing basic system tools (tar, flock, OpenSSL, curl, jq, and bzip2)
                      with the host package manager. Docker and Compose are never installed automatically.
  -h, --help          Show this help.

All other options are passed to the release-matched verity-install.
EOF
}

installer_args=()
source_image_override=''
bootstrap_recovery_only=0
while [ "$#" -gt 0 ]; do
  case "$1" in
    --preflight) PREFLIGHT_ONLY=1; shift ;;
    --install-missing) INSTALL_MISSING=1; shift ;;
    --reinstall) REQUEST_REINSTALL=1; installer_args+=("$1"); shift ;;
    --update) REQUEST_UPDATE=1; installer_args+=("$1"); shift ;;
    --image)
      [ "$#" -ge 2 ] || die 'option --image needs a value'
      [[ "$2" != --* ]] || die 'option --image needs a value'
      source_image_override="$2"
      [ -n "$source_image_override" ] || die 'option --image needs a value'
      valid_image_override "$source_image_override" ||
        die "--image must be $IMAGE_REPOSITORY@sha256:<64 hex>"
      shift 2
      ;;
    --image=*)
      source_image_override="${1#--image=}"
      [ -n "$source_image_override" ] || die 'option --image needs a value'
      valid_image_override "$source_image_override" ||
        die "--image must be $IMAGE_REPOSITORY@sha256:<64 hex>"
      shift
      ;;
    -h|--help) usage; exit 0 ;;
    *) installer_args+=("$1"); shift ;;
  esac
done

as_root() {
  if [ "$(id -u)" -eq 0 ]; then "$@"; else sudo "$@"; fi
}

preflight_errors=()
missing_system_tools=()

preflight_error() { preflight_errors+=("$1"); }

run_preflight() {
  preflight_errors=()
  missing_system_tools=()

  [ "$(uname -s 2>/dev/null || true)" = Linux ] ||
    preflight_error 'a Linux host is required'
  case "$(uname -m 2>/dev/null || true)" in
    x86_64|amd64) host_architecture=amd64 ;;
    aarch64|arm64) host_architecture=arm64 ;;
    *) preflight_error "amd64 or arm64 is required (found $(uname -m 2>/dev/null || printf unknown))" ;;
  esac

  # curl, jq and bzip2 are what the host runtime service (deploy/host/verity-host-runtime)
  # needs to fetch, unpack and register the pinned gVisor runtimes.
  for tool in tar flock openssl curl jq bzip2; do
    if ! command -v "$tool" >/dev/null 2>&1; then
      missing_system_tools+=("$tool")
      preflight_error "$tool is required"
    fi
  done
  for tool in readlink stat awk grep mktemp sha512sum sha256sum; do
    command -v "$tool" >/dev/null 2>&1 || preflight_error "$tool is required"
  done

  local can_elevate=1
  if [ "$(id -u)" -ne 0 ] && ! command -v sudo >/dev/null 2>&1; then
    preflight_error 'root access is required; install sudo or run this command as root'
    can_elevate=0
  fi

  if ! command -v docker >/dev/null 2>&1; then
    preflight_error 'Docker 25 or newer is required: https://docs.docker.com/engine/install/'
  elif [ "$can_elevate" -eq 1 ]; then
    local docker_server_version docker_server_major
    if ! as_root docker version >/dev/null 2>&1; then
      preflight_error 'cannot reach the root Docker daemon'
    elif ! docker_server_version=$(as_root docker version --format '{{.Server.Version}}' 2>/dev/null); then
      preflight_error 'cannot determine the Docker server version'
    else
      docker_server_major=${docker_server_version%%.*}
      case "$docker_server_major" in
        ''|*[!0-9]*) preflight_error "cannot parse Docker server version: $docker_server_version" ;;
        *) [ "$docker_server_major" -ge 25 ] || preflight_error "Docker 25 or newer is required (found $docker_server_version)" ;;
      esac
      as_root docker compose version >/dev/null 2>&1 ||
        preflight_error 'the Docker Compose v2 plugin is required'
    fi
  fi

  if command -v readlink >/dev/null 2>&1 && command -v stat >/dev/null 2>&1; then
    [ "$(readlink -f /opt 2>/dev/null || true)" = /opt ] ||
      preflight_error '/opt must exist and must not resolve through a symlink'
    [ "$(stat -c '%u' /opt 2>/dev/null || true)" = 0 ] ||
      preflight_error '/opt must be owned by root'
    local opt_mode
    opt_mode=$(printf '%04d' "$(stat -c '%a' /opt 2>/dev/null || printf 777)")
    case "${opt_mode#??}" in
      *[2367]*) preflight_error '/opt must not be writable by group or other users' ;;
    esac
  fi
}

install_system_tools() {
  [ "${#missing_system_tools[@]}" -gt 0 ] || return 0
  local packages=()
  for tool in "${missing_system_tools[@]}"; do
    case "$tool" in
      tar) packages+=(tar) ;;
      flock) packages+=(util-linux) ;;
      openssl) packages+=(openssl) ;;
      curl) packages+=(curl) ;;
      jq) packages+=(jq) ;;
      bzip2) packages+=(bzip2) ;;
    esac
  done

  if command -v apt-get >/dev/null 2>&1; then
    as_root apt-get update
    as_root apt-get install -y "${packages[@]}"
  elif command -v dnf >/dev/null 2>&1; then
    as_root dnf install -y "${packages[@]}"
  elif command -v yum >/dev/null 2>&1; then
    as_root yum install -y "${packages[@]}"
  elif command -v zypper >/dev/null 2>&1; then
    as_root zypper --non-interactive install "${packages[@]}"
  else
    die "cannot install ${missing_system_tools[*]} automatically; no supported package manager was found"
  fi
}

progress 1 'checking host prerequisites'
run_preflight
if [ "$INSTALL_MISSING" -eq 1 ] && [ "${#missing_system_tools[@]}" -gt 0 ]; then
  if [ "$(id -u)" -eq 0 ] || command -v sudo >/dev/null 2>&1; then
    printf 'verity-install: installing missing system tools: %s\n' "${missing_system_tools[*]}"
    install_system_tools
    run_preflight
  fi
fi

if [ "${#preflight_errors[@]}" -gt 0 ]; then
  printf 'verity-install: preflight failed (%d issues):\n' "${#preflight_errors[@]}" >&2
  printf '  - %s\n' "${preflight_errors[@]}" >&2
  if [ "${#missing_system_tools[@]}" -gt 0 ] && [ "$INSTALL_MISSING" -eq 0 ]; then
    printf 'verity-install: re-run with --install-missing to install %s automatically.\n' "${missing_system_tools[*]}" >&2
    # The ready-made command assumes the public bootstrap. It is left out without curl, and
    # when it would silently drop passthrough options or an --image override.
    # A preflight-only run is offered another preflight, not an install.
    if command -v curl >/dev/null 2>&1 && [ "${#installer_args[@]}" -eq 0 ] &&
      [ -z "$source_image_override" ]; then
      printf '  curl -fsSL https://verity.build/install.sh | bash -s --%s --install-missing\n' \
        "$([ "$PREFLIGHT_ONLY" -eq 1 ] && printf ' --preflight')" >&2
    fi
  fi
  exit 1
fi
printf '%s\n' 'verity-install: preflight passed'
[ "$PREFLIGHT_ONLY" -eq 0 ] || exit 0

container_id=''
privileged_root=''
cosign_root=''
cleanup() {
  if [ -n "$cosign_root" ]; then rm -rf -- "$cosign_root"; fi
  if [ -n "$container_id" ]; then run_docker rm -f "$container_id" >/dev/null 2>&1 || true; fi
  if [ -n "$privileged_root" ]; then as_root rm -rf "$privileged_root" >/dev/null 2>&1 || true; fi
}
on_signal() {
  status=$1
  trap - EXIT
  cleanup
  exit "$status"
}
trap cleanup EXIT
trap 'on_signal 129' HUP
trap 'on_signal 130' INT
trap 'on_signal 143' TERM

prepare_cosign() {
  local checksum
  case "$host_architecture" in
    amd64) checksum=$COSIGN_SHA256_AMD64 ;;
    arm64) checksum=$COSIGN_SHA256_ARM64 ;;
    *) die 'unsupported cosign architecture' ;;
  esac
  cosign_root=$(mktemp -d)
  chmod 0700 "$cosign_root"
  printf '%s\n' 'verity-install: downloading pinned signature verifier' >&2
  curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' \
    --connect-timeout 15 --max-time 120 \
    "https://github.com/sigstore/cosign/releases/download/$COSIGN_VERSION/cosign-linux-$host_architecture" \
    --output "$cosign_root/cosign" || die 'could not download cosign; installation stopped'
  printf '%s  %s\n' "$checksum" "$cosign_root/cosign" | sha256sum --check --status \
    || die 'cosign checksum mismatch; installation stopped'
  chmod 0700 "$cosign_root/cosign"
}

verify_server_image() {
  local image=$1
  valid_image_override "$image" || die 'signature verification requires an official Server digest'
  printf 'verity-install: verifying signature for %s\n' "$image" >&2
  TUF_ROOT="$cosign_root/tuf" "$cosign_root/cosign" verify \
    --certificate-oidc-issuer https://token.actions.githubusercontent.com \
    --certificate-identity https://github.com/Heey-Global/verity/.github/workflows/release.yml@refs/heads/main \
    "$image" >/dev/null || die "signature verification failed for $image; installation stopped"
}

prepare_cosign

run_docker() {
  as_root docker "$@"
}

download_image() {
  local image=$1 output pid frame=0 started=$SECONDS elapsed status completed total
  if [ ! -t 1 ] || [ -n "${NO_COLOR:-}" ] || [ "${TERM:-}" = dumb ] || ! command -v setsid >/dev/null 2>&1; then
    progress 3 "downloading $image"
    run_docker pull --quiet "$image" >/dev/null
    return
  fi

  # sudo-rs authenticates per terminal; detaching sudo prevents password prompts
  # and loses the terminal's cached authorization. Keep it in the foreground.
  if [ "$(id -u)" -ne 0 ]; then
    progress 3 "downloading $image"
    run_docker pull "$image"
    return
  fi

  output=$(mktemp)
  setsid docker pull "$image" >"$output" 2>&1 &
  pid=$!
  trap 'kill -TERM -- "-$pid" >/dev/null 2>&1 || true; wait "$pid" >/dev/null 2>&1 || true; rm -f "$output"; exit 129' HUP
  trap 'kill -TERM -- "-$pid" >/dev/null 2>&1 || true; wait "$pid" >/dev/null 2>&1 || true; rm -f "$output"; exit 130' INT
  trap 'kill -TERM -- "-$pid" >/dev/null 2>&1 || true; wait "$pid" >/dev/null 2>&1 || true; rm -f "$output"; exit 143' TERM
  local frames=('⠋' '⠙' '⠹' '⠸' '⠼' '⠴' '⠦' '⠧' '⠇' '⠏')
  while kill -0 "$pid" >/dev/null 2>&1; do
    elapsed=$((SECONDS - started))
    read -r completed total <<<"$(awk '
      {
        id = $1
        sub(/:$/, "", id)
      }
      length(id) == 12 && id !~ /[^a-f0-9]/ {
        seen[id] = 1
        if ($0 ~ /Pull complete|Already exists/) complete[id] = 1
      }
      END {
        for (layer in seen) layers++
        for (layer in complete) done++
        printf "%d %d", done, layers
      }
    ' "$output")"
    printf '\r\033[2K\033[38;2;25;200;255mverity-install: [3/4]\033[0m downloading %s  %s %ds' \
      "$image" "${frames[frame]}" "$elapsed"
    if [ "$total" -gt 0 ]; then printf ' · %d/%d layers' "$completed" "$total"; fi
    frame=$(((frame + 1) % ${#frames[@]}))
    sleep 0.2
  done
  if wait "$pid"; then status=0; else status=$?; fi
  trap - HUP INT TERM
  elapsed=$((SECONDS - started))
  if [ "$status" -ne 0 ]; then
    printf '\r\033[2K\033[38;2;255;53;218mverity-install: [3/4]\033[0m download failed  %ds\n' "$elapsed" >&2
    sed 's/^/  /' "$output" >&2
    rm -f "$output"
    die "could not download $image"
  fi
  printf '\r\033[2K\033[38;2;25;200;255mverity-install: [3/4]\033[0m download complete  %ds\n' "$elapsed"
  rm -f "$output"
}

managed_server_is_unpaired() {
  local name=$1 status image
  image=$(run_docker inspect --format '{{.Config.Image}}' "$name") || return 1
  verify_server_image "$image" || return 1
  # Before the first device is paired, Verity's global bearer gate is disabled
  # and this ordinary protected route answers 200. Once pairing completes it
  # answers 401 without a token. Probe the plain-HTTP backend from inside the
  # Server container so custom host ports and gateway TLS cannot make the result
  # ambiguous. Any other result fails closed into release recovery below.
  status=$(run_docker exec "$name" node -e '
    const http = require("node:http");
    const request = http.get(
      "http://127.0.0.1:8082/server/compat",
      (response) => { response.resume(); process.stdout.write(String(response.statusCode)); },
    );
    request.setTimeout(5000, () => request.destroy());
    request.on("error", () => process.exit(1));
  ' 2>/dev/null) || return 1
  [ "$status" = 200 ]
}

sealed_managed_image() {
  local bootstrap_image=$1
  verify_server_image "$bootstrap_image"
  run_docker run --rm --network none --read-only --cap-drop ALL --user 0:0 \
    --security-opt no-new-privileges=true \
    --mount type=volume,source=verity-managed-deployment,target=/managed,readonly \
    --entrypoint node "$bootstrap_image" -e '
      const { readFileSync } = require("node:fs");
      const value = JSON.parse(readFileSync("/managed/server-deployment.json", "utf8"));
      const image = value?.image;
      if (typeof image !== "string") process.exit(1);
      process.stdout.write(image);
    '
}

progress 2 'resolving the release to install'
managed_names=()
if ! managed_output=$(run_docker ps -a --filter 'name=^/verity-managed-server' --format '{{.Names}}'); then
  die 'could not inspect existing managed Server containers'
fi
while IFS= read -r name; do
  if [[ "$name" == verity-managed-server ]]; then
    managed_names+=("$name")
  elif [[ "$name" =~ ^verity-managed-server-g([1-9][0-9]*)$ ]]; then
    generation=${BASH_REMATCH[1]}
    if [ "${#generation}" -le 10 ] && [ "$generation" -le 2147483647 ]; then
      managed_names+=("$name")
    fi
  fi
done <<<"$managed_output"

duplicate_repair=''
if [ "${#managed_names[@]}" -gt 1 ]; then
  [ "${#managed_names[@]}" -eq 2 ] && [ "$REQUEST_REINSTALL$REQUEST_UPDATE" = 00 ] &&
    [ -z "$source_image_override" ] ||
    die 'the installer cannot change releases while multiple managed Servers exist; check update status and the recovery runbook'
  stopped_bootstrap=0
  for name in "${managed_names[@]}"; do
    state=$(run_docker inspect --format '{{.State.Status}}' "$name") ||
      die 'could not inspect both managed Servers'
    case "$name:$state" in
      verity-managed-server:exited) stopped_bootstrap=1 ;;
      verity-managed-server-g*:running) duplicate_repair="$name" ;;
      *) die 'expected one running generation and one exited bootstrap Server; check update status' ;;
    esac
  done
  [ -n "$duplicate_repair" ] && [ "$stopped_bootstrap" = 1 ] ||
    die 'expected one running generation and one exited bootstrap Server; check update status'
  managed_names=("$duplicate_repair")
fi
if [ "$REQUEST_REINSTALL" = 1 ] && [ "$REQUEST_UPDATE" = 1 ]; then
  die '--update and --reinstall cannot be used together'
fi

if [ -n "$source_image_override" ]; then
  source_image="$source_image_override"
  if [ "${#managed_names[@]}" -eq 1 ] && [ "$REQUEST_REINSTALL" = 0 ]; then
    previous_image=$(run_docker inspect --format '{{.Config.Image}}' "${managed_names[0]}")
    valid_image_override "$previous_image" ||
      die 'the managed Server does not use an official digest-pinned image'
    sealed_image=$(sealed_managed_image "$previous_image") ||
      die 'could not read the sealed managed Server image'
    valid_image_override "$sealed_image" ||
      die 'the sealed deployment does not use an official digest-pinned image'
    if managed_server_is_unpaired "${managed_names[0]}"; then
      # An explicit image may be an intentional downgrade. Keep the observed
      # digest fence so a queued/stale invocation cannot overwrite another
      # install that moved the authority while this one was resolving.
      installer_args+=(--advance-unpaired-from "$sealed_image")
    elif [ "$source_image" != "$sealed_image" ]; then
      die 'a paired installation can only recover its current release; install updates from the Verity app'
    fi
  fi
  printf 'verity-install: using explicitly requested release\n'
elif [ "$REQUEST_REINSTALL" = 1 ]; then
  source_image="$IMAGE_REPOSITORY:$IMAGE_TAG"
  printf 'verity-install: replacing the existing installation with the latest release\n'
elif [ "$REQUEST_UPDATE" = 1 ]; then
  if [ "${#managed_names[@]}" -ne 1 ]; then
    die '--update requires an existing managed Server installation'
  fi
  if ! managed_server_is_unpaired "${managed_names[0]}"; then
    die 'a paired installation updates from the Verity app; use --reinstall to delete it completely'
  fi
  source_image="$IMAGE_REPOSITORY:$IMAGE_TAG"
  printf 'verity-install: updating the unpaired installation to the latest release\n'
elif [ "${#managed_names[@]}" -eq 1 ]; then
  if [ -z "$duplicate_repair" ] && managed_server_is_unpaired "${managed_names[0]}"; then
    previous_image=$(run_docker inspect --format '{{.Config.Image}}' "${managed_names[0]}")
    valid_image_override "$previous_image" ||
      die 'the unpaired managed Server does not use an official digest-pinned image'
    source_image="$IMAGE_REPOSITORY:$IMAGE_TAG"
    installer_args+=(--advance-unpaired-from current)
    printf 'verity-install: setup is not paired yet; using the latest release\n'
  else
    previous_image=$(run_docker inspect --format '{{.Config.Image}}' "${managed_names[0]}")
    valid_image_override "$previous_image" ||
      die 'the managed Server does not use an official digest-pinned image'
    # A failed bootstrap can advance the sealed spec before replacing the old
    # container. The seal remains the deployment authority, so recovering from
    # Config.Image would replay the stale digest and the guarded migration would
    # reject it only after rotating pairing material.
    source_image=$(sealed_managed_image "$previous_image") ||
      die 'could not read the sealed managed Server image'
    valid_image_override "$source_image" ||
      die 'the sealed deployment does not use an official digest-pinned image'
    # The release-matched installer can repair this deployment, but it cannot
    # replace it with a newer release: this bootstrap has deliberately selected
    # the sealed image. Tell current payloads to hide their destructive replace
    # choice. Older payloads safely ignore the environment variable.
    bootstrap_recovery_only=1
    printf 'verity-install: recovering the paired installation from %s\n' "${managed_names[0]}"
  fi
else
  source_image="$IMAGE_REPOSITORY:$IMAGE_TAG"
fi
# Docker redraws every layer independently, which becomes hundreds of repeated
# "Extracting 1B" lines in terminals that do not implement cursor movement.
# Keep one stable line instead and animate it only when stdout is a terminal.
download_image "$source_image"
trap 'on_signal 129' HUP
trap 'on_signal 130' INT
trap 'on_signal 143' TERM

image_digest=$(run_docker image inspect "$source_image" --format '{{range .RepoDigests}}{{println .}}{{end}}' |
  awk -v repository="$IMAGE_REPOSITORY" 'index($0, repository "@sha256:") == 1 { print; exit }')
digest_hex=${image_digest#"$IMAGE_REPOSITORY"@sha256:}
[ "$image_digest" = "$IMAGE_REPOSITORY@sha256:$digest_hex" ] ||
  die "Docker did not resolve $source_image to an official digest"
printf '%s\n' "$digest_hex" | grep -Eq '^[a-f0-9]{64}$' ||
  die "Docker did not resolve $source_image to an official digest"

verify_server_image "$image_digest"


# Never execute a persistent path through sudo. A fresh root-owned directory
# prevents a previous run or another local account from replacing the guarded
# installer between validation and execution. Durable identity lives in
# /etc/verity and Docker volumes, not in this disposable release bundle.
[ "$(readlink -f /opt)" = /opt ] || die '/opt must not resolve through a symlink'
[ "$(stat -c '%u' /opt)" = 0 ] || die '/opt must be owned by root'
opt_mode=$(printf '%04d' "$(stat -c '%a' /opt)")
case "${opt_mode#??}" in
  *[2367]*) die '/opt must not be writable by group or other users' ;;
esac
privileged_root=$(as_root mktemp -d /opt/verity-install.XXXXXX)

container_id=$(run_docker create "$image_digest")
# Releases published before the Verity spelling correction embedded the same
# signed payload at /opt/varity-install. Probe without extracting so recovery
# can select the matching immutable image contract without mixing trees.
payload_root=/opt/verity-install
if ! run_docker cp "$container_id:$payload_root/." - >/dev/null 2>&1; then
  payload_root=/opt/varity-install
fi
# Keep pull/create/copy/remove on the same root-trusted Docker context while root
# extracts the image archive straight into root-owned staging. No user-writable
# tree crosses the privilege boundary.
run_docker cp "$container_id:$payload_root/." - |
  as_root tar -x -C "$privileged_root"
run_docker rm "$container_id" >/dev/null
container_id=''

as_root test -f "$privileged_root/deploy/bin/verity-install" || die 'release image has no installer payload'
as_root test ! -L "$privileged_root/deploy/bin/verity-install" || die 'release installer must not be a symlink'
as_root test -x "$privileged_root/deploy/bin/verity-install" || die 'release installer is not executable'
as_root test -f "$privileged_root/deploy/bin/verity-compose" || die 'release image has no Compose wrapper'
as_root test ! -L "$privileged_root/deploy/bin/verity-compose" || die 'release Compose wrapper must not be a symlink'

if [ -n "$duplicate_repair" ]; then
  selection="$privileged_root/deploy/bin/verity-repair-server-selection"
  as_root test -f "$selection" && as_root test ! -L "$selection" ||
    die 'the installed signed release cannot repair this two-Server layout; check the update status and recovery runbook'
  selected=$(as_root bash "$selection" "$image_digest") ||
    die 'the two-Server layout could not be verified for Repair'
  [ "$selected" = "$duplicate_repair" ] || die 'the active Server changed while preparing Repair'
fi

# A paired recovery deliberately extracts the installer from the sealed release.
# Payloads published before the recovery-only contract still offer an interactive
# destructive replacement, but can only reinstall their own stale image. Refuse
# to enter that prompt; `--reinstall` is parsed above and resolves latest first.
if [ "$bootstrap_recovery_only" = 1 ] && ( : </dev/tty && : >/dev/tty ) 2>/dev/null; then
  as_root grep -q 'VERITY_BOOTSTRAP_RECOVERY_ONLY' \
    "$privileged_root/deploy/bin/verity-install" \
    || die 'the installed release cannot safely offer interactive repair; rerun install.sh with --reinstall to replace it with the latest release'
fi

progress 4 'running the release installer'
if [ "$(id -u)" -eq 0 ]; then
  VERITY_BOOTSTRAP_RECOVERY_ONLY="$bootstrap_recovery_only" \
    "$privileged_root/deploy/bin/verity-install" --image "$image_digest" "${installer_args[@]}"
else
  sudo env VERITY_BOOTSTRAP_RECOVERY_ONLY="$bootstrap_recovery_only" \
    "$privileged_root/deploy/bin/verity-install" --image "$image_digest" "${installer_args[@]}"
fi
