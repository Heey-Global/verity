# Pinned gVisor host runtime

Brokered Secret jobs use Docker's `runsc` runtime; project Sandboxes that serve public previews use
`runsc-project`, a second registration of the same pinned binary. Both belong to the Docker host,
not the Verity server or project-sandbox image.

`versions.env` pins the upstream release, the SHA-512 checksum of `runsc` for both supported
architectures, and the arguments of both registrations. gVisor ships newer releases as
`gvisor.tar.bz2`, whose `runsc` needs the sidecar binaries in `gvisor-bin/` next to it; for those,
`RUNSC_ARCHIVE_SHA512_*` pins the archive as well. The CI smoke runs natively on amd64 and arm64; it does not use
emulation for this security boundary.

Managed installations need nothing done by hand. `deploy/bin/verity-install` installs the host
component `deploy/host/verity-host-runtime` (with a systemd path unit) and uses it to download the
pinned artifact, verify its checksum and version, install it at `/opt/verity/runsc/<release>/runsc`
(an archive release with its `gvisor-bin/` beside it),
merge exactly the `runsc` and `runsc-project` entries into `/etc/docker/daemon.json`, and reload
Docker. A reload re-reads the runtimes without restarting any container; a reload Docker does not
take restores the previous `daemon.json`. Afterwards the managed Updater asks the same component
before it activates a release that declares runtimes the host lacks (see
[ADR 0008 Amendment 2](../../docs/adr/0008-verity-server-self-update.md)).

Hosts without the managed installer, or rolled out through image/Ansible/cloud-init, run the same
implementation directly:

```sh
sudo deploy/gvisor/install-runsc-host.sh
```

Then exercise the registered runtime with a real, secret-free, networkless container:

```sh
deploy/bin/verity-gvisor-smoke
```

The smoke image is digest-pinned in `versions.env`; `VERITY_GVISOR_SMOKE_IMAGE` may override it only
with another full digest. The preflight is a mandatory deployment gate on every Compose invocation:

```sh
./deploy/bin/verity-compose up -d
```

The wrapper runs the smoke before changing the Compose stack. Missing/mismatched registration,
binary drift, mutable images, weakened container settings, runtime failure, or incomplete cleanup
all fail closed.

The registrations deliberately fix these arguments:

| Runtime         | Arguments                                                    | Used by                                          |
| --------------- | ------------------------------------------------------------ | ------------------------------------------------ |
| `runsc`         | `--platform=systrap` `--network=none`                        | Secret jobs: short-lived, networkless, no mounts |
| `runsc-project` | `--platform=systrap` `--network=sandbox` `--host-uds=create` | Project Sandboxes                                |

A project Runner cannot work under the Secret-job arguments, which is why it has its own entry:

- `--network=sandbox` gives the Sandbox gVisor's own netstack, so it reaches its relay (model
  egress, the MCP gateway, the signing broker) and the preview connector reaches its dev server.
  Under `--network=none` all of those fail with `ENETUNREACH`.
- `--host-uds=create` makes a Unix socket bound inside the Sandbox a real host socket. The Server
  reaches the Runner supervisor through exactly that (`runners/<project>/supervisor.sock` in the
  data volume); without it the socket exists only inside gVisor and every turn fails with "the
  project supervisor socket is missing". `create` does not include `open`: the Sandbox still
  cannot connect to sockets the host created.

Docker's embedded DNS (127.0.0.11) is not reachable from gVisor's netstack. The Server therefore
pins the relay in the Sandbox's `/etc/hosts` and writes a `resolv.conf` naming the relay itself.
The relay runs under runc on the same project network and forwards DNS (UDP and TCP, port 53) to
its own 127.0.0.11, so the Sandbox resolves what a runc container would, through whatever the host
uses — systemd-resolved, Tailscale MagicDNS, search domains — with no host configuration.
`VERITY_SANDBOX_DNS_SERVERS` (comma-separated IPs) replaces the relay with fixed resolvers.

