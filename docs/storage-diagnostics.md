# Diagnosing storage growth

Use the authorized runtime diagnostic snapshot. The optional fields below live in
`storageReclamation`. Reading them does not walk a volume or request reclamation.
Earlier releases may omit entire sections. Missing evidence is unknown.

## Read the snapshot

1. Inspect `history.observedAt`, `capacity`, `reserveAlert` and `host`. Byte and
   inode headroom subtract the configured reserve and known reservations once.
   Negative values indicate a shortfall. `afterBuildSetup` subtracts the initial
   2 GiB build lease and `afterEstimatedBuild` uses the configured default estimate.
   These are alternative scenarios. Check the actual operation's estimate,
   dependencyCopies and live admission decision before starting a build or copy.
   Missing ownership or capacity evidence can still prevent admission.
   Compare each host root separately. Repeated filesystem identifiers indicate
   aliases. Never add host budgets or assume container device IDs match the host.
2. Check `dataVolume.round`, the last completed scan's time, unreadable entries,
   shared blocks, checkpoint errors and attribution coverage. The signed
   unexplained difference is filesystem used blocks minus the most recent
   measured volume allocation and checkpoint sample. Metadata, concurrent
   writes, other directories and missed objects can contribute. A scan spans
   time and cannot provide an atomic filesystem balance.
3. Inspect `dataVolume.complete.attribution` for up to 1,000 project totals and
   20 largest objects per category. IDs use the first 16 hex characters of SHA-256
   of a project ID or JSON path segments. First encounters carry the allocation
   of multiply linked files. Linked bytes are a subset, never a deletion estimate.
   Unknown owners stay unassigned. Version 1 unfinished volume scans restart once.
4. Compare `evidence.largest` with `history.egress`. Database and BuildKit amounts
   come from their own reports. Images are apparent sizes within the bounded
   retained sample. Egress stages and releases use the first 16 hex characters
   of their artifact identifiers. Each host scan has a two-second soft deadline,
   one second of kill grace and a 64 KiB input cap. Old helpers, stale reports,
   missing directories and invalid entries yield unknown. Allocations can overlap.
5. Check `evidence.blockers` and the recommended next check for each group.
   Reports can repeat for the same object. Only complete, unambiguous groups
   carry measured totals. A retry threshold is the earliest opportunity.
   A copy without a provable original names its hold: `retention ends <time>
   (first-seen)` or `(last-change)`, or `removal log unavailable`. The blocker's
   `eligibleAt` is the earliest such end, and `null` when any object in the row
   has no dated hold in the current pass. `last-change` counts status changes
   as well as writes, so a date that keeps moving shows the tree is still touched.
   Unknown age, missing references and stopped containers never establish safety.
6. Compare `evidence.cycles` with the hourly history. Check the cursor, pending
   work, interruptions, simulation flags and identity before comparing removals.
   A change in free space includes concurrent activity. Reported allocation,
   image estimates and net free-space changes must never be added together.
   Exclusive freed bytes require independent evidence.
   An hour's `cycles` counts completed rounds only. `coveredRounds` counts
   rounds that visited every session but deferred or interrupted some work.
   Each round counts once, and a covered round is never a completed cycle.
   Rising `coveredRounds` with zero `cycles` means the same work keeps
   failing. Check the worktree blockers for the cause.

## Example

An illustrative excerpt in bytes, with 91 percent occupied and no filesystem
reserved blocks, follows. The last three complete samples had 130, 110 and 90
bytes available, separated by 12 hours. Two session cleanup cycles finished
between the first and last observations.

```json
{
  "capacity": {"total": 1000, "available": 90, "free": 90, "unexplained": 110},
  "trend": {
    "state": "warning",
    "hoursToReserve": 36,
    "drivers": [{"category": "dependencies", "growth": 40}],
    "projectGrowth": []
  }
}
```

