# ADR 0042 — Remote backup copies through Uplink

- Status: accepted
- Date: 2026-12-26
- Builds on: [ADR 0025](0025-encrypted-backup-and-installer-recovery.md)
  (second destination), [ADR 0037](0037-hybrid-post-quantum-key-establishment.md),
  [ADR 0041](0041-sealed-recovery-key-transfer.md)

## Context

Backups live on the host's own disk. ADR 0025 names a copy in Premium Uplink as
the second destination: it survives the loss of the machine. Its operator stores
the copy and must not be able to read it, now or with a later quantum computer.
What an operator records today can be kept for that day.

## Decision

The Server uploads finished backups to the hosted service as described in
[Uplink backup v1](../protocols/uplink-backup-v1.md).

- **Compact V2 snapshots only, and only complete ones.** V1 snapshots and the
  rescue snapshots of a partial run stay on the host.
- **Post-quantum or not at all.** An upload needs a hybrid recipient
  (`age1pq1…`) and a recovery key that only ever travelled sealed (ADR 0041). An
  installation without both creates a new recovery key first. Independently of
  that state, the uploader reads the age header of everything it is about to send
  and stops unless it finds exactly one `mlkem768x25519` recipient and this
  installation's signature. There is no fallback to X25519.
- **Hybrid TLS.** The connection offers TLS 1.3 with `X25519MLKEM768` alone, so a
  service without it cannot be reached. The content does not depend on this; the
  metadata does.
- **Little metadata.** A V2 root is signed but not encrypted, and names the
  installation, sequence, time and kind. Its reference blocks are plain lists.
  Both therefore travel sealed, inside a catalog. The service sees random
  repository and entry IDs, and object IDs that are digests of randomized
  ciphertext.
- **Local work comes first.** An upload starts after a local backup and takes no
  lock. Published objects are immutable and retention keeps every snapshot for
  48 hours and the newest one always. If a snapshot disappears anyway, the upload
  starts over with a newer one. A failed upload fails neither a capture nor an
  update.
- **The host always keeps the newest backup.** An administrator can give up the local
  history while remote copies are on. Maintenance then removes complete snapshots older
  than the last one uploaded, so an outage removes nothing that no newer copy replaces.
  Older restore points were not necessarily uploaded; the app says they are gone for good.
  The two newest pre-update snapshots stay as well: only they can undo a server update.
- **The service decides about deletion.** It guarantees a minimum retention that
  no request can shorten, so a compromised host cannot destroy its remote copy.

## What the operator can still see

Sizes, number and times of uploads, which objects two entries share, the
subscription and the server's network address.

## Limits

- The service can withhold entries or present an old one as the newest. It cannot
  alter or invent one: signatures and digests are checked with the recovery key.
- Signatures use Ed25519. That concerns authenticity, not confidentiality.
- Encryption does not protect against a manipulated Verity release on the host.
- Losing every copy of the recovery key makes the remote copy unreadable too.
