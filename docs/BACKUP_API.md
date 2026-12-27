# Backup administration API

These administrator-only routes implement setup, status and restore probes
of [ADR 0025](adr/0025-encrypted-backup-and-installer-recovery.md). They are
available when backup prerequisites are ready; the app's Backup settings use
them. Normal updates provision these automatically for supported installer-managed
systemd hosts, preserving existing identities, credentials and archives.

Every request requires a paired device and current installation administrator
authority. Project credentials and agent capabilities grant no access. Responses
use `Cache-Control: no-store`.

| Method and path | Request | Successful response |
| --- | --- | --- |
| `GET /api/backups/status` | None | Availability and, when available, configuration status |
| `POST /api/backups/start` | `{}` | `202` with `{ startedAt }` after reservation |
| `POST /api/backups/setup` | `{ sealTo? }` | `{ id, sealedRecoveryKey, expiresAt }`, or `recoveryKey` without `sealTo` |
| `POST /api/backups/setup/confirm` | `{ id, proof }` or `{ id, recoveryKey }` | `{ ok: true }` |
| `POST /api/backups/setup/cancel` | None | `{ ok: true }` |
| `POST /api/backups/key-replacement` | `{ reason: "lost" \| "exposed", sealTo? }` | As for setup |
| `POST /api/backups/key-replacement/confirm` | `{ id, proof }` or `{ id, recoveryKey }` | `{ ok: true }` |
| `POST /api/backups/key-replacement/cancel` | None | `{ ok: true }` |
| `PATCH /api/backups/policy` | `{ paused?: boolean, intervalMs?: number }` | `{ ok: true }` |
| `PATCH /api/backups/locations` | `{ remote: boolean }` or `{ localHistory: boolean }` | `{ ok: true }` |
| `POST /api/backups/remote/retry` | None | `202` with `{ ok: true }` |
| `POST /api/backups/probes/key` | `{}` | `{ id, publicKey, expiresAt }`, for one restore test |
| `POST /api/backups/probes` | `{ keyId, sealed }` or `{ recoveryKey }` | `202` with a key-free job record |
| `GET /api/backups/probes/:id` | None | Current or most recent job record |
| `POST /api/backups/probes/:id/cancel` | None | Job record after requesting cancellation |

Clients seal the recovery key as described in
[ADR 0041](adr/0041-sealed-recovery-key-transfer.md). The forms with a plain
`recoveryKey` remain for older apps. Status reports `sealedKey: true` while the
current key only ever travelled sealed.

Policy changes require at least one field. `intervalMs` is an integer from
3,600,000 (hourly) through 86,400,000 (daily); the default is six hours. Omitted
fields retain their values, including changes made during capture. Status includes
`intervalMs`, `paused`, the last successful backup and the last verified probe.
Retries start after 15 minutes and double up to the configured interval; restart
performs one overdue capture, never a run for every missed slot.

Configured servers advertise manual starts through the optional `manual` status.
`startedAt` is the active capture start in Unix milliseconds or null.
`nextAttemptAt` is the earliest automatic attempt including retry delay, zero
when immediately due on first setup, or null while paused. A manual start skips
this delay without changing the pause setting. It uses scheduled retention and
the six-hour limit. Success resets failures and starts the next interval.
The server continues after disconnect. Poll status for the outcome.

`availableBytes` and `estimate.bytes` are decimal strings. Free space and
`estimate` can each be null. `estimate.at` dates the last measurement in Unix
milliseconds. Optional `estimate.stale` flags a measurement from a prior
process, before the latest attempt or more than 24 hours old. Only the
reserve counts while the estimate is stale. Optional `manual.nearlyFull` independently flags a current reading below 10% free. Otherwise `insufficient` warns
when the estimate plus reserve would exceed
free space. The reserve is 64 MiB, on the server's own disk also a twentieth of
it, at most 10 GiB. Only a known reserve shortfall sets `blocked` and rejects a
start with 507. Capture still checks the current inventory against destination space.
`sameDisk` is true on a shared filesystem and null when uncertain.
Incomplete setup returns 400 and competing work returns 409. Neither counts as an attempt.

