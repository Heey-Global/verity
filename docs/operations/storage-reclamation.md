# Automatic storage reclamation

Verity runs its existing Docker collector at startup, daily, and under disk
pressure. Before image collection it now reconciles session storage and retired
containers. Capacity admission requests one coalesced build-capacity pass before
retrying once; maintenance and unresolved build reservations still fail closed.
That pass runs only the steps that free build capacity, image removal and build
cache pruning, and does not wait for a running maintenance pass: the
maintenance steps talk to Sandboxes and helper containers and can take longer
than a waiting build may wait. An admission-triggered pass has a two-minute
wait bound; timing out does not cancel a deletion already in progress or admit
the waiting build. A build still refused after the pass reports what it
removed and how many bytes of images stopped containers keep, because a retry
alone cannot free those. Each completed pass logs its scope, duration and
per-phase durations (`docker gc pass complete`).

## Dependencies

`verity-dependencies status` recognizes a complete private npm installation or a
compatible installation reachable through Node's ancestor lookup. It compares
tracked manifests, lockfiles, workspace metadata and npm configuration against
the base checkout and rejects unknown workspace manifests. Workspace symlinks
alone do not count as installed dependencies. The pre-push hook uses this check. Existing pnpm installations require a matching installed lockfile; Yarn Classic installations require a successful read-only `yarn check --integrity --offline`. Unavailable or unsupported Yarn integrity checks fail closed. npm v1 source lockfiles are also recognized; this helper installs only npm projects and never changes the package
manager of another project.
When installation is authorized, `verity-dependencies install` reuses compatible
shared dependencies, or installs privately with lifecycle scripts disabled when
the dependency inputs differ. It never installs into another checkout.

Whenever a registered session is not running a turn and has no managed dev server or preview, collection compares private
`node_modules` files with their shared counterparts. Only byte-identical files
and matching links in compatible installations qualify. Local patches, unknown
packages, tracked dependencies, unknown build output and symlink targets remain
protected. A modified or unknown package protects the entire private installation,
preserving dependency resolution through locally patched transitive packages.
Matching relative links to different source trees also protect an installation;
matching link text alone is insufficient evidence. Nested private installations remain protected because their base-checkout
copies are outside Node's ancestor lookup. No package-manager migration is required, and writable files are never shared.

Activation shares the central inventory's files instead of copying them. Each
package file in the session's `node_modules`, and in workspace `node_modules`
trees, is a hard link to the inventory's file, which is made read-only first.
Directories, symbolic links and npm's top-level receipts such as
`.package-lock.json` stay the session's own, so tools can still create caches
inside `node_modules`, and module resolution is unchanged. A session therefore
adds its directories, not another copy of every package, and keeps working when
the inventory is later retired. Writing a shared file fails with a permission
error instead of changing every session at once; run
`verity dependencies install --private` to give the session its own writable
copies, for example before patching a package. If a shared file was already
made writable, the next `install` in any session that shares it withdraws the
inventory and fails once; running it again prepares a fresh inventory.
Executable files stay private copies, because npm resets the mode of command
targets whenever it links commands, and so do files in dot-directories directly
under `node_modules`, such as `.prisma`, which generators rewrite in place. Where the filesystem refuses a
link, activation copies that file and reports how many it copied. `install`
checks for shared files that were made writable again (`status` does not, to
stay fast): it withdraws the affected inventory so the next install prepares it
afresh. The edit stays in the session that made it, or, when other sessions still
share the file, in a preserved copy once that session installs again; another
session that shared the edited file keeps it until its own next `install` finds
it and activates the fresh inventory. An inventory that is already edited is never linked into
another session. The protection rests on permission bits: a process running as
root copies files instead of sharing them, and a file deliberately made writable,
edited and made read-only again is not detected.

Sessions activated before sharing hold private copies. While such a session is
in use, collection replaces each file that is byte-identical, with the same
execute bits, to the sealed inventory named by the session's receipt by a link
to it, and reports the bytes as `sharedDependencyBytes`. Edited, unknown and
already shared files, executable files, dot-directories and npm's receipts are
left as they are, as are sessions whose `node_modules` belongs to root. The conversion never runs with more rights
than the session has: a Server running as root performs it in a worker process
under the owner of the session's `node_modules`, and skips it when it can do
neither. A file that changes before its replacement is kept. A tree converted
this way, or activated before this release, is no longer recorded as unchanged,
so the next dependency change keeps it once as a preserved copy, which
collection then removes like any other.

Activating a new dependency version moves the session's previous installation
to `verity-dependencies-preserved/<id>` in the worktree's Git directory, as
recovery for local package edits. Once the replacement is ready, activation
discards the old copy if its activation record proves its package tree is
unchanged. Both this check and the collector's comparison ignore four tool
cache directories at the root of the dependency tree: `.cache`, `.vite`,
`.vite-temp`, and `.vitest-cache`. Regular files and links with those names
still count, as do files inside packages. The comparison before removing an idle session's active installation still checks these directories.

Collection can remove a preserved copy when its receipt or saved workspace
reference identifies a central installation and the package trees match byte
for byte. A copy without a receipt, or whose named installation is gone, is
compared with the project root's `node_modules` and the eight newest sealed
central installations instead, and is removed only if one of them matches; the
receipt file itself is not compared.
Workspace links in the copy can differ from their central counterparts
because activation rewrites them. Existing command links keep their original
targets, so a retargeted command link is held. Normal rotation protects central installations referenced
by preserved copies from any worktree of the project. Once the last copy
referencing an installation is removed, normal rotation can reclaim it.
Held inventories remain subject to the filesystem capacity reserve and sit
outside the rolling snapshot count so an unchanged outgoing installation can
still be replaced.
Rotation also protects the outgoing installation while activation decides
whether to keep a recovery copy.
If rotation reports an inaccessible recovery path, restore access to the
original directory and receipts in the named worktree before retrying. An
inventory-full message identifies available recovery copy paths. Recovery
copies in standalone repository checkouts opened into a session can be
inspected and discarded from that checkout with the same commands.