With a 30-byte reserve the remaining 60 bytes last 36 hours at the observed
rate. Inspect dependency proofs and active holds before considering any action.
A warning requires strictly decreasing free space across at least three
comparable complete observations over at least 24 hours, completed maintenance
in two separate hourly buckets, and estimated time to reserve of at most
168 hours. Active build samples, missing coverage and incompatible volumes
break comparison. Adjacent observations allow up to 30 hours for daily scheduling jitter. A complete sample older than 24 hours is stale. An unfinished
volume round older than 24 hours is flagged for investigation.

The journal retains at most 720 UTC hourly buckets for 30 days, up to 4 MiB.
Times inside buckets are Unix milliseconds. The latest volume observation wins
within an hour. Only the largest 20 projects are retained per observation.
Growth is available only for projects in both samples. Detail is discarded
first under pressure. A failed write leaves the previous durable sample intact.
Inspect the issue flag before relying on restart continuity.

## Separately authorized installation acceptance

- Record release tag, source commit, verified signed artifact and running image
  digest, helper versions, host boot identity and filesystem identifiers.
  Capture a baseline before changing anything. Record byte and inode headroom,
  reservations, session totals, current cursors and measurement gaps.
- For each preserved copy in the initial inventory, record its opaque identity,
  allocated and linked bytes, original inventory proof, local changes, active
  leases, locks, mounts, recovery requirements and last observation. Maintain
  one row per identity across observations. Keep absent evidence unresolved.
- Observe two distinct complete cleanup cycles and one approved managed restart.
  Verify progress resumes, histories do not duplicate and the same filesystem
  remains in scope. Classify each initial copy as confirmed removed, protected,
  failed or unresolved with its evidence and next check. Disappearance from a
  truncated list is insufficient.
- Repeat comparable builds through the effective retention windows. Record peak
  reserved capacity, post-cycle category changes and net filesystem movement.
  Investigate sustained growth, stalled scans and unexplained deficits before
  declaring stability. Preserve private changes and recovery material throughout,
  except trees the logged 14-day retention removes (see Automatic reclamation).

## Compare live snapshots without starting maintenance

Read the protected snapshot twice on the same server and volume. Keep the
release digest and capture times with the observations. Select the last row
for each collector in `history.progress`. Compare its `cycle` and `pass`
with the next observation. Times in this history are Unix milliseconds.
A matching pass means the report has been read again. It supplies no new
evidence of a failed attempt.

For example, a worktree pass can report 261 sessions, 198 visited and 67
pending. Four sessions are both attempted and awaiting retry, 63 are untouched
and 194 have a final visit marker. A final marker can include a protective
deferral. The independent cumulative `managedFirstVisits` counter (168 in this
example) excludes unmanaged layouts and retries. Membership can change across
passes. Use `roundPending` and `roundVisited` for current final-marker coverage.
Runner rotation tracks completed project requests across passes separately
from the completeness of any one usage measurement.

- Compare `at` with `due` and check `resume`. A timer due in 15 minutes
  should still be waiting after four minutes. A missing deadline for regular
  maintenance reflects variable scheduling. A retry threshold (`retryAt`)
  is the earliest known retry opportunity.
- Check `stop`, `progress` and `status` together. An overdue timer alone
  cannot establish a stall. Two due attempts without advancement of known
  open objects or of the volume cursor indicate a stall. New arrivals alone
  cannot establish progress. A checkpoint error or a dropped observation
  breaks continuity. Compare later attempts after a gap. The older
  `history.stalled` field still describes a volume round older than 24 hours.
- The journal keeps 32 passes per collector. It compares hashed object sets
  for up to 1,024 sessions or 1,000 valid runner projects. With missing scope,
  use the reported counts and obtain fresh coverage before diagnosing a stall.
  A volume scan has no known final entry count until traversal ends.
- Read `history.inventory.complete` alongside `partial`. Check age, unreadable
  entries, linked allocation, unassigned bytes and omitted projects. A partial
  sample has unknown remaining bytes. Each sample retains up to 20 project
  totals with categories. Growth compares two complete, idle observations
  on the same volume and capacity within 30 hours, without a recorded gap.
  Project deltas require reliable attribution and a matching ID in both samples.