Operational alerts persist as fixed codes, clear when resolved and notify only
active installation administrators through the existing push sender. Repeated
checks of an unchanged delivered alert do not send another notification. Destination
and identity health checks continue while capture is paused; pausing stops scheduled capture,
retention and object collection, but never revocation publication. Disk pressure
reports an actionable warning and does not authorize additional snapshot deletion.
Missing generation catalogs or authenticated references stop maintenance rather than
risking deletion of recoverable history. Retired generation CA material and journal
entries are removed only when no retained snapshot needs that generation; signed
journal checkpoints preserve its sequence floor across interrupted cleanup.

Confirmed [key replacement](BACKUP_KEY_REPLACEMENT.md) starts a new repository and
key generation without re-encrypting historical snapshots. An exposed generation
is durably retired by the root helper before replacement publication; old local
CA material is deleted without claiming deletion of external copies. Live identity
rotation and device trust reset are separate required steps after exposure.

Hosts whose backup preparation has not completed return
`{ available: false, reason: "installer-required" }`. Servers released before the
gate was removed may still report `reason: "recovery-validation-pending"`; clients
treat any unknown reason as unavailable. A runtime initialization
failure returns `reason: "runtime-unavailable"`; ordinary server operation continues. An available
installation returns `available: true`, `configured`, and `alerts`; a configured
installation also returns `paused`, `intervalMs`, `lastSuccess` (Unix milliseconds
or null), `capturing` (true only while a capture runs), `keyGeneration` (non-secret,
increases with each confirmed key replacement), `lastProbe` and `probe`. A setup or
replacement confirmation for an offer that expired or was replaced returns 410 with
`{ error: "backup key offer expired" }`; only a new offer can succeed.

The optional `attempt` describes the most recent recorded capture. Its
`startedAt` is Unix milliseconds. A null `failure` means success. On failure,
`stage` identifies the operation and `reason` is a closed diagnostic code.
A scheduled reservation left unfinished by a restart reports an interruption.
For an incomplete backup, optional `failure.gitReason` reports the first
Git verification failure. Optional `attempt.gitChecks` includes up to ten
affected project UUIDs (`projectRef`), each with a `reason` and
`outputTruncated`. Resolve names only from the caller's visible projects.
Reasons are `timeout`, `signal`, `missing`, `not-executable`, `process`,
`connectivity` and `ok`. An output notice alone can accompany a successful
check. Failure events can include `gitReason` and `gitOutputTruncated`
without project identifiers or process output.

Older records may lack diagnostics. Never display unknown codes verbatim.
The PostgreSQL upgrade preparation stores its own `diagnostic` and `updatedAt`
so later captures cannot change the cause shown for a stopped upgrade.
Correlate the time with the server's `backup-capture-failed` event by `kind`
(`scheduled`, `manual` or `pre-update`). The event also names the error's class,
code and code location, never its message or file data.
A pre-update deadline can expire while waiting for another operation, before
any capture begins. This failure appears in upgrade preparation and the log.

Before the first successful backup, `stale-backup` counts from setup, so a fresh
setup does not report a missing backup. `lastProbe` is null until a complete probe succeeds, then
contains the authenticated repository, sequence and completion time. Optional
`lastProbe.capturedAt` gives the tested snapshot time in Unix milliseconds.
It describes
that snapshot, not later backups. `probe` contains the current or most recent job,
or null. A `probe-overdue` alert appears 90 days after the last successful probe,
or 90 days after setup when no probe has succeeded.

