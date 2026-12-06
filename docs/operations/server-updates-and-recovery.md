# Server updates and recovery

This guide covers what happens after the first installation: adopting an
installation for app-initiated Server updates, what a managed update does, and
how to recover when an update fails or the Updater refuses to run. It is
written for whoever operates the Linux host. First-time installation is in the
[getting started guide](../getting-started.md); the rest of the host
configuration is in the [deployment guide](../../deploy/README.md).

In normal operation none of this is needed: a paired installation updates from
the Verity app, and a failed update rolls back on its own. Reach for the
sections below when the app reports an update as `failed` or `rolled-back` and
it does not resolve itself, or when the host was set up by hand.

## Contents

- [Migrate to managed Server updates](#migrate-to-managed-server-updates)
- [After an update: companion handoff](#after-an-update-companion-handoff)
- [Automatic backup preparation](#automatic-backup-preparation)
- [Network protection preparation](#network-protection-preparation)
- [When an update fails](#when-an-update-fails)
- [When the Updater is crash-looping](#when-the-updater-is-crash-looping)
- [PostgreSQL versions and maintenance](#postgresql-versions-and-maintenance)
- [When the database stopped after a crash](#when-the-database-stopped-after-a-crash)
- [The control-plane generation](#the-control-plane-generation)

## Network protection preparation

The installer and compatible managed updater prepare the host controller and
read-only server socket/key mounts automatically. The app switch remains the
only user configuration; preparation does not enable it or recreate projects.
Unavailable status includes a sanitized reason, and enabling requires fresh
authenticated host readiness. Native runtime acceptance is still required:
the currently empty accepted-profile set deliberately leaves protection
unavailable rather than claiming isolation from installed files alone.

See [managed Network protection provisioning](../project-egress-managed-install.md)
for the compatibility-release sequence, safety requirements and recovery limits.
Do not remove firewall rules, registry/BPF state or systemd dependencies to
recover an update. Controller recovery must preserve denial for protected
generations while unrelated workloads remain running.

## Migrate to managed Server updates

The default quick start remains host-managed. To adopt an existing official,
digest-pinned deployment for app-initiated Server updates, run the installer:

```sh
sudo deploy/bin/verity-install
```

It resolves the current release, generates a stable deployment identity and a
random control token in a root-owned `0600` file, persists both under `/etc/verity`,
and hands over to the guarded migration described below. `--check` runs the
preflight and prints what it would install without touching the deployment.

Because it persists every decision, later recovery runs take no arguments; see
[the companion handoff recovery path](#after-an-update-companion-handoff).
When an interactive run detects an existing installation, it offers three explicit
paths: repair the current release without changing data, update an installation that
has not paired its first device yet, or completely replace it. A paired deployment
updates from the Verity app; the host-side `--update` path is fenced off after pairing.

When a paired installation cannot reach a newer schema through the update channel,
use the [verified schema-bridge recovery procedure](../runbooks/server-0.15-schema-bridge.md).
`deploy/bin/verity-recover-bridge` checks signed intermediate-release evidence and
submits an explicitly approved recovery operation to the existing Updater.

To discard an installation and all of its data, run:

```sh
sudo deploy/bin/verity-install --reinstall
```

The installer requires the exact phrase `DELETE VERITY` before removing containers,
volumes, network, database, projects, sessions, stored secrets, pairing identity, and
installer state. Automation can make the same destructive choice explicitly with
`--reinstall --yes`. After cleanup, the command immediately performs a fresh install.

The Runner supervisor is always enabled because Claude is ACP-only. Its capability is
sealed into the deployment spec; installations previously sealed without it must be
reinstalled before they can be updated.

To assemble the same inputs by hand, create the identity and the token yourself and
call the guarded migration directly:

```sh
sudo install -d -m 0700 -o root -g root /etc/verity
sudo sh -c "umask 077; dd if=/dev/urandom bs=32 count=1 2>/dev/null | od -An -tx1 | tr -d ' \\n' > /etc/verity/updater-token"
export VERITY_SERVER_IMAGE=ghcr.io/heey-global/verity/verity-server@sha256:<digest>
export VERITY_MANAGED_DEPLOYMENT_ID=<stable-installation-id>
export VERITY_UPDATER_TOKEN_HOST_PATH=/etc/verity/updater-token
sudo --preserve-env=VERITY_SERVER_IMAGE,VERITY_MANAGED_DEPLOYMENT_ID,VERITY_UPDATER_TOKEN_HOST_PATH,COMPOSE_PROJECT_NAME \
  ./deploy/bin/verity-compose managed-up
```

`managed-up` first runs the idempotent bootstrap, which accepts only the official
digest-pinned image and seals the complete Server deployment authority. It changes
container ownership only after that succeeds: Compose then owns the Gateway,
Updater, PostgreSQL, and support services, while the Updater alone owns the
managed Server container. If input validation or bootstrap fails, the existing
legacy Server remains running. Keep all three exported values stable for later
host-side Gateway/Updater upgrades; changing the deployment ID is rejected.
The migration command is intentionally privileged so it can validate and bind-mount
the root-owned control token without making that token readable by the invoking user.

After the first app-initiated update, the active Server container has an immutable
generation-qualified name such as `verity-managed-server-g4`. The managed Gateway
persists that selected backend on its private control volume, so restarting the
Compose-owned Gateway does not route back to the bootstrap container. During an
update the Gateway enters maintenance while the old Server stops and the new
generation acquires the database fence and becomes ready. The previous container is
kept stopped through the observation window for rollback, then removed. Existing
project Runners continue independently.

The promoted Server comes up **unlocked**. The outgoing Server seals the master key
to an ephemeral public key that only the incoming one holds, so an update you asked
for once does not end at a password prompt. A cold start is the exception — a host
reboot, or a promotion whose handoff had no one left to ask because the process
holding the key was already gone — and then the store is sealed and needs one unlock
in the app. That is the single manual cost of a restart, and it is not a sign that
the update failed.

Custom images and custom orchestrators are intentionally not adopted and continue
to report Server self-update as unsupported.

## After an update: companion handoff

A self-update first replaces the Server, then uses the same journal to replace
the installed companions. The old Updater moves both Gateways first and starts a
one-shot helper from the exact sealed target digest. The helper copies the seed
to a digest-addressed sibling directory, validates its stamp and complete
required file set, then atomically advances `.current`. Existing sandboxes retain
their prior complete read-only mount; sandboxes created afterwards resolve the
new complete tree. Only after that succeeds does the helper replace the Updater;
the successor reconciles the managed Control Plane Runner and marks the operation
complete. An interrupted or invalid copy never changes `.current`, and the same
journal phase retries deterministically.

After successful companion reconciliation in a managed update, automatic seed
cleanup keeps the selected version, the previous published version, and every
version referenced by a running or stopped container. Staging directories and
foreign directories are not cleanup targets. Cleanup is skipped if container
inventory is incomplete or a mount refers through `.current` instead of an
immutable version directory: Docker may preserve the old mount while the symlink
points elsewhere, so the referenced version cannot be identified safely. A
skipped cleanup does not fail the update; do not delete old versions manually
without resolving those references.

`verity-install` remains the topology recovery path. Seed recovery for an
interrupted managed update belongs to the Updater: it resumes the persisted
`reconciling-companions` journal and reruns the target-digest helper. Re-running
the installer is safe and derives the digest from the active managed Server, but
a normal app-initiated update does not require it:

```sh
sudo deploy/bin/verity-install
```

It reads the digest off the running managed Server, reuses the persisted identity,
token and project name, and repairs the bootstrap topology. If the Gateway, sealed
deployment, and completed update journal agree on a running promoted Server, Repair
can also handle a stopped bootstrap Server from that installation. It preserves the
stopped container and disables its automatic restart. Repair refuses conflicting
Server identities or an update in progress. The public bootstrap also refuses if
the installed signed release lacks this Repair support. Installer-driven release
changes require a single managed Server container.

On a host installed before this script existed there is no state file, so it adopts
the Compose project off the containers that are running. If none of them carries a
Compose project label — a stack brought up by hand, say — it refuses rather than
defaulting to `verity`, because guessing wrong stands a second Postgres, Gateway and
Updater up beside the running ones. Pass `--project <name>` in that case; it is
persisted and reused from then on, so it is checked against the shape Compose
accepts — lowercase letters, digits, dashes and underscores, starting with a letter
or a digit — before anything is written down.

The rest of this section is what it does, for a host where you would rather drive it
by hand. First read the digest back off the running container. The generation suffix
changes with every update, so derive it rather than typing it:

```sh
server="$(docker ps --filter name=verity-managed-server --format '{{.Names}}')"
export VERITY_SERVER_IMAGE="$(docker inspect --format '{{.Config.Image}}' "$server")"
export VERITY_UPDATER_TOKEN_HOST_PATH=/etc/verity/updater-token
printf 'container: %s\nimage:     %s\n' "$server" "$VERITY_SERVER_IMAGE"
```

Check both printed lines before going on — that is what the second block is
separate for. `container:` must name exactly one `verity-managed-server-g<N>`,
and `image:` must be a `@sha256:` digest. Two container names mean an update is
mid-flight; `docker inspect` then fails and leaves the image empty, so wait for
the cutover to finish and run the block again. An empty or non-digest image must
never reach the migration.

Then re-run the migration, with the deployment identity it was installed under:

```sh
export VERITY_MANAGED_DEPLOYMENT_ID=<the same stable-installation-id as before>
sudo --preserve-env=VERITY_SERVER_IMAGE,VERITY_MANAGED_DEPLOYMENT_ID,VERITY_UPDATER_TOKEN_HOST_PATH,COMPOSE_PROJECT_NAME \
  ./deploy/bin/verity-compose managed-up
```

Re-running it is safe by construction: on a deployment that is already sealed the
bootstrap returns the existing authority instead of re-sealing, so it cannot pull
the Server back to the older digest, while Compose recreates the Gateway and the
Updater. The Compose seed service is initial-bootstrap-only once managed identity
exists, so it cannot race the Updater or move `.current` backwards. Persist the
new value wherever you keep the others. In a normal managed update no manual seed
repair is required: `completed` guarantees that the selected seed and companions
converged on the target release.

## When an update fails

A failed update is built to end where it started, without host intervention. Every
step is journalled before it runs, so an Updater that dies resumes rather than
stalls, and a candidate that never becomes ready, a database that disappears
mid-cutover, or a route switch that cannot complete all end in a rollback onto the
previous container, the previous route and the previous control-plane generation.
The app reports the operation as `rolled-back` or `failed`, and the deployment keeps
serving throughout except for the maintenance window.

After a terminal host preparation failure, the app keeps the failure and any
unverified-restoration warning visible. If the selected channel offers a different
image, **Install <version>** starts a fresh idempotent request through the normal
authenticated update path. Signature, compatibility, journal lease, host preparation
and readiness checks still apply; offering an update does not confirm host recovery.
An unfinished update cannot be replaced unless the Server explicitly permits it.
Retrying the same failed image remains blocked while host recovery is unverified.
Use **Check for updates** to refresh the status, including when no release is offered.

This presentation fix must be delivered in an app update to reach installations
still running Server 4.80.0. It uses existing status and install endpoints, tolerates
absent optional host metadata, and does not require installing a Server update first.
Only releases actually offered by the selected channel are installable. Local tests
are not evidence of successful recovery on an affected host; app distribution and
an authorized update/readiness check remain separate delivery steps.

When it does not resolve itself, check in this order:

```sh
# The previous generation is kept stopped through the observation window; a
# rollback returns to it rather than rebuilding.
docker ps -a --filter name=verity-managed-server

# The Updater names the phase it stopped in.
docker compose -f deploy/docker-compose.yml -f deploy/docker-compose.managed.yml \
  --profile managed logs --tail=200 verity-updater

# A rollback parked mid-flight is finished by the Updater's own crash recovery on
# its next start, so restarting that one container is the first thing to try.
docker compose -f deploy/docker-compose.yml -f deploy/docker-compose.managed.yml \
  --profile managed restart verity-updater
```

The one thing a rollback cannot do without is PostgreSQL: the returning Server
reclaims the control-plane generation from the database, so an update that fails
while the database is away parks until the database is back and then completes.
Restoring the database is the whole of that recovery — there is no separate repair
step, and no state to unwind by hand.

## When the Updater is crash-looping

The Updater refuses to adopt a Server that is not the one the sealed spec
describes, and on a difference it cannot tolerate it exits. Its restart policy
brings it back, it reaches the same verdict, and it exits again. The symptom is a
`verity-updater` container restarting every few seconds with the same line in its
logs — most often one of these two:

```text
managed Server container conflicts with the sealed deployment spec
managed Server environment source is missing: <NAME>
```

A **value** that has merely changed is no longer fatal: a running Server is kept
on the environment it was created with, and `GET /v1/reconcile` on the Updater's
control socket reports the sealed names that disagree. What still stops the
Updater is a **structural** difference — another image, mounts, user, groups,
network, capabilities, host ceilings, or a variable in the container that neither
the spec nor the image accounts for — and an unresolvable environment source with
no running Server to fall back on.

There is a repair, and it is deliberately blunt. The one operation that rebuilds
the Server from the current environment is the cutover, and a crash-looping
Updater is exactly what makes the cutover unreachable; removing the container
hands the Updater the create path instead, which builds the Server from the
sealed spec as it does on a first install.

Remove **the container the Gateway is routing to**, and only that one. Several
`verity-managed-server*` containers can exist at once — a retained previous
generation, a candidate from an abandoned attempt — and removing an inactive one
changes nothing while leaving the crash loop in place. Listing by name does not
tell you which is which; the Gateway does:

```sh
# 1. The backend the Gateway has selected. This is the authoritative answer.
docker compose -f deploy/docker-compose.yml -f deploy/docker-compose.managed.yml \
  --profile managed exec verity-managed-gateway cat /run/verity-gateway/backend.json
# => {"host":"verity-managed-server-g4","publicPort":8082,"internalPort":8083}
#
# No such file means no update has ever completed and the backend is still the
# bootstrap container, verity-managed-server.

# 2. Cross-check what exists, so the name from step 1 is one of them.
docker ps -a --filter name=verity-managed-server

# 3. Remove exactly the host from step 1. Named volumes are NOT touched:
#    verity-data, where all durable state lives, survives untouched.
docker rm -f verity-managed-server-g4

# 4. Restart the Updater. Finding no container on that name, it creates one from
#    the sealed spec and the current environment, and starts it.
docker compose -f deploy/docker-compose.yml -f deploy/docker-compose.managed.yml \
  --profile managed restart verity-updater
```

State the cost plainly before running it: this is **one hard control-plane
restart with no drain**. Every in-flight agent session is lost, and any request in
progress fails. That is the right trade for a host that is otherwise bricked — the
control plane is already not serving updates and cannot repair itself — and the
wrong one for anything less. If the Updater is running, do not use this.

If the Updater still exits after the container is gone, the refusal is not about
the container: read its log again. An authority that cannot be read, a deployment
ID that does not match the seal, or two containers on one name are separate
faults, and each says so by name.

## PostgreSQL versions and maintenance

Verity installs PostgreSQL and keeps it patched. Each release maintains every
PostgreSQL major it supports, not only the one new installations start on. The
list lives in [`deploy/postgres/support.json`](../../deploy/postgres/support.json):

- `majors` names one digest-pinned image per supported major and its support
  state, `supported` or `ending`;
- `newInstallMajor` is the major a new installation starts on, and the image
  `deploy/docker-compose.yml` installs;
- `upgrades` lists the major upgrades the release offers, one major at a time.

### What an installed host receives

A Server update applies the maintained image for the major the host already
runs, inside the update's existing maintenance window. The Updater reads that
major from the running database (`server_version_num`), pulls the matching image
during preparation, swaps it while no Server holds a connection, and proves that
the database answers a query. A host on PostgreSQL 18 therefore keeps receiving
18.x fixes after new installations have moved to 19. If the swap cannot be
proven, the previous image goes back; the data directory is never touched by a
minor update.

The Updater never changes the major as part of a Server update, in either
direction. A host whose major the installed release no longer supports is
reported as blocked and keeps its current image.

The app shows the running PostgreSQL version in the Database group of
**Settings → Updates**. Patch releases of the running major have no button of
their own: they are installed with the next Server update, and the group says
which version that will be when the host is behind.

A major upgrade is a separate operation, offered only for a path listed in
`upgrades`. A paired device starts it from the same group. The app then shows a
maintenance screen until the upgrade is kept or put back, and the reason when it
was put back. The Server exposes this as `GET /server/postgres` and
`POST /server/postgres/upgrade`.

The upgrade runs as an update to the Server version already installed, so the
usual maintenance window applies, and it takes longer the larger the database
is. During the window it does the following:

1. Copies the database into a new cluster of the next major, in the same data
   volume.
2. Checks that the copy matches the original.
3. Switches the database container to the new major.

If any step fails before the Server is running on the new major, the old
major comes back on its untouched data. A copy that failed or did not match is
discarded. A cluster that was already switched in is kept as
`.verity-failed-<major>-<id>` in the data volume for inspection. If the old
major cannot be put back, the proven new major stays in service instead.

Only the Server's database, roles and host access settings (`pg_hba.conf`,
`pg_ident.conf`, `postgresql.auto.conf`) are carried over. The default
`postgres` database starts empty, and a cluster with other databases is not
upgraded. Upgrades are offered only to installations that run the Alpine
PostgreSQL images Verity ships.

The upgrade keeps its progress in `postgres-upgrade.json` beside the update
journal in the Updater's managed directory. In two situations an operator has
to settle the volume by hand:

- **The record no longer settles.** A new upgrade request is refused with
  `operation-in-progress` although no operation is running, and other updates
  fail in preparation with "a PostgreSQL … upgrade is unsettled".
- **The record cannot be read.** Every update, repair and redeploy fails in
  preparation, and a rollback in progress leaves the database as it is and
  logs it.

In either case:

1. Stop the stack.
2. Check the data volume. Exactly one `<major>/docker` directory must remain
   outside the dot-directories, and it must be the major the PostgreSQL
   container is configured to run.
3. Remove the record.

The upgrade can then be requested again.

After a successful upgrade, the old cluster stays in the data volume as
`.verity-previous-<major>-<id>`. Remove it once you no longer need it. The data
volume needs free space for a second copy of the database, plus a quarter
again, while the upgrade runs. ADR 0008 D14 describes the procedure in detail.

The first release that carries the support list delivers a new Updater, and the
Updater that performs an update is always the one installed before it. A host
coming from an older release therefore receives its major's maintained image
with the update after that one.

Re-running the installer, or repairing with `verity-compose`, keeps the major an
existing installation runs: `deploy/bin/verity-postgres-image` reads it from the
PostgreSQL container, or from the data volume when no container is left, and
pins that major's image for Compose. It refuses to start an installed major the
release does not support, and it never blocks `down`, `stop`, `ps`, `logs` and
other diagnostic commands.

### Changing the support list

Every change below is a reviewed pull request against `deploy/postgres/support.json`,
and `node scripts/postgres-support.mjs check` must pass. Release builds also run
`node scripts/postgres-support.mjs registry`, which checks that each pin exists,
carries `linux/amd64` and `linux/arm64`, and ships the major it is filed under.

- **Ongoing maintenance.** Renovate updates the digest of each entry within its
  major. It never moves an entry to another major.
- **Adding a major.** Add its entry and the upgrade path from the previous
  major. CI starts the Server against every listed image, so the new major has to
  pass the same checks as the existing ones. CI also runs every listed upgrade
  path with real data: a full upgrade and release, a rollback after the switch,
  and a failed copy (`.github/scripts/postgres-upgrade-smoke.mjs`).
- **Changing the new-install default.** Change `newInstallMajor` and the image in
  `deploy/docker-compose.yml` together; `check` refuses a tree where they differ.
  A Renovate pull request that moves the compose file to a new major fails this
  check until the catalog has that major.
- **Announcing the end of support.** Set the major's `support` to `ending`. It is
  still maintained, and the status tells operators to upgrade. An `ending` major
  must offer an upgrade path, and it cannot be the new-install default.
- **Removing a major.** Remove its entry only in a release after it was marked
  `ending`. Hosts still on that major keep their image, are reported as blocked,
  and need the upgrade before they receive database fixes again.

## When the database stopped after a crash

PostgreSQL can stop with an error such as `No space left on device` when the
host disk fills up. Docker restarts it once under its restart policy, but stops
trying when that restart fails as well, and the Server then logs
`control-plane database not reachable yet (… ENOTFOUND postgres)` and restarts
in a loop.

The Updater checks the deployment's PostgreSQL once a minute and starts it again
only when all of these hold:

- no PostgreSQL of the deployment is running;
- exactly one stopped one is on the deployment's network, and it is not a
  predecessor that an image replacement keeps as `<name>-predecessor-<id>`;
- it exited on its own with a code from 1 to 127. A deliberate `docker stop`
  exits with 0, and one that runs out of time kills it with a signal (137), as
  does the out-of-memory killer; those are left alone;
- it has been down for at least a minute;
- at least 2 GiB are free for its data volume. The Updater can verify this only
  when that volume is a named volume in the same Docker volume directory as the
  deployment volume it mounts; otherwise it reports `unverified-space` and
  starts nothing.

The check runs in the Updater's exclusive queue, so it never overlaps an update.
Each change of its finding is logged as `[self-update] control-plane PostgreSQL:
<outcome>`; `insufficient-space` means space must be freed first, and
`unverified-space` that PostgreSQL has to be started by hand
(`docker start <postgres container>`) once space is available.

PostgreSQL recovers from such a stop on its own when it starts, replaying its
write-ahead log; the writes that failed when the disk was full are lost, and
earlier data is kept.

## The control-plane generation

Exactly one Server is the control plane, and PostgreSQL records which. Compose
sets `VERITY_CONTROL_PLANE_HOLDER_ID` for you; the managed Server inherits it,
because it replaces the Compose-owned container in the same slot. The value names
that slot, so keep it stable. A dedicated PostgreSQL session lock — not the name
— proves that exactly one Server process is active.

A second Server connected to the same database refuses to start, and says so:

```text
verity: refusing to start — another Server holds the PostgreSQL control-plane process lock
```

That is the fence working: two Servers writing to one database is the failure it
exists to prevent. Find and stop the other Server. The lock belongs to one live
PostgreSQL connection rather than to a table row, so PostgreSQL releases it
automatically if the Server is killed or disconnected. The replacement then
forward-fences any stale active generation before it starts schedulers or opens
listeners; no timeout or force switch is involved.


## Automatic backup preparation

Normal updates prepare backups for supported installer-managed systemd hosts,
including Compose installations adopted by the managed update pipeline. The target
release reuses installer provisioning for the configured destination (or
`/var/lib/verity/backups`), read-only PostgreSQL role and encrypted identity helper.
Existing installation IDs, CA keys, backup passwords and archives are preserved.
The release-owned one-shot has no network, a read-only root filesystem and fixed
host mounts. It shares the installer lock and refuses pending recovery or rotation.

The current Updater prepares and verifies these resources after read-only preflight
and before standby creation. Mount changes are checkpointed; a running old Server
keeps serving until normal guarded cutover. A failed preparation leaves that Server
active and the operation failed. Check update details, resolve the reported host
problem and retry the update; no installer rerun is needed.

For the first upgrade from an Updater predating this contract, the successor queues
one additional guarded replacement of the same release after companion handoff.
This gives the new Updater a preparation hook without letting the old release run
unrecognized host commands. The repair uses the normal journal, monotone generation,
standby checks and rollback. Completed repairs and terminal failures do not repeat
on every restart. An interrupted operation resumes from its journal.

Settings → Backup stays visible to devices authorized to read administrator backup
status, including when preparation is unavailable. Save and confirm the recovery key
there before captures begin. Host preparation never creates or confirms that key.
Hand-assembled deployments without a sealed installer identity continue updating but
cannot be provisioned automatically. Plain unmanaged Compose does not support app
updates; adopt it through the existing managed migration first. Hosts without systemd
need an explicit supported host migration rather than an automatic watcher setup.

### Host runtime service renewal

Updates can renew an older runtime service independently of devcontainer builder
maintenance. The update panel reports host runtime renewal and runtime registration;
the current Server keeps serving until normal activation. Renewal verifies the target
release independently before granting its runtime-only installer bounded host writes.
It reloads Docker to register runtimes and never automatically restarts the daemon or
running projects.

A failed renewal can report that the previous service was restored, in which case
retrying is safe, or that restoration could not be verified. For the latter, inspect
`journalctl -u verity-host-runtime` and the private host runtime transaction state;
re-running the Verity installer is the fallback after resolving the reported cause.
Do not delete transaction backups or old versioned gVisor directories as a workaround.
A successfully renewed, backward-compatible runtime service can remain installed even
if later update preparation or Server activation fails.

Older installed Updaters do not gain this behavior simply by selecting a newer image:
they perform runtime preparation before their own replacement. Delivery to such hosts
requires a qualified signed compatibility release or a separately authorized recovery
procedure. A schema bridge is not a runtime-service bootstrap. The runtime requirement
must not be removed to force activation.