- For each blocker, compare reports with distinct objects and measured objects.
  Follow `nextCheck` and inspect `unknownReason`. For missing references verify
  the original generation. For Git permission failures check repository read
  access. For runner ownership check the session mapping and unsettled turns.
  Project cache totals cannot identify the bytes held by a specific turn.
  `exclusiveUnknown` flags missing independent block evidence.
- A healthy current reserve can coexist with
  `history.build = {"status":"shortfall","shortfallBytes":11472973824}`.
  The estimate covers byte capacity only. Verify inode headroom separately.
  Missing pressure data yields an unknown estimate. The admission decision
  still belongs to the build service.

## Assessing preserved installations

Read `storageReclamation.worktrees.recoveryAssessment` through the existing
protected runtime snapshot. Reading a snapshot starts no work. The collector
reports retained copies it reached, up to 100 rows per session sweep. Check
`truncated`, `observedAt` and sweep coverage. A missing row proves nothing
about an installation. Group by the full identity and keep each copy separate.
The checkpoint carries observations across passes. Retries replace rows and
restart validation of the interrupted copy from its root. A saved observation
never authorizes a mutation.

| Status | Next check |
| --- | --- |
| legacy | Obtain an independently authenticated, generation-bound original. An identity-only receipt cannot identify the original activation. |
| missing | Check the protected archive and authorized historical backups for the exact generation and installation binding. |
| unavailable | Check access, mounts, malformed evidence, watcher limits and concurrent changes. |
| interrupted | Retry on a subsequent sweep within the normal budgets. |
| mismatch | Investigate local changes and preserve the copy. |
| verified | The copy matched its activation witness. Check live host holds separately. |

Read `reason` and `next` together. Missing or invalid receipts require
independent evidence of the original activation. Check permissions for access
denials, validate canonical paths for redirects and check server proof
configuration when absent. An installation made before archiving, without a
successful activation comparison, or with a failed archive write has no
server witness from that activation.

The live collector refreshes `hold` even when the proof replay is cached.
`reference` distinguishes a missing central inventory from a copy with no
matching reference. `blocker` describes the current hold. `recheckAt` is the
earliest end of the active clock. Other checks can still block removal.
A null deadline means no date is established. Older checkpoints can lack
these fields.

A matching live reference can establish redundancy. Differences from an
existing original stay protected regardless of age. For unmatched copies,
the first sighting lives in the worktree Git directory independently of the
sweep checkpoint. An interrupted pass keeps unvisited sightings. A missing
or corrupt journal restarts the window. The two-day continuity rule for idle
installations does not apply to preserved copies.

The broker observes sealed central workspace declarations before activation.
The helper can add missing command links when npm skipped unbuilt workspace
executables. A separate comparison accepts just the declared command and exact
relative target for an absent central entry. It records hashes of the link
and workspace target, the full activated tree, exact modes and original digest
in a create-only server archive. Each workspace has room for 256 records, each
with at most 64 added links. A failed or full archive leaves no usable new
evidence. The strict comparison for active retirement and preserved cleanup
receives no exception. Cache directories ignored by ordinary cleanup can still
cause a mismatch in the exact diagnostic replay.

The binding includes the original workspace path, identity, generation,
device, inode and birth time. A rename can preserve it. Reinstalling, copying
a matching tree or editing a receipt cannot establish it. Without independent
historical evidence, never backfill a record from local copies. The server
checks at most 400,000 entries per replay under a 20-second deadline and the
parent sweep budget. Mount changes, ambiguous links and incomplete reads
cannot result in a verified match.