When the Secret Safe offers built-in storage, a configured installation also
returns `secretsKey`: `escrowedAt` (Unix milliseconds or null), `current`,
`replacedAt` (Unix milliseconds or null) and `refused`. The Safe encrypts its
master key for the recovery key and the Server stores that escrow in the
database, so every snapshot carries it. The escrow is refreshed after setup,
after a key replacement, at start, before every capture and, at most once a
minute, when the status finds it missing. `current` is false while the escrow
does not match the current key generation and recovery key or the last attempt
failed; the alert `secrets-key-not-escrowed` then appears, and an escrow for an
earlier recovery key is removed so later snapshots do not carry it. A gateway
that stores secrets but predates escrow reports the same alert. When the Safe
refuses the current recovery key, because it pinned another one under a key
generation at least as high or because the recovery key was replaced before,
`refused` is true and the alert is `secrets-key-escrow-refused` instead. This
happens, for example, when backup is set up again on a new destination whose key
generation starts over; removing `safe-escrow.json` from the gateway's state
volume on the host resets the pin, and the next escrow trusts the current
recovery key. A damaged pin file is reported the same way. `replacedAt` is the
time the escrow moved to another recovery key, reported for 30 days. The Server
derives it from its own escrow history, so it also shows a replacement the
administrator did not make, and a pin reset that moves the escrow to another
recovery key. `secretsKey` is absent when the Safe has no built-in storage.

Setup returns the recovery key once. The client must let the user save it and
require them to enter it again before confirmation. Do not persist it in client
settings, analytics, logs or navigation state. Setup expires after ten minutes;
starting again replaces the pending candidate. `expiresAt` uses Unix milliseconds.
Confirmation activates host-only backup state only after the key is verified and
the installer helper has supplied authenticated encrypted CA material. No
recovery key is stored in the host state or snapshots.

Confirmation and policy objects reject unknown fields. Mutating requests have a
16 KiB body limit. Invalid input returns 400, a non-administrator returns 403,
unavailable backup operations return 503, and operation conflicts or failures
return 409 with a generic error. The global authentication gate rejects missing
or revoked paired-device credentials before these handlers run. Clients must not
infer successful setup from a failed request; reload status before retrying.

This contract does not expose restore or device review yet.
These operations require their complete server and installer adapters.

## Restore probe jobs

Start accepts only a recovery key and selects the newest complete V2 snapshot
in the current repository by sequence. Only authenticated partial roots are skipped.
Until the first complete V2 snapshot in this repository, the probe can select
V1 by repository number and sequence. The selected data must authenticate. An invalid newest
candidate fails the job without silently falling back to an older snapshot.
A successful start returns `202` once the job metadata is durably recorded;
this is acceptance of work, not successful verification.

The job contains `id`, `installationId`, `status`, `phase`, `startedAt`,
`finishedAt`, `snapshot` and `error`, plus the record format version. Times use
Unix milliseconds. `snapshot` is null until selection completes. For both
`probe.snapshot` and `lastProbe`, an absent nested `format` denotes V1.
Compact verification records carry `format: 2` alongside repository and sequence.
The job's own record version is independent. A result must match all three
selection fields before it counts as verified. Phases are
`selecting`, `release`, `staging`, `identity`, `git`, `database`, `revocations` and
`cleanup`. V2 checks Git during staging before identity verification. Status is `running`,
`cancelling`, `succeeded`, `failed`, `cancelled` or `interrupted`. Errors contain
only `probe-failed`, `cleanup-failed`, `timed-out`, `interrupted` or null.
There is one bounded current/last record rather than an unbounded job history;
unknown or replaced IDs return 404, and malformed IDs return 400.

Only one backup/setup/probe operation holds the service's process and filesystem
operation lock at a time. A conflicting start returns 409. Cancellation is
cooperative and continues to hold the slot until resources have been removed;
once the final success commit begins, cancellation returns the current state.
Execution has a six-hour limit. Shutting down aborts active work and awaits
cleanup. Restart never resumes a probe: it cleans deterministic resources owned
by the validated installation/job IDs and marks unfinished work `interrupted`.
Failed cleanup prevents another start until cleanup succeeds.

The recovery key is passed only to active in-process decryption. It is never
written to the job record, snapshot, Docker environment or command, logs or
response. Request-body and execution references are released after dispatch and
completion; JavaScript strings do not offer guaranteed memory erasure. Clients
must apply the same memory-only handling used for setup confirmation.