Copies with differences, or that match no reference, are reported as recovery
holds with a named reason such as `Preserved dependencies have no installation
receipt and match no reference`. The observation journal is diagnostic only. Age and missing
evidence never authorize automatic deletion.

Run `verity dependencies recovery` in the relevant session checkout to list
copy IDs, allocated sizes, and the available evidence of package changes since
activation. Older orphaned copies may report an unknown status because they
have no usable activation evidence. Inspect or recover any package edits you
need before running `verity dependencies recovery discard <id>`. That
command permanently removes the selected copy from this checkout's recovery
directory.

After three days without a turn, a session's private top-level `node_modules`
becomes eligible for comparison against the exact central installation named by
its receipt. A legacy installation without a receipt, or one whose central
installation is gone, can qualify by matching the base checkout's installation
byte for byte. Without either reference the installation may be the only copy
and is held as `Private dependency reference is unavailable`. Lockfile-declared workspace links
may point to their own checkout's canonical declared workspace directory when
the local and reference lockfiles agree, all three root manifests (session,
reference and base checkout) declare that direct `packages/` or `apps/` workspace,
and its canonical package manifest name matches the link's package slot in all
three checkouts. Custom target redirects, aliases and internal `file:` links
outside these declarations remain held.
Workspace command links added only in the session's `.bin` directory also remain
held when absent from the reference: restoring workspace package links alone
does not restore those command links.
Missing reference installations,
local edits, unknown files, invalid receipts, tracked files and symlinked roots
keep it in place. Workspace links are restored only after verified removal, so
workspace imports keep resolving to the session's sources until it installs
again. Source files stay; retiring a whole worktree still needs a week of
idleness and a closed or merged pull request.

A held dependency graph also protects its worktree from retirement, including
preserved workspace links. `verity-dependencies-recovery.json` in the worktree's
Git directory records the hold durably with the first observation, a bounded
sample of paths and reasons, total hold count, sampled allocated bytes and an
explicit completeness flag. The marker is at most 128 KiB and contains at most
100 entries; truncated entries and incomplete filesystem observations are labeled.
Runtime diagnostics also expose at most 20 validated `dependencyCopies` activation
snapshots. Each includes the observation time, whether sharing was enabled, actual
copied file and byte counts, and the free-space/inode admission inputs and reserve.
These historical snapshots explain full-copy fallback; they are not current free
space or deletion authority. Receipts larger than 128 KiB, symlinked receipts and
invalid numeric or timestamp values are omitted.

Runtime diagnostics expose `recoveryHolds` with the count, sampled bytes, oldest
observation and completeness. Sampled bytes are a lower bound when incomplete,
and deduplicate hard-linked files within each session measurement; they are not
an estimate of reclaimable disk space. Observation never follows symlinks and
stops with the pass budget. Dry runs neither remove copies nor write markers.

Each session pass logs `session storage pass complete` with its duration,
whether it reached every project, what it removed, its most frequent blocker
reasons and its session coverage: how many sessions existed, how many it
reached, and how many of those it skipped because a dev server, preview, spawn
or teardown held them, because they have no recorded activity, or because a
turn or move was running. A pass stopped by its one-minute budget continues
after the session it was working on, and starts again on its own 15 minutes
later, until one pass reaches every project; it no longer waits for the next
daily or low-disk maintenance pass. A failure on one preserved copy no longer
keeps the other copies or an idle session's private installation in place. A dev
server or preview holds back only its own session's pass. A public share holds
the session it names, or the session its dev server previews; a share naming
neither serves the main checkout and holds no session worktree, and a share
whose dev server cannot be resolved holds every session. Sessions whose
worktree lies outside the project's `.verity-sessions` (Documents sessions and
other layouts) are skipped before any claim and counted as `unmanaged`;
Documents sessions are expected there, while any other layout is still reported
as a blocker. Because one pass covers only what its budget reaches,
`worktrees.cycle` sums passes, sessions visited, removals and removed dependency
bytes since the last pass that reached every project. In a running project a
session is collected under its own hold only: turns in other sessions of the
project do not defer it. Sleeping projects and the orphan pass still use the
project-wide mutation, since only they need a maintenance sandbox for Git.

## Low-disk warning

