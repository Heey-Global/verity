# Verity Server image — the standalone control-plane an operator installs to run
# Verity on any host (ADR 0003, Phase A). The compiled Fastify server
# (packages/server -> dist) and static browser client on a minimal Node 26 base, plus the `docker` CLI and
# `git` the runtime needs to clone repos and spawn sibling project containers.
# The shared Expo client is exported for the browser and served under /app/.
#
# Multi-stage:
#   builder    -> npm ci (whole monorepo) + tsc -b  => packages/*/dist
#   deps       -> npm ci --omit=dev scoped to @verity/server => pruned node_modules
#   docker-cli -> fetch the pinned static docker client + buildx/compose plugins
#   runtime    -> slim node + git + docker CLI/plugins, non-root, dist + prod node_modules
#
# All base images are tag+digest pinned with Renovate annotations per the repo's
# dependency rule; the docker CLI is pinned to an exact release.

# ---------------------------------------------------------------------------
# Stage 1: builder — compile the TypeScript monorepo.
# ---------------------------------------------------------------------------
# renovate: datasource=docker depName=node
FROM node:26.15.1-bookworm-slim@sha256:91800df00693b328158b9ed5ed77eb28d63afdba500fed37789eed57dc17e214 AS builder-deps

WORKDIR /app

# Copy the manifests first so the dependency layer caches independently of source
# churn. The lockfile + every workspace package.json are needed for `npm ci`.
COPY package.json package-lock.json ./
COPY tsconfig.base.json tsconfig.json ./
COPY packages/events/package.json packages/events/
COPY packages/secret-contracts/package.json packages/secret-contracts/
COPY packages/adapter-claude/package.json packages/adapter-claude/
COPY packages/project-relay/package.json packages/project-relay/
COPY packages/store/package.json packages/store/
COPY packages/vault/package.json packages/vault/
COPY packages/session/package.json packages/session/
COPY packages/server/package.json packages/server/
COPY packages/preview-tunnel/package.json packages/preview-tunnel/
COPY packages/mobile/package.json packages/mobile/
COPY apps/mobile/package.json apps/mobile/

# Full install (incl. dev deps: typescript, etc.) so `tsc -b` can compile.
# --ignore-scripts (audit M1): do NOT run dependency lifecycle scripts during the
# control-plane image build — the component whose job is to contain npm supply-chain
# attacks must not itself execute an arbitrary transitive `postinstall` as root at
# build time. The server's deps (fastify, zod, ws, pglite, kysely) are pure JS/wasm
# and need no build step; `tsc -b` compiles from source below.
#
# The image build never runs the root agent CLIs, but their platform binaries are
# about 800 MB of nearly incompressible data, and every CI build transfers this
# layer from the build cache before it can compile. Removing them in the same
# instruction keeps them out of the layer; a later RUN would not.
RUN npm ci --ignore-scripts \
    && rm -rf node_modules/@openai/codex-linux-* \
        node_modules/@agentclientprotocol/codex-acp/node_modules/@openai/codex-linux-* \
        node_modules/@openai/codex/node_modules/@openai/codex-linux-* \
        node_modules/@anthropic-ai/claude-agent-sdk-linux-*

FROM builder-deps AS builder

# Only the server-reachable packages need compiling; the mobile app is not built
# in the Server image. tsconfig.json references build the server's dep graph
# (events, secret-contracts, adapter-claude, store, session, server) via project references.
COPY packages/events packages/events
COPY packages/secret-contracts packages/secret-contracts
COPY packages/adapter-claude packages/adapter-claude
COPY packages/project-relay packages/project-relay
COPY packages/store packages/store
COPY packages/vault packages/vault
COPY packages/session packages/session
COPY packages/server packages/server
COPY packages/preview-tunnel packages/preview-tunnel

# The sandbox-toolkit feature lives at the repo root, outside the workspaces.
# It ships no runtime import into the server, but a server test type-checks its
# `bin/*.d.mts` declarations via a relative `../../../features/...` path, and
# `tsc -b` compiles test files. Without this the builder's `npm run build` fails
# with TS2307 (module not found) even though the image never runs the toolkit.
COPY features features
COPY scripts/build-project-egress-host.mjs scripts/build-project-egress-host.mjs

# Force project-reference emission even if a persistent BuildKit cache restores
# stale incremental metadata from an older source layer.
RUN npm run build -- --force
RUN node scripts/build-project-egress-host.mjs