`lastProbe` changes only after extraction/authentication, identity and Git
validation, disposable database import, revocation-journal inspection and
resource cleanup have all completed. Failures preserve the previous success.
Revocation findings remain findings: a successful probe never authorizes
restored devices or bypasses installer device review.

## Disposable migration worker

The server image exposes `backup-probe-migrate` as a separate one-shot command.
It reads `VERITY_BACKUP_PROBE_DATABASE_URL` and `VERITY_BACKUP_PROBE_SCHEMA`,
requires a `verity_probe_<32 lowercase hex characters>` database with no user
relations, and verifies the actual connected database name before migration.
The requested and resulting schema must exactly match the image's current
migration generation. It closes the connection and exits without starting the
control plane, scheduling work, or opening HTTP listeners.

The internal worker adapter selects the image digest and native architecture
from authenticated capture metadata. It mounts no live data, uses a read-only
root filesystem, and removes the worker on success, failure, timeout, or abort.
The internal database adapter provisions a separate throwaway PostgreSQL cluster
using the PostgreSQL pin bundled with the snapshot image. It requires a space
check on the Docker data filesystem before database allocation, generates separate random
credentials, waits for readiness, migrates through the pinned worker, and removes
the cluster and its anonymous volumes after import, including failed runs.
It publishes no database port and mounts no live volumes. The caller and worker
must share the configured private Docker network with the throwaway database.
The internal release-check adapter verifies a historical signed release envelope
with the official Sigstore release-workflow verifier. Its image digest, native
architecture, version and exact migration generation must match the authenticated
snapshot. Loading and verification have a bounded timeout and honor shutdown.
By default it loads the versioned `candidate-stable-v<version>-<architecture>`
artifact published alongside the release, rather than consulting the current
moving channel. Missing historical evidence fails closed; a republished tag that
names another image is rejected by the signed digest comparison. An envelope
loader may also be supplied for retained release evidence.
The production runtime composes these adapters for probe jobs.


The default capacity check runs a short container from the same pinned PostgreSQL
image with networking disabled. It reads available KiB on the image's data volume
using `df -Pk`, rounds the byte requirement up, and refuses insufficient or
unverifiable capacity. It uses no live mounts or database credentials and removes
the container and anonymous volumes on completion, failure, timeout, or shutdown.
The database estimate includes a 256 MiB reserve; staging space is checked
separately. This is a preflight estimate, not a reservation against other Docker
workloads consuming space concurrently.

## Full installer recovery

Full recovery is an installer operation, separate from these paired-device API
routes. See [Installer recovery](INSTALLER_RECOVERY.md) for explicit snapshot
selection, private key entry, restricted trial, device review, acceptance and
abort. The restricted runtime exposes only installer-local Unix-socket
administrator authentication and device inspection/review; it does not register
the normal application API or start background workers. Its short-lived recovery
session is consumed by completed device review and is never a paired-device
token. Ordinary server startup refuses a pending recovery marker.

## Planning a first capture

Use the installer-managed host directory. A separate mounted disk can provide
capacity. A copy on the original disk cannot protect against loss of that disk.
For host loss, keep a consistent off-host copy of the complete backup directory
as described in [ADR 0025](adr/0025-encrypted-backup-and-installer-recovery.md).
Keep the recovery key separately.

Before setup, estimate the sum of database size, retained workspace, session
and knowledge files and Git data, counting Git once. Exclude regenerable
dependency and cache trees. Leave room for encryption, retention and growth.
The destination check expects less, because backups are compressed and refer to
Git for tracked files, and adds the reserve described above. Database COPY text can
expand binary data and omits indexes, so on-disk database size is only a proxy.
Allow separate local space for frozen Git trees, an overlapping retry copy
and the host index. A restore test also stages all plaintext plus a 64 MiB
reserve and needs room for a disposable database.

Scheduled and manual captures have six hours. Pre-update capture has one hour including
queue time. Prefer a regular first capture before upgrading. The initial filesystem estimate
runs under the lifecycle barrier before opening the database transaction.
Inventory, Git ownership and COPY still share one repeatable-read snapshot.
The dedicated transaction's idle limit uses the remaining budget. Cancellation
discards the connection. A long snapshot can delay vacuum reclamation of dead
row versions until COPY finishes.