When less than 30 GiB are free on the disk holding the Server's data, the
session list carries the server-level notice `storage_low` ("Disk almost full —
N GB free of M GB …"), which the app shows above the list. It follows a sealed
secret store and precedes Updater notices, since a full disk stops the database
and every session with it. The Server measures the disk at most once a minute.

## Data volume breakdown

The maintenance pass also measures where the Server's data volume goes. It never
deletes anything. Each run walks the volume with `lstat` for at most 20 seconds
and 250,000 entries, then resumes where it stopped: in the same maintenance pass
the next time, or on its own 15 minutes later while the round is unfinished. A
breakdown is published only when a whole round has finished; until then the
previous one stays in place with its own timestamp, and an unfinished round is
never reported as zero. Runs are sequential and stop at shutdown.

While the Server is demonstrably quiet, the next run follows after 5 minutes
instead of 15, with the same 20-second budget. Quiet means: no build of this
Server holds, awaits or is being granted build storage (including one waiting
out builder maintenance), no session start is still in flight (a start that never reports its end stops
counting after 30 minutes), the one-minute load average is below 1.5 per host CPU and the
event loop was busy less than 30% of the time since the last check. A missing
or failing signal is never quiet. The early continuation also requires that the
previous run stopped at its budget, made progress, did not fail and wrote its
checkpoint. When a run ends only builds and starts are checked; load and event loop are
judged when the pause ends, so the run's own work does not count. If the Server
is not quiet then, the run waits out the regular 15 minutes. A `quiet` schedule
in the diagnostics is therefore confirmed only at its next run. A quiet run yields at its next safe point (every 256 entries) once a build or
session start begins, or once that check fails, and the following run keeps the
regular spacing. A quiet run also pauses at its next safe point, at most once a second, on
exceptional pressure: other work taking at least 80% of the CPU time the scan
leaves and at least a quarter of all CPU time, in two one-second windows in a row (host CPU time minus the Server's
own, so the scan's own load does not count however few CPUs the host has), or
an event loop delay of at least 100 ms at the 95th percentile. Delay rather
than utilisation is watched because the scan keeps the loop busy but yields
between entries: sampled every 20 ms, p95 per second read 21 ms when idle and
at most 24 ms during a 20-second scan. The CPU threshold sits just below what four
CPU-bound processes took next to a scan on four CPUs (83-93% of what the scan
left). The scan's own reading could not be calibrated in a gVisor sandbox: the
sandbox kernel's work for the scan is not charged to the Server, and a scan
alone read anywhere from 21% to above the threshold. There the load average
reads zero, so no quiet run starts; elsewhere the reading must be confirmed in
operation. CPU time spent waiting on storage or stolen by a hypervisor counts as
left to others. CPU times are the host's, so other containers on the same CPUs
count as foreign load. Where `lastRun.cause` keeps reading `cpu` without other load,
quiet runs fall back to the regular spacing. A signal
that cannot be read, or a loop too blocked to sample its delay, also pauses the
run. Regular runs are not watched. The round and its checkpoint stay as they
are, and the next run follows the regular spacing; `lastRun.cause` in the
diagnostics names what paused the run.
Other maintenance intervals and finished rounds are unaffected.
`storageReclamation.dataVolume.schedule` shows the spacing (`quiet` or
`regular` with its reason), the next run and the last run's duration, entry
gain and how it ended.

Entries are grouped by their path on the volume. These categories describe
locations, not deletion eligibility: dependency paths can contain unique edits
and remain protected by recovery holds until verified.

- **Regenerable:** `node_modules` in project and session checkouts (including
  nested ones), preserved dependency copies, the central dependency store,
  runner package caches and `cache/` in session homes.
- **Protected:** session and project sources, Git data, session homes outside
  `cache/`, turn data, other runner state, knowledge, document archives, backup
  state and build staging.
- **Unattributed:** any other top-level entry, listed by name with its size
  (the ten largest).

The walk counts allocated blocks, counts a file with several hard links once
and reports the further names as `sharedBytes`, mostly what sessions sharing
their dependency files would otherwise hold as copies. It never follows symbolic
links and does not enter another filesystem mounted inside the volume. A root that disappears or is replaced during a round starts
the round over. An entry or directory the Server cannot read, such as a
sandbox-private home, is counted as unreadable and its contents are left out;
the breakdown and the capacity sentence state how many. After 500,000 files with
several hard links the walk stops remembering them and marks the breakdown
approximate. The totals are estimates of a tree that changes while it is
measured. They cover only the data volume: Docker images, containerd, native
BuildKit and host paths such as Egress staging or host CI runners are not part
of it. Runtime diagnostics expose the latest breakdown and the progress of the
current round as `storageReclamation.dataVolume`. The round is checkpointed on
the volume after every run and resumed after a restart. `checkpointWrittenAt`
is the last successful checkpoint; `checkpointProblem` keeps the latest fault
with its time, kind (`restore`, `root-changed` or `write`) and cause, such as
`oversized`, `schema` or the changed root identity (`device`, `inode`,
`birth`), until a later fault replaces it. `checkpointIssue` marks only the
current pass.

A refused build and the low-disk warning add one sentence with the regenerable,
protected and unattributed bytes and the time of the breakdown. When the
regenerable bytes are smaller than what the build is missing, the refusal says
that reclaiming them cannot cover the shortfall and names the largest category
that is not regenerable. Without a finished breakdown it says so instead.

## Runner package caches and retained execution data

The managed spawn broker gives each project runtime one npm download cache at
`package-cache/npm` below its runner runtime directory. All supported backends
use that project cache, including planning and knowledge-isolated execution.
Projects do not share caches with each other. This changes npm's download cache,
not `node_modules`, dependency resolution, registry credentials or package-manager
selection. General XDG caches, backend state, authentication and transcripts stay
inside their existing session/isolation boundaries. The runner does not otherwise
configure a private pnpm store or Yarn cache; their defaults remain unchanged.

Scheduled collection and manual reclamation negotiate cache-maintenance version 2
and turn-ownership version 1 with the supervisor, and admission-fence version 1
with the broker. Older active runtimes remain explicit unsupported blockers.
New turn claims atomically persist the Verity session identity; this is distinct
from a backend conversation identifier. Legacy ownership is resolved from
Server running-turn identities or immutable ingested-frame bindings, with exact
matching of any local start-command and runner-instance identity. Conflicts and
missing evidence never imply settlement.

Live collection scans at most 256 turn-directory entries per request. The
supervisor retains one bounded continuation with a five-minute inactivity timeout.
The Server schedules coalesced one-second follow-up passes, prioritizes unfinished
inventories and rotates regular projects after a deadline. Passes remain bounded
and sequential; Server shutdown cancels follow-up scheduling.
Incomplete scans cannot delete legacy caches. New turn admission invalidates a
scan, and the final broker transaction excludes concurrent claims. A verified
unsettled turn blocks only its owning session. Unmapped ambiguous turns retain
all potentially affected legacy homes, while independently leased shared-cache
maintenance can proceed. Missing-state counts stay visible in diagnostics.

For known inactive sessions, collection removes only
`session-homes/<session-hash>/cache/_cacache`. It acquires the same cross-process
session-home lease as turn admission and rechecks live ownership; a busy home is
retained. Unknown ownership, unsafe paths, symlinks and unsupported broker
versions produce blockers rather than deletion. Files outside `_cacache`,
including private backend caches and session history, remain intact. Archived
known sessions are included; unknown home hashes do not establish deletion. A
turn whose owning session cannot be resolved no longer withholds every session:
the known sessions without a turn in flight stay eligible, and a home any live
process holds is retained through its lease. Homes no known session owns are
retained and reported once per pass, with their count
(`unownedSessionHomes`). After reclamation the broker measures them read-only on
its own bounded budget (`unownedHomeUsage`, per runtime in the runner samples):
measured homes, allocated bytes and the share under `cache/`, homes unchanged
for 30 days and their bytes, the oldest and newest change, and how many have a
`<session-hash>.deleted` marker. It walks the homes as the agent identity that
owns their contents. Each pass continues where the previous one stopped, or at a
random home in a fresh process such as the offline helper; a home too large for
a whole pass is counted as `oversized` and skipped. `complete` is false until
one pass covers every home. The Server cannot read runner runtimes itself, so
the volume breakdown shows them as unreadable.

A sleeping project with no supervisor listener can use a short-lived trusted
sandbox helper without waking its project. This fallback requires the project
lifecycle and preview/storage barriers, fresh idle/session/turn checks, a complete
Docker consumer inventory, the trusted managed default image and no explicit
project image override. Active, special/control-plane and unknown runtimes do not
qualify merely because their socket is absent. Unknown consumers or live leases
retain data. The helper mounts only that runtime subtree, has no network, uses a
read-only root filesystem and bounded resources, and invokes the broker's fixed
maintenance operation. It independently holds an exclusive runtime admission
flock plus home/cache leases. Brokers and their surviving children inherit the
shared admission fence; normal starts wait while offline maintenance owns it.
Project lifecycle admission also checks for unfinished helper containers after a
Server restart, protecting older toolkits that lack the fence. Transport failure
leaves a running or unverified helper and its fence intact. Helpers confirmed
stopped after successful valid results are removed without volumes. Failed work,
invalid results and lost start/wait replies retain at most one verified terminal
helper per project for diagnosis. Scheduled GC and later maintenance attempts use
the same retention check under lifecycle and storage barriers, including result
collection. Removal never forces a running container to stop.

The helper imports and calls the broker's offline operation in one Node process;
it does not keep a second Node runtime alive just to launch maintenance. Its
512 MiB memory/swap ceiling and 128-pid limit bound resource use; the external
25-second timeout remains unchanged.
Failures back off independently per project, from five minutes up to one hour;
success resets that delay. Pre-helper runtime-state refusals remain immediately
retryable. Retry state is in memory and resets when the Server restarts.

Helper failures include the phase (`create`, `start`, `wait`, `inspect`, `logs`
or `response`), configured `memoryBytes` and `pidsLimit`, and an exit code when
known. Output byte count and an allowlisted `reason` are included when logs are
available, in reports and Server warnings. Reasons distinguish broker import or
capability failures, invalid requests/responses, a busy runtime, maintenance
failure, timeout and resource unavailability. The exact tini `exec timeout failed:
Cannot allocate memory` diagnostic is classified as `resource-unavailable`;
it does not establish that the container memory ceiling caused the failure.
Exit 137 alone is not proof of OOM. Unknown output remains `unknown`; raw output,
exception messages and private paths are never forwarded. `cleanupFailed=true`
marks a secondary cleanup failure while preserving the primary diagnostics.

### Recovering stopped maintenance helpers

Cache-helper retention requires the exact project/component labels, managed name,
matching list/inspect image identity and a known terminal state and timestamp.
Created failed-start containers require verified creation time and are removed
without retaining them: they have never run and would otherwise keep project
admission fenced. Their failure phase remains in bounded reports. Exited/dead
containers use finish time. The newest verified completed-run evidence is retained,
with a deterministic ID tie-break. Older verified helpers are removed non-forcibly without volumes,
including helpers left by older releases. A zero exit code alone is insufficient
to establish a valid result; leftover zero-exit helpers remain diagnostic evidence.
The last retained helper may expire under the existing seven-day GC policy;
other stopped-container grace periods are unchanged.

Running helpers, ambiguous identity or timestamps, failed inventory, and removal
errors prevent further helper creation. These produce
`maintenance-helper-retention-blocked` or a cleanup failure rather than continued
accumulation. Protected unknown runs can temporarily prevent the numerical bound.
A disconnected wait is reconciled only after fresh inspection proves termination.
The existing per-project retry backoff remains unchanged. No manual deletion is
required for this scheduled convergence, and general container/volume pruning is
not a substitute for verified ownership and lifecycle checks.

After an authorized rollout, compare a read-only baseline with fresh cache and GC
`observedAt` reports: helper counts and terminal states per project, retained last
failure, cleanup blockers, selected image/runtime, image pins and filesystem
used/free bytes. Verify an actual successful helper result separately from fewer
containers. Pin estimates overlap shared image layers and do not establish
reclaimable or reclaimed bytes. Startup ENOMEM still requires evidence from the
same runtime and configured container/host limits; neither that message nor code
publication establishes a fix or host OOM. Live pulls, restarts, reconciliation
and cleanup require separate authorization.

### Helper resource budget

Maintenance helpers run under the project runtime (gVisor). Docker counts that
runtime's own host threads against the container's pids limit and charges its
memory to the container's cgroup. Helpers limited to 32 pids and 256 MiB failed
before Node started, with `[FATAL tini (2)] exec timeout failed: Cannot allocate
memory` (classified as `resource-unavailable`), and reclaimed nothing. Helpers
now run with 128 pids and 512 MiB, which matches other long-lived helper
containers and stays well below a project sandbox. Failure reports include the
bounds in force. If `resource-unavailable` recurs under these bounds, gather
evidence from the same runtime and host before raising them again.

### Build storage estimates

Build admission reserves an estimate per attempt. It uses, in this order: for a
build without cache, the measured peak of earlier such builds of the same
project and image tag; a value derived from the project image size; or 24 GiB by
default. A free-space
reserve is kept on top, so the
estimate covers the build's working space, not what is on disk now. An attempt
whose end is unconfirmed keeps its estimate reserved until the host confirms the
end. Diagnostics list `reservedBytes` separately from measured allocation and
from estimated reclaimable bytes. Never add these figures together, and never
read a reservation as allocated bytes.

The Server records how far each successful build without cache drew free space
down: the level at admission minus the lowest two-second sample until the build
ended. Such a build (the app's "Rebuild") writes every layer again each time, so
one is comparable with the next. The Server keeps the five most recent peaks per
project and image tag for 90 days, in `build-storage-peaks.json` beside the
`build-storage` directory, and admits the next build without cache of the same
tag for the largest of them plus a quarter and 2 GiB, and at least 4 GiB. A
build that drew less than 1 GiB is not recorded: it wrote where the samples do
not reach. A
failed or interrupted build stopped short of its peak, so it never lowers an
estimate. It raises one when it drew more than every recorded peak, which
corrects a history that reads low after a build was stopped by the reserve
check. A cached build is never measured or admitted this way: how much it writes
depends on what the cache still holds, so it keeps the image-size heuristic, as
do another tag, another project, and a missing, oversized or malformed history.
Deleting the file is safe and returns every build to that heuristic.

A recorded peak includes whatever else changed free space during the build.
Concurrent writes make it read high, which only widens the estimate. Space
released by other work makes it read low; the margin and the live reserve check
during the build cover that case. To check an estimate independently, sample the
filesystem's used bytes and the BuildKit and Docker allocation before a
representative protected build, every few seconds during it, and after it, and
compare the peak increase with the reserved estimate. Change the fallback
settings only from repeated measurements like this, not to make admission pass,
and keep the free-space reserve.

### Reading a refusal

A refusal states the measured free space and the total it would need, then
names each part of that total once: the operation itself, an image build in
progress, earlier build attempts whose end is unconfirmed, and unsettled
dependency operations. Each is held at its full estimate until it ends, since
how much of it was already written cannot be established. The host reserve is
reported separately. For example:

```text
Build storage admission rejected: available 43 GiB and 51475107 free inodes;
requires 21 GiB estimated growth plus 10 GiB reserve and 1130000 free inodes.
Estimated growth: 18 GiB for this operation, 3 GiB for dependency operations.
```

The Sandbox page of the app shows these figures instead of the message, with the
message itself under "Technical details".

### Reclamation after a refused build

A build that is refused for lack of space runs one bounded reclamation pass and
then asks again against fresh measurements. That pass treats the refusal itself
as disk pressure, whatever the free-space threshold of the periodic pass says: a
build can need more than that threshold leaves. It therefore keeps one image
generation per repository instead of two and prunes all unused build cache
instead of only entries past the age limit.

Under that pressure a project's stopped sandbox or relay is removed after one
hour instead of 24, and only when every other condition already holds: the
project is sleeping, paused or failed, has no explicit image override, and a
newer image in the same managed repository replaces the one the container pins.
A container that was only created keeps its full wait, since a provision may be
between create and start. A relay goes only once no sandbox of its generation is
left. Images a remaining container references are kept, so a wake or rollback
never loses the image it needs. If the build is still refused, the refusal says
what the pass removed and what it had to keep.

### Offline cache policy and reporting

Offline reclamation can clear a known home's regenerable cache despite ambiguous
historical turn state only after proving no consumer can write and acquiring the
exclusive runtime fence. It does not alter the turn state or claim settlement.

The embedded Server's `runnerCacheMaxBytes` setting defaults to 4 GiB per project.
For the Server entrypoint, set `VERITY_RUNNER_NPM_CACHE_MAX_BYTES` to a positive
safe-integer byte count to override the target; unset or blank uses the default,
and invalid values prevent startup.
When the shared npm `_cacache` allocation exceeds that target, collection clears its regenerable
`_cacache` under exclusive maintenance access. Cache users hold shared leases;
maintenance does not interrupt users, and new users cannot enter destructive
maintenance. An active writer defers cleanup and remains visible as a blocker.
The target is a maintenance threshold, not an instantaneous disk quota: an active
project can exceed it until a safe collection pass. `npm cache verify` alone is
not used as a size cap. Cleanup never forces an install or changes a lockfile.
Other entries in the shared npm cache, such as `_npx`, are retained. Their presence
keeps the reported shared allocation unknown/incomplete with an explicit blocker;
eligible `_cacache` cleanup can still proceed independently. The target does not
bound these retained entries.

Runner cache reports expose remaining allocated bytes, removed allocated bytes,
legacy-cache removal counts, shared-cache cleanup counts and blockers. Missing or
partial measurements remain unknown/incomplete. These file-allocation figures
are separate from filesystem free-space change and cannot establish an exact
host-disk saving in the presence of shared allocation or concurrent host activity.
Collection is bounded and sequential; unavailable or unsafe runtimes and inventories
that exceed request limits remain explicit blockers.

Maintenance failures use allowlisted codes in `storageReclamation.runnerCaches.blockers`:
`supervisor-access-denied`, `supervisor-unavailable` (missing socket or no listener),
`supervisor-timeout`, `unsupported`, `supervisor-rejected`, `invalid-response`,
`turn-inventory-unavailable`, `turn-ownership-unknown`, and the corresponding
`broker-access-denied`, `broker-unavailable`, `broker-timeout`,
`broker-invalid-response`, or `broker-rejected` codes. Unrecognized failures are
reported as `unclassified-failure`; arbitrary peer blocker text is withheld as
`unclassified-cache-blocker`. Exception messages, state contents and private paths
are not copied into these diagnostics. Older peers without structured evidence
can still produce an unclassified refusal.

`turn-ownership-unknown` includes bounded `missingState`, `invalidState`, and
`unsettledWithoutSession` counts. A valid unsettled state without a session
identifier is protected just as a missing or invalid state is. Settled states
need no session identifier. These counts explain a refusal; they do not prove
that a turn is abandoned or authorize deletion. A sleeping project's unavailable
supervisor does not cause the collector to wake it; the separately fenced helper
reuses broker validation and leases.

Deleting a session already queues durable cleanup outside session foreign-key
cascades. The existing worker retries broker cleanup, which fences the deleted
session, waits for its children and acquires its home lease before removing the
home. Cache collection reuses that lifecycle rather than treating an unrecognized
home as a deleted session. Archiving or long idleness alone does not delete a
whole session home.

`runners/<project>/turns` contains persisted execution requests, state and events.
There is currently no scheduled age/size retention for these turn directories.
This package-cache collector does not remove them or introduce transcript
retention. Their lifecycle needs a separately approved policy that preserves recovery and
execution evidence. Settled-turn retention remains disabled. A future policy
must require Server acknowledgement of durable terminal ingestion/fencing and
retain a terminal tombstone or permanent pruned-turn index: deleting the whole
turn directory could otherwise let a retry execute the same turn identity again.
Local settled state and age alone are insufficient.

Maintenance prepares a missing trusted default sandbox image on demand. It uses
only the selected repository digest, verifies the local identity after download,
and reserves the reference against image GC until helper use finishes. Cache
maintenance and sleeping-worktree maintenance share preparation; retained Git
template containers continue to supply their own image. Downloads run before
project mutation locks, share work for the same digest, and run sequentially.
Preparation has a 30-second caller deadline (including queue time); the last
cancelled caller aborts and drains its download before releasing the reservation.
A later pass retries after a failed preparation. Server shutdown cancels downloads
and drains active cache and worktree maintenance.

Image failures report `image-unavailable`, `image-preparation-failed`,
`image-preparation-timeout` or `image-preparation-cancelled`, rather than claiming
an unsupported broker. Preparation never substitutes an older sandbox or wakes a
project, and preserves all ownership and idle checks. Publication of an image
does not prove local availability: after an authorized rollout verify the selected
sandbox digest, its local availability and a fresh maintenance `observedAt`.
No separate Docker toolkit image is required for this helper; the sandbox must
contain the matching broker. Existing running runtimes still need supported
reconciliation to gain new capabilities.

Rollout requires both the Server release and the matching sandbox toolkit/broker.
An older active broker cannot perform the new maintenance protocol; the Server
reports that state instead of falling back to direct filesystem deletion. After the usual release
and production promotion, verify the installed sandbox version, cache paths,
activity blockers, remaining cache allocation and filesystem change. Capture a baseline and post-rollout observations of sleeping-helper attempts,
legacy-cache count and allocated bytes removed/remaining, shared-cache allocation,
unknown-home and turn blockers, turn-directory count/allocation, stopped
helper/image pins, and filesystem used/free bytes. Compare growth again after
24 and 48 hours. Verify capabilities of existing custom and default runtimes,
not only the Server version. Rollback disables the new maintenance path and
preserves additive identity metadata; removed npm download caches regenerate on
demand. A successful code test does not establish live host reclamation or a
converged growth trend. Release publication, promotion and deployment require
their normal approvals.

## Worktree lifecycle and recovery

Collection claims the session turn lock and project mutation barrier, excludes
meeting jobs, moves, and sessions running a managed dev server or preview, and
rechecks activity. A server or preview holds only its own session's worktree;
other idle sessions of the same project are still collected. A project
deletion or a session being created holds the whole project, and the pass over
orphaned worktree registrations waits while any server or live public preview
runs in the project.

A public share counts as live while it is being created or revoked, or while
its connector runs without the offline page. An active share whose sandbox
stopped or was replaced keeps its link with an offline connector until it
expires or the sandbox returns; it reads no worktree, container or cache and no
longer holds project-wide storage work. A connector whose state cannot be read
counts as live. Preview reconciliation also removes connector containers whose
share this installation records as ended; a connector without any record may
belong to another installation on the same daemon and is kept.

Worktree registrations outside the sandbox checkout are never collector-made;
they are ignored instead of failing the project's whole registration list. A
project without a Git directory has no orphan pass. A failed or absent project
whose sandbox container is gone reaches Git through a maintenance image, as a
sleeping one does.
Source and Git metadata stay intact while regenerable dependencies are slimmed.
Storage collection waits for an existing project mutation for at most 10 seconds
per project, within its one-minute pass budget, then rechecks active work. A
timeout retains the existing owner, reports a blocker and skips the rest of that
project in this pass, so the pass continues with the next project; collection
never clears another operation's lock.

A session with a closed or merged PR may have its whole worktree retired after
seven idle days only when its current commit is reachable from a freshly fetched
remote branch, the worktree has no changes, stashes or index flags that hide changes, and no unknown untracked
or ignored files remain. Ignored build and install output (`node_modules`,
`dist`, `build`, `coverage`, `.turbo`, `.next`, `.nuxt`, `.vite`, `.cache`,
`.expo` directories and `*.tsbuildinfo` files) is regenerable and does not keep a
worktree; any other ignored file, such as an `.env`, does. A worktree without a
private installation is retirement-checked even when its dependency manifests
differ from the base checkout's. A closed PR alone does not prove work has been saved.
The base checkout, document workspaces and Knowledge are never retirement targets.
Git errors and uncertain ownership retain the worktree and appear as blockers.

Managed worktree locks are released only after safety checks and restored on
failure or resume; unknown lock reasons retain the worktree. Sandbox Git uses
clone-relative mutation paths and translates inventory paths back to the host.

Before non-force Git removal, a dedicated Git ref pins the exact commit and a
synced recovery record is atomically written under the base repository's
`.git/verity-storage`. It preserves the session identity, path, branch, commit
and worktree sidecar. The session and transcript are kept. Resume restores the
worktree while holding the session turn lock, verifies the commit, repairs
workspace links, and only then clears its recovery record. If the branch moved
meanwhile, restoration uses the saved commit detached and preserves that branch.
Sleeping-project maintenance uses an isolated sandbox with a writable checkout,
a read-only root filesystem and disabled Git hooks. Its default metadata-query
mode remains read-only and offline. Missing retired project containers use the
current sandbox image with bounded resources. Maintenance helpers stop after two
minutes and carry explicit ownership labels; GC can retire stopped leftovers
after seven days. Remote verification must succeed;
Forgejo retirement currently retains worktrees while dependency slimming remains
available. GitHub fetch authorization is scoped to GitHub and is not persisted.
An interrupted removal or restoration can be retried safely; unknown paths are
not recreated without a matching record.

Registered orphan worktrees are discovered through Git's worktree inventory,
not directory-name guesses. First observation is recorded durably. After another
seven days they are reported as `Checkout requires explicit review`; collection never removes them. Only the [automatic cleanup](#automatic-cleanup-of-unowned-checkouts) can, once an administrator switches it on. A Control checkout review lists unclaimed
checkouts, and retiring selected ones there requires separate approval and repeats the
local-work and remote-commit checks.

Retirement moves the checkout to `.verity-sessions/.retired-*/checkout` in the
project clone, with its Git registration beside it in `admin` and its former
`.git` file in `git-pointer`. The branch stays. Ignored files below regenerable
folders (the list above) do not block retirement: the approval names them, and
they are deleted from the copy in the background to free their space. Any other
ignored file, such as an `.env`, still blocks it. The remaining copy is not
purged automatically. If the server stops in the middle of a retirement, its next
start puts the checkout back; an interrupted deletion is resumed.

### Automatic cleanup of unowned checkouts

Administrators choose the mode under Settings → Leftover session files:

- **Report only** (default) checks every checkout and removes nothing.
- **Remove automatically** also removes the checkouts that meet all conditions.
- **Off** neither checks nor removes, and leaves existing copies in place.

A checkout is removed only if all of this holds:

- No session, pending deletion, reservation, session move or other claim owns it.
  A worktree whose name starts with the full name of an existing session's checkout
  belongs to that session.
- Nothing in it changed for 30 days: its files and folders, `HEAD`, the index and
  the reflog. The dates come from the file system, so a restart does not reset them.
- No other checkout in the clone, including repositories opened in a session, links a
  `node_modules` into it. Links are looked for at the top of a checkout, up to two
  folders below it (`apps/mobile`) and in its `.cache`. A clone too large to search
  within 30 seconds keeps its checkouts.
- It has no staged, unstaged or untracked changes, no unfinished Git operation and
  no stash taken from its branch.
- The code host confirms its last commit: the branch still points at it, or the
  default branch or a merged pull request contains it. An unreachable host confirms
  nothing. Forgejo can only confirm the branch. Commits that only its own reflog still names, such as those made without a branch, keep it.
- It has no ignored files except regenerable output, links named `node_modules` and
  Verity's own push markers in `.agents`. A repository inside a regenerable folder keeps the checkout; inside an installed package, only the package's own directory is checked.

A folder without Git is removed under the same age rule if it contains only
regenerable folders and `.verity-worktree.json`.

The checks run again immediately before each removal, under the same lock that
session creation takes, and never while a backup of the project is running. Only the
search for links below the top level runs just before that lock, because it takes
several seconds in a large clone. A pass
runs every 30 minutes, starts no new check after one minute, and checks each kept
checkout again after a day. Control diagnostics and the log report the mode, counts,
sizes and reasons (`checkoutCleanup`), never paths.

Removal is a retirement as described above, and deletes the regenerable folders
right away. A folder without Git is kept whole until its copy is deleted. The remaining copy is deleted after 14 days. Its commits are on the code
host anyway, so the copy only covers a mistake in these checks: 14 days are long
enough to notice one after an absence and short enough to return the space. A copy of a Git checkout is kept if a file in it was written more than a minute after the move, and looked at again every day. Restoring a backup renews all file dates, so restored copies count as modified and stay. Copies of manually approved removals are
never deleted automatically. The branch always stays.

## Containers and release images

Outdated project sandboxes stopped for at least 24 hours and eligible stopped
relays can be removed under the same project/preview lifecycle barriers used by
starts. After a build was refused for lack of space, and in a periodic pass that
finds less than the low-disk threshold free (40 GiB by default), the wait is one
hour; see [Reclamation after a refused build](#reclamation-after-a-refused-build). For sleeping projects, the grace starts at the durable sleep transition,
not Docker's latest stop timestamp. A temporary vulnerability-scan wake restores
the original sleep timestamp only if no other work took over. Explicit image overrides are protected. Stopped containers of deleted
projects need seven days and Verity identity labels. Unknown containers, including
unlabelled containers merely using a Verity image, remain protected.

Removal uses Docker's non-force, volume-preserving API. A start that wins the
race causes Docker to refuse removal. Project workspaces stay on their existing
volumes; the next wake recreates a missing sandbox from the current configured
image. The last-used default image of a sleeping project is historical, while
explicit overrides and in-flight image reservations remain protected. Every
container still present continues to pin its image.

After successful managed deployment and companion reconciliation, completed
Compose seed/init jobs are removed without their volumes. Failed jobs remain
available for diagnosis. GC also reconciles old successful bootstrap jobs once
a newer matching Compose server is running. Release images of the server,
sandbox, project relay, preview connector and Matrix connector repositories keep
two generations; under low disk one. Images any container references, running
or stopped, are always kept.

A stopped sandbox whose image is still the newest of its repository is kept
under disk pressure too: retention keeps that image either way, so removing the
container would free only its writable layer and cost the next wake a new
container. The GC report therefore splits the images pinned by stopped
containers: `stoppedContainerPins.reclaimableBytes` is the part this pass would
remove once those containers were gone; the rest is current images. Under disk
pressure a generation slot no longer protects a devcontainer image that no
project selects and no container uses, once it is an hour old, when its
repository already holds the image a project selects or runs. Without the
projects' image selections the slot still holds.

The build cache figure covers Docker's own builder. Devcontainer images are
built by the separate BuildKit worker, whose cache stays within its configured
budget (`maxUsedSpace`, 10 GB by default) through BuildKit's own garbage
collection; the Server neither measures nor prunes it, so a pass may free 0 bytes
of build cache while that worker holds its budget. Diagnostics list up to 20 failed GC steps with
their resource and a redacted message (`lastGc.errorDetails`) and what the
Docker steps freed (`lastGc.freed`): apparent and exclusive image bytes, build
cache bytes, removed anonymous and builder volumes, removed relays and the
measured free-space change. A manual reclamation's `result.freed` adds verified
dependency bytes, shared dependency bytes and runner cache bytes, and counts
both volume kinds together. Null means unmeasured.

## BuildKit and diagnostics

The root-owned snapshotter reconciler publishes `native-retirement.json` next
to its migration status. It retires only the canonical `runc-native` directory,
under the install/migration lock and the exclusive admission fence. Overlayfs
configuration and worker verification, no migration recovery, a complete mount
inventory (including descendant mounts), known consumers, no runtime leases and
no in-use cache records are required. A fresh root-owned challenge additionally
requires every running socket consumer to attest an independent empty on-disk
reservation inventory. Unknown files and remote-operation records block deletion;
this check never reconciles or removes reservations. Stopped socket consumers
without independent evidence also block retirement. Their presence must be
resolved through existing lifecycle/maintenance processes, not by forging receipts
or deleting lease markers. Missing, stale or incomplete evidence retains data.

The reconciler journals the exact transaction and fences admission before stopping
the dedicated daemon, renames native state to a fixed quarantine on the same
filesystem, starts and verifies the overlay worker with a bounded gVisor probe,
and only then removes the quarantine. Shared daemon metadata and overlay state
are preserved. A durable marker prohibits automatic native rollback after
retirement. Interrupted work retains its journal and admission blocker until a
subsequent pass can verify and finish recovery; an unsupported state requires
maintenance. File allocation and filesystem free-space change are reported
separately. Other host activity can affect the latter; no exact future saving is
guaranteed by an inventory estimate.

Builds hold the admission lock shared for their whole run, so overlapping
builds could keep the reconciler's five-second exclusive wait from ever
succeeding. While native state still awaits retirement and the lock is busy, the
reconciler writes `admission-drain-requested` in the run directory, at most once
an hour. For four minutes from that request the Server admits no new build and
treats the wait as builder maintenance (builds already wait up to ten minutes for
it), so running builds can finish. A stale request, a non-file entry, or one
dated more than a minute in the future (allowing for clock skew) is ignored. A pass that requested a drain reports `admission-drain-requested`
beside `builder-admission-busy`. The reconciler removes the request once it
holds the lock.

The matching signed host-builder bundle must be installed as well as the Server
release. The existing root-owned snapshotter timer services native requests on its next
minute pass. The Server writes only a fixed request file in the dedicated
group-writable evidence directory; requests carry no executable command or path.
No additional systemd unit is installed, so existing host-bridge rollback coverage
continues to cover the complete helper bundle.
No host state mount or general root-execution API is exposed. Old host helpers
remain safe but cannot perform the new action. Existing BuildKit cache settings
are unchanged.

## Manual reclamation

The app no longer offers a manual **Reclaim now** action
([ADR 0039](../adr/0039-diagnostics-for-people-with-a-problem.md)); the startup,
daily and disk-pressure passes above cover normal operation. The administrator
route remains for tools. The authenticated, origin-protected API is
`POST /settings/storage/reclamation` with no body;
`GET /settings/storage/reclamation` reports status. Both require active
administrator membership. The POST returns 202 without waiting for a long pass;
concurrent requests reuse the scheduler's single-flight collector, also used by
scheduled and capacity-admission passes. Native host work is asynchronous and is
reported as pending until a host receipt arrives. A completed Docker/dependency
pass does not imply completed native retirement. There is no additional
unaudited Control tool; the existing Control diagnostics can read results.

Results separate removal counts, retained-container reasons, dependency blockers,
actual observed filesystem free-space change and native receipts. Release-image
retention, stopped-container grace and whole-worktree retirement safeguards apply
equally to the manual action. It does not force-delete protected resources.

`verity_diagnostics` includes the last GC result, containers retired, images
pinned by stopped containers and their estimated sizes, per-image pin reasons,
session-storage blockers, dependency bytes compared, database size, and available
native/overlay host inventory. Missing measurements are unknown, not zero. Image
sizes and file blocks can double-count shared layers or reflinks: never sum them
with filesystem totals or interpret them as measured bytes freed. Database
retention and unrelated host workloads are outside this collector's ownership.

Missing or invalid native retirement receipts are reported as blocked with unknown
byte counts, rather than omitted. A missing receipt does not prove the helper is
absent: verify the matching host bundle, its timer and the Server receipt mount.
Stale or future-dated receipts retain their timestamp and gain an explicit blocker.
A synthetic missing-receipt report uses the Unix epoch as an unknown-time sentinel.
Blockers remain visible while a manual host request is pending.
