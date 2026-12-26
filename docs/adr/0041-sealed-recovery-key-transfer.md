# ADR 0041 — Sealed transfer of the backup recovery key

- Status: accepted
- Date: 2026-12-26
- Builds on: [ADR 0025](0025-encrypted-backup-and-installer-recovery.md),
  [ADR 0037](0037-hybrid-post-quantum-key-establishment.md)

## Context

New backups are encrypted for a hybrid ML-KEM-768 and X25519 recipient
(ADR 0037). Only the recovery key opens them, and only the user keeps it. The
Server generates that key, though, and the app shows it. It therefore crosses the
connection between the two, once when it is created, once more when the app
confirms it, and again for every restore test.

With remote access, a relay carries that connection. The relay sees only the
pinned inner TLS, but it can record it. Whether a given device negotiated a
hybrid group for that TLS connection is up to its operating system. A recording
made without one gives up the recovery key to a later quantum computer, and with
it every backup of that key generation, however well those are encrypted.

## Decision

The recovery key travels in an envelope of its own inside the TLS connection.

### Envelope

The receiving side creates an X-Wing key pair for one transfer. The sender
encapsulates for it with fresh randomness and derives 44 bytes with HKDF-SHA256:
salt `enc ‖ pkR`, info `verity-backup-key-transport/v1`, a newline, the purpose
(`offer` or `probe`), a newline and the ID of the offer or of the probe key. They
are the AES-256-GCM key and nonce; the info text is also the authenticated data.

- **Setup and key replacement.** The app sends its public key as `sealTo` and
  gets `sealedRecoveryKey` instead of `recoveryKey`.
- **Confirmation.** The app returns a proof instead of the key: SHA-256 over
  `verity-backup-key-proof/v1`, the offer's ID and the key, separated by
  newlines. The key carries far more entropy than a digest could leak.
- **Restore test.** The app fetches a public key from
  `POST /api/backups/probes/key` and seals the saved key for it. The Server keeps
  each such key in memory, for one use and at most ten minutes.

The TLS pin still authenticates both ends. The envelope protects against
recording, not against someone who can already break into the live connection.

### Evidence

The Server records that a key generation's recovery key only travelled sealed,
in `backup-state/sealed-key-<generation>`. The record names the generation and its recipient
and is written before the generation becomes current. It is separate from the
backup state because older servers refuse unknown fields there.

A generation has no record when an older app set it up, when the key came back
in the clear, or when it was created before this decision. Sending the key in the
clear later, in a retry or a restore test, removes the record. The Server cannot find out
later how a key travelled, so nothing restores a record except a new key.

Backup status reports the result as `sealedKey`. Local backups do not depend on
it.

### Compatibility

An older app sends no `sealTo` and works as before, without a record. A newer app
falls back to the unsealed exchange with a server that predates this decision.

## Consequences

- Keys created before this decision need replacing before anything may require a
  sealed transfer.
- Test vectors in `packages/secret-contracts/test-vectors` tie the app's and the
  Server's implementations together.
- A server from before this decision does not withdraw a record. After a downgrade, a
  restore test sends the key in the clear, and the record is still there after the next
  upgrade. Create a new recovery key after such a downgrade.
- A user who types the key into the installer uses no network transfer; that path
  is unchanged.