Each tree walk permits 50,000 visited entries. A separate million-entry
budget per walk counts descendants of already excluded trees. Exhaustion
records a warning and lower-bound sizes while retaining every excluded root.
The complete snapshot permits 50,000 exclusions and 50,000 combined manifest
paths. The writer budgets 7 MiB for paths and object references. The serialized
manifest must fit 8 MiB. COPY objects use a 768 KiB minimum except for the
final chunk per table and retain the 1 MiB maximum. Changed boundaries may
reduce reuse on the first run after updating. Path or manifest overflow still
prevents publication.

In Settings → Backup, confirm that the latest attempt succeeded and the last
successful backup time advanced. Check stored secrets separately. On a trusted
server, select Test restore, supply the matching recovery key and confirm
that Last test shows Passed for the new backup. The test verifies the newest
snapshot without replacing the running installation. Writable sandbox layers,
services running inside sandboxes, external custom mounts, regenerable caches
and dependencies, and agent gateway sign-ins are outside the backup.

## Remote copies

The optional `remote` object describes [Verity Backup](adr/0042-remote-backup-through-uplink.md).
It is absent while the subscription does not include it and it is off; clients then
show no such location.

- `enabled` is the switch. Switching it off stops uploads; existing remote copies
  follow the service's retention.
- `localHistory` is false when this server keeps only what the remote copy does not
  replace yet: the newest backup, everything newer than the last remote copy, and the two newest
  pre-update backups.
  Backups from an earlier recovery key are never uploaded and follow the normal
  retention. It needs `enabled`, otherwise the request returns 409 with
  `last-location`; switching the remote copy off restores the history.
- `blocked` is null, `new-key-required` or `server-update-required`. The first
  applies only to a recovery key from before sealed transfers, or one that arrived
  in the clear since. Before setup it is null when the host supports hybrid keys.
- `lastCopy` holds the commit time in Unix milliseconds and `usedBytes`, or null.
- `uploading` holds `uploadedBytes` and an estimated `totalBytes`, or null.
- `failure` holds a closed `code` and the time `since` which copying has failed:
  `unreachable`, `insecure-transport`, `not-entitled`, `quota-exceeded`,
  `new-key-required`, `not-post-quantum`, `service-error` or `local-error`.

Switching on returns 409 with the blocking code, or `not-entitled`. Copies are made
after each complete backup and after a device revocation. Failures are retried with
a delay from one minute to one hour; `retry` skips the delay. They never affect local
backups or server updates.

## Compact backup status

The optional `compact` object on the administrator status response describes
one attempt in the current process and key generation. It is absent after restart. Ignore missing or malformed details.
Use `capturing` for activity and `lastSuccess` for the last full success.
An `incomplete` failure and `incomplete-backup` alert indicate a partial
publication. Retry after remediation. Normal restore tests require a full backup.

- `direct` and `rebuilt` count file records processed directly and by frozen
  Git reference. `directBytes` and `rebuiltBytes` are logical decimal byte
  strings. Progress describes processed records, without a percentage.
- `excluded` counts exclusion records. `large` counts direct workspace and
  session files of at least 100 MiB, including ignored files. It does not
  classify Git ignore rules.
- `projects` counts project records processed near the end. `affected` counts
  distinct incomplete projects. `projectRefs` contains up to ten project UUIDs
  or snapshot ordinals. `reasons` contains distinct `unstable`, `unreadable`
  or `invalid-git` codes. Never forward raw warnings, paths or filenames.
- `estimate` is destination demand including colocated temporary and cache
  demand before reserve. `addedBytes` is gross repository growth from objects,
  blocks and manifests before cleanup, excluding local cache. Both use decimal
  byte strings and remain null until estimated or published respectively.

See [compact recovery](BACKUP_RECOVERY_CONCEPT.md#compact-storage-and-rollback)
for dependency reinstallation, verified volume moves and V1 fallback.