`allocatedBytes` counts blocks once per inode within a copy. `externalLinkBytes`
is the subset with additional names outside it. `internalBytes` counts the
rest, including files with several names entirely inside the copy. Reflinks
can still share physical storage. When a receipt, archive or configuration
is missing, a metadata scan can report totals for up to 4,096 entries within
the same budget. Incomplete scans leave totals unknown. Each inode is
rechecked during the walk. These are observations over an interval, not an
atomic filesystem snapshot. A link can change after its last observation.
Never
sum across copies without deduplicating inodes. All rows retain
`protected: true` and `reclaimableBytes: null`. A separate live operation would
require explicit authorization, fresh authenticated evidence, exclusion of
active users and writers, checks for mounts and leases, and another complete
comparison immediately before any mutation.

## Automatic reclamation

Verity bounds every storage category it creates without manual steps on the
host. Each rule below runs on its own schedule, records its last result in the
runtime snapshot, and deletes nothing outside its stated conditions.

| Category | Rule | Where to read the result |
| --- | --- | --- |
| Shared dependency files | Activation hardlinks every unchanged file of the sealed central inventory, executables included. Only npm command targets (`.bin` link targets and `bin` / `directories.bin` of a package manifest) and top-level receipts stay private copies, because npm resets their mode. The session sweep links existing byte-identical copies the same way. | `storageReclamation.worktrees.sharedDependencyBytes` |
| Dependency trees without a provable original | An unmatched preserved copy without its original or an idle installation without a provable reference must pass both 14-day windows for first sighting and last change. Only idle installations require sightings no more than two days apart. Dry runs record no sighting. An unreadable or rejected live installation proof keeps an idle installation. Preserved-copy archive inspection runs only after the live decision and cannot change it. A copy that differs from an existing original is kept. Before removal, a create-only log in `<data volume>/dependency-removals/` records size, file count and every path that exists only locally, only in the nearest inventory, or with a different type or size. | `storageReclamation.worktrees.unprovenRemovals` |
| containerd leases | Every six hours the Server runs `ctr` from its own digest-pinned image in a helper container without network that mounts only containerd's runtime directory with its socket, read-only. Leases without any label that are older than seven days and do not belong to an existing container are deleted; containerd then collects the content nothing else references. Set `VERITY_CONTAINERD_LEASE_SWEEP=off` on the Server to turn the sweep off. | `storageReclamation.maintenance.containerdLeases` |
| Runner frame ledger | Hourly, rows of turns with a terminal frame, no running marker and no recovery fence are deleted once their newest frame is older than ten days. Each pruned turn keeps its terminal claim, so ingestion answers any later replay of the turn as a duplicate, also from a frame file the Runner supervisor kept longer. The walk follows the primary key in bounded batches. Transcripts, events and attachments are session history and are only deleted with their session. | `storageReclamation.maintenance.runnerFrames` |
| Devcontainer images | A protected build reuses its derived tag when the tag resolves to the image ID the Server recorded for its own successful build of the same project, tag and input hash. Image collection removes an untagged image only when its ID is recorded as a Verity build and no container or project references it, after one hour. Other untagged images are kept with the reason `unproven-untagged`. A project's last selected image protects it only while the project has a sandbox: a sleeping, absent or failed project resolves its image afresh on its next start, so only an explicit image override stays protected. Each repository keeps its two newest builds as generations. When no running container, selection or reservation uses any build of a repository, only the newest stays; older builds go after one hour. A stopped container keeps its own image but no rollback build beside it. | `storageReclamation.lastGc` |
| Runner turn directories | The Runner supervisor removes, hourly and in bounded passes, turn directories whose state is settled and unchanged for seven days, under the turn claim barrier and a free worker lock. | Supervisor `status` response, `turnRetention` |

Postgres reuses the space of deleted rows for new rows but does not return it
to the file system. The database stops growing instead of shrinking.

This retention is independent of `VERITY_DEPENDENCY_PROOFS`: the proof mode
decides only whether a verified proof may remove a tree early. A tree that a
proof shows to differ from its original is never removed by the retention.

A removal log is the only record of what an unprovable tree held. Keep the log
directory with the data volume backup when you need to trace a local edit.