`sudo deploy/bin/verity-project-check` checks every running project Sandbox from the host — DNS,
HTTPS, npm, git, the relay, the Runner supervisor and the workspace — without changing anything,
and exits non-zero when a check fails.

The smoke checks both registrations and runs a `runsc-project` container that binds a Unix socket
in a volume and serves TCP on an internal network, and fails unless a `runc` peer reaches both.

Verity's `createDockerGvisorRuntimeVerifier` reads Docker `GET /info` and requires the exact runtime
name, versioned path, and ordered arguments before a secret job can launch, and before a project
Sandbox is replaced under `runsc-project`. The future Docker
Policy Gateway must admit this read-only operation; see ADR 0017. The historical generic proxy
sketch is not a supported security boundary.

Updating gVisor means changing `RUNSC_RELEASE`; Renovate proposes it. Every other pin follows from
it, and `node scripts/gvisor-pins.mjs write` derives them from what gVisor published: the
checksums, the `org.verity.host-runtimes` label in `deploy/Dockerfile`, and the path the Server
verifies. On Renovate branches `.github/workflows/renovate-gvisor.yml` does this itself, and it
fails any other pull request whose pins do not match (`node scripts/gvisor-pins.mjs check`). The
Updater then installs the release on each host before activating it (ADR 0008 Amendments 2 and
5). Never point the runtime registration at an unversioned `runsc` symlink and never fall back to
`runc`.

## Seccomp inside a project Sandbox

From release-20261123.1 on, runsc enforces a container's OCI seccomp profile inside the Sandbox
(`--oci-seccomp` is on by default). Docker's default profile allows `unshare`, `mount` and `umount2`
only to a container holding `CAP_SYS_ADMIN`, and refuses `pivot_root` entirely. A project Sandbox
never holds that capability, yet `verity-script-sandbox` builds the isolation of every agent and
entry script from user and mount namespaces. Under Docker's default, no agent can start (`unshare
user namespace: Operation not permitted`).

The Server therefore creates every `runsc-project` Sandbox with its own profile
(`packages/server/src/project-sandbox-seccomp.ts`). The profile is Docker's default, vendored
unchanged in `packages/server/src/seccomp/docker-default.json`, plus exactly the namespace calls
the helper makes. gVisor's Sentry implements those calls itself, so they never reach the host
kernel, and runsc's own host filters are unchanged. A runc Sandbox keeps Docker's default. Each
Sandbox carries the profile's identity in the `verity.sandbox-seccomp-profile` label. When the
label is missing or out of date, the Server asks the Sandbox's Runner whether script isolation
still works:

- **Broken** (the Runner reports isolation failed): no agent can start, so the Sandbox is replaced
  at once — a project Sandbox by the reconciler or the turn that needs it, a personal Sandbox on
  its next start, a sleeping one when it wakes.
- **Stale** (isolation works, or the Runner cannot say): the Sandbox keeps working. A project
  Sandbox is replaced as drift once it is idle, at most `ENV_DRIFT_RECREATES_PER_TICK` per
  reconcile pass and under the `VERITY_RECREATE_ENV_DRIFTED_SANDBOXES` kill switch, so a later
  profile change rolls through the fleet a few Sandboxes at a time. A running personal Sandbox
  is kept and receives the profile at its next start.

Three checks keep this from regressing:

- `project-sandbox-seccomp.test.ts` reads every syscall out of `verity-script-sandbox.c` and fails
  when the profile refuses one of them under the Sandbox's capabilities, or when the profile allows
  more than the helper needs.
- The `verity-secret-job-worker` workflow (required check `image-smoke`) runs
  `scripts/probes/script-sandbox-gvisor/run.sh` on amd64 and arm64. The script starts the attested
  helper under the pinned runsc with the project Sandbox's exact capabilities, `no-new-privileges`
  and this profile. It runs on every gVisor bump, so a release that changes what the Sentry allows
  fails the bump's pull request instead of every agent turn.
- A Sandbox whose helper probe fails reports that boundary as unavailable. The turn then fails with
  a message naming the runtime, not a request to recreate the Sandbox, which would fail the same
  probe again.
