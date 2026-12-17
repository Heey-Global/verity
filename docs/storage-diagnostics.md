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
   Unknown age, missing references and stopped containers never establish safety.
6. Compare `evidence.cycles` with the hourly history. Check the cursor, pending
   work, interruptions, simulation flags and identity before comparing removals.
   A change in free space includes concurrent activity. Reported allocation,
   image estimates and net free-space changes must never be added together.
   Exclusive freed bytes require independent evidence.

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
  declaring stability. Preserve private changes and recovery material throughout.