# Compile the fixed kernel programs once in the signed release. Loading them is
# still gated by the exact native acceptance profile on the destination host.
FROM builder-deps AS egress-assets
RUN apt-get update \
    && apt-get install -y --no-install-recommends clang linux-libc-dev dpkg-dev \
    && rm -rf /var/lib/apt/lists/*
COPY deploy/egress deploy/egress
COPY deploy/gvisor/versions.env deploy/gvisor/versions.env
RUN mkdir -p /egress-objects \
    && for program in project-egress-deadline project-egress-renew; do \
      clang -O2 -g -target bpf -I/usr/include/$(dpkg-architecture -qDEB_HOST_MULTIARCH) \
        -c "deploy/egress/$program.bpf.c" -o "/egress-objects/$program.bpf.o"; \
    done
COPY --from=builder /app/packages/server/dist/project-egress-host-main.mjs packages/server/dist/project-egress-host-main.mjs
COPY scripts/build-project-egress-release.mjs scripts/build-project-egress-release.mjs
RUN node scripts/build-project-egress-release.mjs /egress-release /egress-objects

# Export only browser assets; Expo dependencies stay out of the runtime image.
FROM builder-deps AS web-builder
COPY packages/events packages/events
COPY packages/secret-contracts packages/secret-contracts
COPY packages/mobile packages/mobile
COPY apps/mobile apps/mobile
RUN CI=1 EXPO_NO_TELEMETRY=1 npm run build:web --workspace @verity/mobile-app -- --max-workers 1

# ---------------------------------------------------------------------------
# Stage 2: deps — production-only node_modules, scoped to the server workspace.
# ---------------------------------------------------------------------------
# A whole-monorepo `--omit=dev` would still hoist apps/mobile's runtime deps
# (Expo / React Native, hundreds of MB) into the root node_modules. Scoping the
# install to @verity/server resolves only the server's transitive tree, so the
# runtime image stays lean. Do not add --include-workspace-root: npm treats every
# workspace as a dependency of the root, so the flag reinstates the whole mobile
# tree (about 230 MB). The root package declares no runtime dependencies.
# renovate: datasource=docker depName=node
FROM node:26.15.1-bookworm-slim@sha256:91800df00693b328158b9ed5ed77eb28d63afdba500fed37789eed57dc17e214 AS deps

WORKDIR /app

COPY package.json package-lock.json ./
COPY packages/events/package.json packages/events/
COPY packages/secret-contracts/package.json packages/secret-contracts/
COPY packages/adapter-claude/package.json packages/adapter-claude/
COPY packages/project-relay/package.json packages/project-relay/
COPY packages/store/package.json packages/store/
COPY packages/vault/package.json packages/vault/
COPY packages/session/package.json packages/session/
COPY packages/server/package.json packages/server/
COPY packages/preview-tunnel/package.json packages/preview-tunnel/
COPY packages/mobile/package.json packages/mobile/
COPY apps/mobile/package.json apps/mobile/

# --ignore-scripts (audit M1): the pruned runtime deps carry no build step either;
# never execute a dependency postinstall as root while assembling the image.
RUN npm ci --omit=dev --ignore-scripts --workspace=@verity/server

# ---------------------------------------------------------------------------
# Stage 3: docker-cli — fetch the pinned static docker client + CLI plugins.
# ---------------------------------------------------------------------------
# The runtime spawns sibling containers by exec'ing the `docker` CLI against the
# mounted host socket (VERITY_DOCKER_BASE_URL=unix:///var/run/docker.sock). Only
# the client binaries (`docker`, `ctr`) from the static bundle and the
# buildx/compose CLI plugins are needed — not dockerd/containerd.
# renovate: datasource=docker depName=node
FROM node:26.15.1-bookworm-slim@sha256:91800df00693b328158b9ed5ed77eb28d63afdba500fed37789eed57dc17e214 AS docker-cli

# The static CLI download version tracks Docker Engine (moby) releases, whose
# GitHub tags are `docker-v<x.y.z>` — the extractVersion strips that prefix and
# (by not matching) filters out the repo's `client/` and `api/` tags.
# renovate: datasource=github-releases depName=moby/moby extractVersion=^docker-v(?<version>.*)$
ARG DOCKER_CLI_VERSION=29.6.1
# Published SHA256 of docker-${DOCKER_CLI_VERSION}.tgz (linux x86_64 static
# stable). Verified at author time; bump alongside DOCKER_CLI_VERSION.
ARG DOCKER_CLI_SHA256=b0df4a43a98d7ecb708acbdb5a34a3416e13b6e39bcbbdf296f51f0f3442b29f
ARG DOCKER_CLI_SHA256_ARM64=917a4bb83565bcacb38c430f08daae8b59db3256331ac23f22394f0542509881
# renovate: datasource=github-releases depName=docker/buildx
ARG DOCKER_BUILDX_VERSION=0.35.0
# Published release digest of buildx-v${DOCKER_BUILDX_VERSION}.linux-amd64.
# Verified at author time; bump alongside DOCKER_BUILDX_VERSION.
ARG DOCKER_BUILDX_SHA256=d41ece72044243b4f58b343441ae37446d9c29a7d6b5e11c61847bbcf8f7dfda
ARG DOCKER_BUILDX_SHA256_ARM64=c4248d6cbc4a619a7e0b4609c11e509ad4ac0b475e1c64817c0ac20c5d90c766
# renovate: datasource=github-releases depName=docker/compose
ARG DOCKER_COMPOSE_VERSION=2.40.3
# Published release digest of docker-compose-linux-x86_64.
# Verified at author time; bump alongside DOCKER_COMPOSE_VERSION.
ARG DOCKER_COMPOSE_SHA256=dba9d98e1ba5bfe11d88c99b9bd32fc4a0624a30fafe68eea34d61a3e42fd372
ARG DOCKER_COMPOSE_SHA256_ARM64=d26373b19e89160546d15407516cc59f453030d9bc5b43ba7faf16f7b4980137
ARG COSIGN_VERSION=3.1.3
ARG COSIGN_SHA256=4629c757b7618056f8ddd7e2625ae9fdd94c0372a65049520bc7d9df9efc7f71
ARG COSIGN_SHA256_ARM64=c5d324e091826b0d7a78eb16fef316450b4eb9aaec045611c08ba06f5e73220a
ARG TARGETARCH

# `--retry-all-errors` rather than `--retry-connrefused`: plain `--retry` covers
# timeouts, 5xx and (with that flag) a refused connection, and none of those is what
# breaks here. A connection dropped mid-transfer exits 56, which curl treats as final
# — "Connection died, tried 5 times before giving up" is its internal connection
# reuse retry, and all five attempts are spent inside a second. That killed the
# self-update job's build twice in a row on the ~60 MB compose binary, downloaded
# from inside a nested daemon. `--retry-all-errors` is what puts exit 56 under the
# `--retry-delay` budget. Every artifact below is checked against a pinned digest, so
# a retry that returns something else fails the build rather than shipping it.
RUN set -eux; \
    case "${TARGETARCH}" in \
      amd64) docker_arch=x86_64; buildx_arch=amd64; compose_arch=x86_64; docker_sha="${DOCKER_CLI_SHA256}"; buildx_sha="${DOCKER_BUILDX_SHA256}"; compose_sha="${DOCKER_COMPOSE_SHA256}"; cosign_sha="${COSIGN_SHA256}" ;; \
      arm64) docker_arch=aarch64; buildx_arch=arm64; compose_arch=aarch64; docker_sha="${DOCKER_CLI_SHA256_ARM64}"; buildx_sha="${DOCKER_BUILDX_SHA256_ARM64}"; compose_sha="${DOCKER_COMPOSE_SHA256_ARM64}"; cosign_sha="${COSIGN_SHA256_ARM64}" ;; \
      *) echo "unsupported target architecture: ${TARGETARCH}" >&2; exit 64 ;; \
    esac; \
    apt-get update; \
    apt-get install -y --no-install-recommends ca-certificates curl; \
    rm -rf /var/lib/apt/lists/*; \
    curl -fsSL --retry 5 --retry-delay 5 --retry-all-errors \
      -o /tmp/docker.tgz \
      "https://download.docker.com/linux/static/stable/${docker_arch}/docker-${DOCKER_CLI_VERSION}.tgz"; \
    echo "${docker_sha}  /tmp/docker.tgz" | sha256sum -c -; \
    tar -xzf /tmp/docker.tgz -C /tmp docker/docker docker/ctr; \
    install -m 0755 /tmp/docker/docker /usr/local/bin/docker; \
    install -m 0755 /tmp/docker/ctr /usr/local/bin/ctr; \
    mkdir -p /usr/local/lib/docker/cli-plugins; \
    curl -fsSL --retry 5 --retry-delay 5 --retry-all-errors \
      -o /tmp/docker-buildx \
      "https://github.com/docker/buildx/releases/download/v${DOCKER_BUILDX_VERSION}/buildx-v${DOCKER_BUILDX_VERSION}.linux-${buildx_arch}"; \
    echo "${buildx_sha}  /tmp/docker-buildx" | sha256sum -c -; \
    install -m 0755 /tmp/docker-buildx /usr/local/lib/docker/cli-plugins/docker-buildx; \
    curl -fsSL --retry 5 --retry-delay 5 --retry-all-errors \
      -o /tmp/docker-compose \
      "https://github.com/docker/compose/releases/download/v${DOCKER_COMPOSE_VERSION}/docker-compose-linux-${compose_arch}"; \
    echo "${compose_sha}  /tmp/docker-compose" | sha256sum -c -; \
    install -m 0755 /tmp/docker-compose /usr/local/lib/docker/cli-plugins/docker-compose; \
    curl -fsSL --retry 5 --retry-delay 5 --retry-all-errors \
      -o /tmp/cosign \
      "https://github.com/sigstore/cosign/releases/download/v${COSIGN_VERSION}/cosign-linux-${TARGETARCH}"; \
    echo "${cosign_sha}  /tmp/cosign" | sha256sum -c -; \
    install -m 0755 /tmp/cosign /usr/local/bin/cosign; \
    rm -f /tmp/cosign; \
    ln -s /usr/local/lib/docker/cli-plugins/docker-compose /usr/local/bin/docker-compose; \
    rm -rf /tmp/docker.tgz /tmp/docker; \
    rm -f /tmp/docker-buildx /tmp/docker-compose; \
    docker --version; \
    ctr --version; \
    docker buildx version; \
    docker compose version; \
    docker-compose version

# ---------------------------------------------------------------------------
# Native boot probes transport the same immutable build tools as the Server.
FROM docker-cli AS protected-build-toolchain
COPY features/verity-sandbox-toolkit/npm /opt/verity-cli/npm
COPY features/verity-sandbox-toolkit/bin/verity-cli-install.mjs /opt/verity-cli/bin/verity-cli-install.mjs
COPY deploy/buildkit/protected-build-attempt /opt/verity-install/deploy/buildkit/protected-build-attempt
COPY scripts/build-project-egress-release.mjs /opt/verity-install/scripts/build-project-egress-release.mjs
RUN mkdir /protected-toolchain \
    && printf '{}\n' > /protected-toolchain/manifest.json \
    && node /opt/verity-cli/bin/verity-cli-install.mjs devcontainers \
    && node /opt/verity-install/scripts/build-project-egress-release.mjs /protected-toolchain --protected-toolchain \
    && node /protected-toolchain/devcontainer.js --version \
    && /protected-toolchain/docker-buildx version

# nft for the local network guard (ADR 0043). The guard works in the host's network namespace,
# next to tables the host's own nft wrote. The runtime base's nft 1.0.6 crashes when it reads
# tables a newer nft created, such as those of project network protection, and then no rule can
# be loaded at all. This stage brings a current nft with its own libraries, because the runtime
# base has an older C library.
# ---------------------------------------------------------------------------
FROM debian:trixie-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979 AS nftables
RUN set -eux; \
    apt-get update; \
    apt-get install -y --no-install-recommends nftables; \
    rm -rf /var/lib/apt/lists/*; \
    install -d /nft/lib/verity-nft /nft/sbin; \
    ldd /usr/sbin/nft | awk '$2 == "=>" { print $3 } $1 ~ /^\// { print $1 }' \
      | xargs -I '{}' cp -L '{}' /nft/lib/verity-nft/; \
    cp /usr/sbin/nft /nft/lib/verity-nft/nft; \
    mv /nft/lib/verity-nft/ld-linux-*.so.* /nft/lib/verity-nft/ld.so; \
    printf '%s\n' '#!/bin/sh' 'd=/usr/local/lib/verity-nft' \
      'exec "$d/ld.so" --library-path "$d" "$d/nft" "$@"' > /nft/sbin/nft; \
    chmod 0755 /nft/sbin/nft /nft/lib/verity-nft/ld.so /nft/lib/verity-nft/nft

# Stage 4: runtime — the shipped image.
# ---------------------------------------------------------------------------
# renovate: datasource=docker depName=node
FROM node:26.15.1-bookworm-slim@sha256:91800df00693b328158b9ed5ed77eb28d63afdba500fed37789eed57dc17e214 AS runtime

# git: the provisioner clones project repos on the Server.
# ca-certificates: TLS to github.com and Docker registries.
# tini: proper PID 1 signal handling / zombie reaping for the long-lived server.
# openssh-client: provides `ssh-keygen`, needed by POST /settings/signing-key/generate.
# openssl: generates short-lived mTLS material for gateway verification and tests.
# ffmpeg: windows and compresses meeting audio before uploading it to the
#   configured transcription backend.
# expect: drives interactive Claude auth through a real PTY for app login.
# util-linux: provides setpriv for the image's anti-forgery boundary test.
# smbclient: carries out network share (SMB 3, encrypted) operations for agents.
RUN set -eux; \
    apt-get update; \
    apt-get install -y --no-install-recommends git ca-certificates tini openssh-client openssl ffmpeg expect util-linux systemd jq python3 python3-samba smbclient; \
    rm -rf /var/lib/apt/lists/*
COPY --from=nftables /nft/ /usr/local/
RUN nft --version

# `ctr` comes from the same verified static bundle. The Server never talks to
# containerd itself; it runs `ctr` in a short-lived helper container to retire
# containerd leases that pin unreferenced snapshots (containerd-leases.ts).
COPY --from=docker-cli /usr/local/bin/cosign /usr/local/bin/ctr /usr/local/bin/docker /usr/local/bin/docker-compose /usr/local/bin/
COPY --from=docker-cli /usr/local/lib/docker/cli-plugins/docker-buildx /usr/local/lib/docker/cli-plugins/docker-compose /usr/local/lib/docker/cli-plugins/
COPY deploy/bin/verity-transcribe-meeting /usr/local/bin/verity-transcribe-meeting

# Self-contained host bootstrap payload. The public installer copies this tree
# from the exact digest it is about to install, so Compose, overlays and guarded
# host scripts can never drift from the Server release.
COPY deploy /opt/verity-install/deploy
COPY --from=egress-assets /egress-release /opt/verity-install/egress-release
COPY scripts/project-egress-install.py scripts/project-egress-managed.py /opt/verity-install/scripts/
LABEL org.verity.backup-provisioning="1"
RUN jq --version && systemctl --version && bash -n /opt/verity-install/deploy/host/verity-backup-provision \
    && bash -n /opt/verity-install/deploy/host/verity-egress-recover
RUN chmod 0755 /usr/local/bin/verity-transcribe-meeting

# The official devcontainer CLI (ADR 0003 R3.1): when a project repo carries a
# `.devcontainer/`, the provisioner shells out `devcontainer build` to build a
# content-hash-cached derived image onto the mounted daemon. It drives the docker
# CLI + buildx plugin copied above via DOCKER_HOST. Installed BEFORE `USER node`
# so the global package lands in the image's root-owned prefix; pinned exactly.
# Install shared CLI lockfiles with integrity checks, preserving global paths.
COPY features/verity-sandbox-toolkit/npm /opt/verity-cli/npm
COPY features/verity-sandbox-toolkit/bin/verity-cli-install.mjs /opt/verity-cli/bin/verity-cli-install.mjs
ARG VERITY_BUNDLED_PROTECTED_TOOLKIT_FEATURE=
ENV VERITY_BUNDLED_PROTECTED_TOOLKIT_FEATURE=${VERITY_BUNDLED_PROTECTED_TOOLKIT_FEATURE}
COPY scripts/build-project-egress-release.mjs /opt/verity-install/scripts/build-project-egress-release.mjs
RUN node /opt/verity-cli/bin/verity-cli-install.mjs devcontainers \
    && node /opt/verity-install/scripts/build-project-egress-release.mjs /opt/verity-install/egress-release --protected-toolchain \
    && node /opt/verity-install/egress-release/devcontainer.js --version \
    && /opt/verity-install/egress-release/docker-buildx version
RUN node /opt/verity-cli/bin/verity-cli-install.mjs claude-code
RUN node /opt/verity-cli/bin/verity-cli-install.mjs claude-acp
# Harden that install: upstream (through 0.66.0) builds tool-call titles out of
# unvalidated model input, so one wrong-typed field throws, ends the agent
# process, and — because loadSession replays history through the same renderer —
# leaves the session unresumable for good. The sandbox toolkit's install.sh runs
# the same script; it's copied on its own here so both installation paths apply
# the same adapter patches. It no-ops on a fixed upstream and FAILS THE BUILD if it can
# no longer be applied, because a silently unhardened adapter is
# indistinguishable from a hardened one until a session dies. See ADR 0012.
COPY features/verity-sandbox-toolkit/bin/verity-claude-acp-harden.mjs /tmp/verity-claude-acp-harden.mjs
RUN node /tmp/verity-claude-acp-harden.mjs && rm /tmp/verity-claude-acp-harden.mjs
COPY features/verity-sandbox-toolkit/bin/verity-claude-acp-lifecycle.mjs /tmp/verity-claude-acp-lifecycle.mjs
RUN node /tmp/verity-claude-acp-lifecycle.mjs && rm /tmp/verity-claude-acp-lifecycle.mjs
COPY features/verity-sandbox-toolkit/bin/verity-claude-acp-auth-probe.mjs /tmp/verity-claude-acp-auth-probe.mjs
RUN node /tmp/verity-claude-acp-auth-probe.mjs && rm /tmp/verity-claude-acp-auth-probe.mjs
RUN node /opt/verity-cli/bin/verity-cli-install.mjs codex
RUN node /opt/verity-cli/bin/verity-cli-install.mjs codex-acp
RUN node /opt/verity-cli/bin/verity-cli-install.mjs opencode
# OpenCode ships no ACP adapter package: `opencode-acp` is a wrapper around its own
# `opencode acp` subcommand, built by the script the sandbox toolkit uses for project
# Sandboxes so the two cannot drift. Copied on its own, like the Claude hardening
# scripts above, to keep the pinned installs' cache layers. The shared lockfile version must match
# `OPENCODE_VERSION` in that Feature's install.sh — `scripts/agent-cli-pins.test.ts`
# fails the build's own test suite when it does not.
COPY features/verity-sandbox-toolkit/bin/verity-opencode-acp-install.sh /tmp/verity-opencode-acp-install.sh
RUN sh /tmp/verity-opencode-acp-install.sh && rm /tmp/verity-opencode-acp-install.sh

# Bundle the shared `verity-sandbox-toolkit` devcontainer Feature (R3.1/#299) so
# project devcontainer builds can inject it via `--additional-features`. The
# devcontainer CLI reads this local path at build time; it's own-layer +
# root-owned (copied before `USER node`).
COPY features/verity-sandbox-toolkit /opt/verity-features/verity-sandbox-toolkit

# The same immutable release image also runs the isolated control-plane Runner
# sidecar. Keep its root-owned launch surface identical to project Sandboxes;
# Compose selects it with an explicit entrypoint, while the Server still runs as
# the unprivileged `node` user below.
ARG TARGETARCH
# The Control runner bypasses the Feature installer, so install its script
# isolation helper explicitly from the same checksum-verified release artifacts.
RUN set -eu; \
    case "$TARGETARCH" in amd64|arm64) ;; *) echo "unsupported script sandbox architecture: $TARGETARCH" >&2; exit 1 ;; esac; \
    cd /opt/verity-features/verity-sandbox-toolkit/prebuilt; \
    grep "  linux-$TARGETARCH/verity-script-sandbox$" sha256sums.txt | sha256sum --check --strict; \
    install -m 0755 "linux-$TARGETARCH/verity-script-sandbox" /usr/local/bin/verity-script-sandbox
RUN install -m 0755 /opt/verity-features/verity-sandbox-toolkit/bin/verity-runner-supervisor.mjs /usr/local/bin/verity-runner-supervisor \
    && install -m 0755 /opt/verity-features/verity-sandbox-toolkit/bin/verity-runner-supervisor-start /usr/local/bin/verity-runner-supervisor-start \
    && install -m 0755 /opt/verity-features/verity-sandbox-toolkit/bin/verity-runner-stack-start /usr/local/bin/verity-runner-stack-start \
    && install -m 0755 /opt/verity-features/verity-sandbox-toolkit/bin/verity-node-modules-install /usr/local/bin/verity-node-modules-install \
    && install -m 0755 /opt/verity-features/verity-sandbox-toolkit/bin/verity-runner-worker.mjs /usr/local/bin/verity-runner-worker \
    && install -m 0755 /opt/verity-features/verity-sandbox-toolkit/bin/verity-agent-spawn-broker.mjs /usr/local/bin/verity-agent-spawn-broker \
    && install -m 0644 /opt/verity-features/verity-sandbox-toolkit/bin/verity-memory-guard.mjs /usr/local/bin/verity-memory-guard.mjs \
    && install -m 0644 /opt/verity-features/verity-sandbox-toolkit/bin/verity-managed-secret-servers.mjs /usr/local/bin/verity-managed-secret-servers.mjs \
    && install -m 0755 /opt/verity-features/verity-sandbox-toolkit/bin/verity-egress-connector.mjs /usr/local/bin/verity-egress-connector \
    && install -m 0755 /opt/verity-features/verity-sandbox-toolkit/bin/verity-egress-connector-start /usr/local/bin/verity-egress-connector-start \
    && install -m 0755 /opt/verity-features/verity-sandbox-toolkit/bin/verity-agent-run /usr/local/bin/verity-agent-run
# Control Runner bypasses the Feature installer and needs its own immutable Git baseline.
# Keep public agent policy outside the private deployment-state directory.
COPY --chmod=0644 deploy/control-runner.gitconfig /etc/verity-agent.gitconfig
COPY deploy/bin/verity-control-plane-runner-start /usr/local/bin/verity-control-plane-runner-start
COPY deploy/bin/verity-control-plane-git-sign /usr/local/bin/verity-control-plane-git-sign
COPY deploy/bin/verity-control-plane-memory /usr/local/bin/verity-memory
COPY deploy/bin/verity-control-plane-knowledge-init /usr/local/bin/verity-control-plane-knowledge-init
RUN chmod 0755 /usr/local/bin/verity-memory /usr/local/bin/verity-control-plane-knowledge-init
RUN chmod 0755 /usr/local/bin/verity-control-plane-runner-start /usr/local/bin/verity-control-plane-git-sign

WORKDIR /app

# Pruned production node_modules (root-hoisted + per-workspace) and the compiled
# output. Ownership set to the non-root node user baked into the base image.
COPY --from=deps --chown=node:node /app/node_modules ./node_modules
# npm nests incompatible workspace dependency versions below /app/packages.
# Copy that pruned tree as well; the compiled artifacts below then fill in the
# package bodies without dropping their production-only nested dependencies.
COPY --from=deps --chown=node:node /app/packages ./packages
COPY --from=builder --chown=node:node /app/packages/events/dist ./packages/events/dist
COPY --from=builder --chown=node:node /app/packages/events/package.json ./packages/events/package.json
COPY --from=builder --chown=node:node /app/packages/secret-contracts/dist ./packages/secret-contracts/dist
COPY --from=builder --chown=node:node /app/packages/secret-contracts/package.json ./packages/secret-contracts/package.json
COPY --from=builder --chown=node:node /app/packages/adapter-claude/dist ./packages/adapter-claude/dist
COPY --from=builder --chown=node:node /app/packages/adapter-claude/package.json ./packages/adapter-claude/package.json
COPY --from=builder --chown=node:node /app/packages/store/dist ./packages/store/dist
COPY --from=builder --chown=node:node /app/packages/store/package.json ./packages/store/package.json
COPY --from=builder --chown=node:node /app/packages/vault/dist ./packages/vault/dist
COPY --from=builder --chown=node:node /app/packages/vault/package.json ./packages/vault/package.json
COPY --from=builder --chown=node:node /app/packages/session/dist ./packages/session/dist
COPY --from=builder --chown=node:node /app/packages/session/package.json ./packages/session/package.json
COPY --from=builder --chown=node:node /app/packages/preview-tunnel/dist ./packages/preview-tunnel/dist
COPY --from=builder --chown=node:node /app/packages/preview-tunnel/assets/verity-mark.png ./packages/preview-tunnel/assets/verity-mark.png
COPY --from=builder --chown=node:node /app/packages/server/dist ./packages/server/dist
COPY --from=builder --chown=node:node /app/packages/server/package.json ./packages/server/package.json
COPY --from=builder --chown=node:node /app/package.json ./package.json
COPY --from=web-builder --chown=node:node /app/apps/mobile/dist ./web

# The shared release version, injected by release.yml (semantic-release) as a
# build-arg, immutable file, and compatibility environment variable. The Server
# reads the file so a managed cutover cannot override the target image's identity
# with an environment value inherited from the outgoing generation.
# semantic-release does not commit the version back into package.json, so baking it
# in here (no git write-back) is the only shipped runtime source. PR/local builds
# omit the arg and fall back to the `-dev` sentinel.
ARG VERITY_SERVER_VERSION=0.0.0-dev
ENV VERITY_SERVER_VERSION=${VERITY_SERVER_VERSION}
RUN printf '%s\n' "$VERITY_SERVER_VERSION" > /app/.verity-server-version \
    && chown node:node /app/.verity-server-version \
    && chmod 0444 /app/.verity-server-version

# Optional, immutable promise used only by an explicitly reviewed bridge build.
# Empty means the Server advertises no generations beyond its in-code current
# migration. The release workflow never sets this for ordinary releases.
ARG VERITY_SCHEMA_FORWARD_MAX=
RUN if [ -n "$VERITY_SCHEMA_FORWARD_MAX" ]; then \
      printf '%s\n' "$VERITY_SCHEMA_FORWARD_MAX" > /app/.verity-schema-forward-max; \
      chown node:node /app/.verity-schema-forward-max; \
      chmod 0444 /app/.verity-schema-forward-max; \
    fi

# Official release builds inject the relay image produced by the same release
# workflow. Keeping the immutable reference in a separate baked variable lets the
# server use the release-matched relay without deploy-time wiring, while
# VERITY_PROJECT_RELAY_IMAGE remains an explicit override for custom topologies.
ARG VERITY_BUNDLED_PROJECT_RELAY_IMAGE=
ENV VERITY_BUNDLED_PROJECT_RELAY_IMAGE=${VERITY_BUNDLED_PROJECT_RELAY_IMAGE}

# The managed updater reads this immutable connector reference from the Server
# image, as it does for the project relay. Neither value belongs in the sealed
# deployment spec: each generation must use the reference carried by its image.
ARG VERITY_BUNDLED_MATRIX_CONNECTOR_IMAGE=
ENV VERITY_BUNDLED_MATRIX_CONNECTOR_IMAGE=${VERITY_BUNDLED_MATRIX_CONNECTOR_IMAGE}

# The control-plane PostgreSQL pin this release was built against (ADR 0008 D14),
# taken by release.yml straight from `deploy/docker-compose.yml` — the same line
# Renovate bumps. Without it a bump reaches an installed host exactly once, at
# bootstrap, and the database then never gets a security update again.
#
# A LABEL and not an ENV, deliberately. `managed-server-owner.ts` explains why
# The bundled sibling image references above are the only environment values a
# managed Server is allowed to inherit from its image instead of from the sealed
# spec. The Updater reads this off the
# pulled target image and it never enters any container's environment, so it
# cannot participate in that comparison. Empty on PR/local builds, which the
# reader treats identically to a release that predates the label.
ARG VERITY_BUNDLED_POSTGRES_IMAGE=
LABEL org.verity.postgres-image=${VERITY_BUNDLED_POSTGRES_IMAGE}

# Every PostgreSQL major this release maintains (ADR 0008 D14, amended): the
# compact JSON of deploy/postgres/support.json, produced by
# `node scripts/postgres-support.mjs label`. The label above keeps naming the
# image new installs start on, which is all Updaters from before the catalog
# understand; this one lets a host on an older supported major keep receiving
# that major's fixes. Empty on local builds, which the Updater reads as no claim.
ARG VERITY_BUNDLED_POSTGRES_SUPPORT=
LABEL org.verity.postgres-support=${VERITY_BUNDLED_POSTGRES_SUPPORT}

# The Docker runtime registrations this release needs on its host (ADR 0008 Amendment 2):
# deploy/gvisor/versions.env, as JSON. The managed Updater reads it off the pulled target
# image and, before creating the standby, has the host component `verity-host-runtime`
# register whatever the host lacks, then verifies it through Docker — so a release that needs
# a new runtime can never be activated on a host that does not have it. A literal and not a
# build-arg on purpose: every build of this Dockerfile, release or not, declares the same
# pins its own code verifies against; gvisor-runtime-config.test.ts keeps the three in step.
LABEL org.verity.host-runtimes="{\"release\":\"release-20261224.0\",\"sha512\":{\"x86_64\":\"5403386c0d2b508900bb213f03a65a219bff2c294ed7f127cf4047dc9c8bec8f3fc88bc2e5c6827b1627b452080af5f64115dca9b5971b3b87d8b4e231aaa0f6\",\"aarch64\":\"e7e2c26d67d871c6e56e05d43e5a4d179c903198415af2d45adb5bf5aeb73f9ec1530eb9f0e64ae45268d5e3194f2af498c41ba858d1ca56a3b293817b197a66\"},\"archiveSha512\":{\"x86_64\":\"9936577ace87ed5e56bd3e07f8f6d3e5bb0d368795f6069117f996d0e742197cdeb6eb2d755278affe564751709c28514daab5f6d1c02b5f87f25d7f72fc39a0\",\"aarch64\":\"82dcd452735e54762b0fb679cfc1158c7f9cd5d5048de1a3524af8b9c723517b9f4281dd419f7cd48583a26d03cca4a270e31eb52e9149163ab9b293860df3e1\"},\"runtimes\":{\"runsc\":[\"--platform=systrap\",\"--network=none\"],\"runsc-project\":[\"--platform=systrap\",\"--network=sandbox\",\"--host-uds=create\"]}}"

# This image carries the devcontainer builder bundle under /opt/verity-install/deploy in the
# form deploy/host/verity-host-builder installs from. During an update the Updater names this
# image to that host component, which verifies the release signature itself and installs the
# bundle when it differs from the installed builder. devcontainer-builder.test.ts keeps the
# contract value equal in all three places.
LABEL org.verity.host-runtime-service="{\"revision\":1,\"renewalProtocol\":1,\"features\":[\"binary\",\"archive\"]}"
LABEL org.verity.project-egress-provisioning="1"
LABEL org.verity.project-egress-deployment="1"
LABEL org.verity.project-egress-verification="1"
LABEL org.verity.devcontainer-builder="2"
LABEL org.verity.build-admission="1"
LABEL org.verity.recovery="1"

# The Google Drive OAuth iOS client id (ADR 0009), injected by release.yml as a
# build-arg so the running server has it WITHOUT runtime Doppler access (the
# customer deployment cannot reach the vendor Doppler). Non-secret — the same id
# ships in the mobile app — so baking it into the image ENV is safe; the app reads
# it from /settings to build the PKCE request. A deploy-time `-e GOOGLE_AUTH_ID=…`
# overrides this default. PR/local images leave this empty and the server falls
# back to the same official client ID compiled into the mobile app.
ARG GOOGLE_AUTH_ID=
ENV GOOGLE_AUTH_ID=${GOOGLE_AUTH_ID}
ARG STAGING_GOOGLE_AUTH_ID=
# Keep the baked default out of sealed deployment environment sources.
ENV GOOGLE_STAGING_CLIENT_ID_DEFAULT=${STAGING_GOOGLE_AUTH_ID}

# API port. PORT is read by the server (packages/server/src/main.ts). 8082 is the
# deployment default per ADR 0003 R2.
ENV NODE_ENV=production
ENV PORT=8082
ENV VERITY_WEB_APP_DIR=/app/web
EXPOSE 8082

# Data root (VERITY_ROOT). The control-plane DB is an external PostgreSQL
# (DATABASE_URL, set by docker-compose.yml); everything Verity writes to disk lives
# under /srv/verity, backed by the named `verity-data` volume. Pre-create it owned
# by the non-root `node` user (uid 1000) so Docker initializes the empty volume with
# that ownership on first mount — the server can then clone + materialize without any
# operator-side `mkdir`/`chown` on the host (security review M16).
ENV VERITY_ROOT=/srv/verity
RUN mkdir -p /srv/verity /run/verity-agent-gateway /var/lib/verity-agent-gateway \
      /run/verity-gateway \
    && chown node:node /srv/verity /run/verity-agent-gateway /var/lib/verity-agent-gateway \
      /run/verity-gateway

# Run unprivileged. Access to the mounted docker socket is granted by the
# compose file's group_add, not by running as root.
USER node

# tini as PID 1 forwards SIGTERM/SIGINT to node for the graceful shutdown path.
ENTRYPOINT ["/usr/bin/tini", "--", "node", "packages/server/dist/main.js"]
