# ADR 0037 — Hybrid post-quantum key establishment

- Status: accepted
- Date: 2026-12-09
- Builds on: [ADR 0025](0025-encrypted-backup-and-installer-recovery.md),
  [ADR 0035](0035-built-in-safe-storage.md)

## Context

Two places encrypt data for a static X25519 key that an adversary can record
today and attack later:

- Encrypted backups can remain off-host for years.
- The app encrypts each new secret value for the Safe's import key
  (ADR 0035). The envelope passes through the Server and the network.

Data recorded today stays exposed if X25519 is broken later by a quantum
computer ("harvest now, decrypt later"). Key establishment therefore needs
protection against future attacks on X25519 as well as today's attacks.

## Decision

Use hybrid key establishment that combines ML-KEM-768 with X25519 in both
places. The result stays secure as long as either component holds. Keeping
X25519 hedges against weaknesses in ML-KEM, which is far younger. Pure
ML-KEM would lose that hedge, and pure X25519 offers no protection against
a quantum adversary.

### Backups

Use age's native hybrid recipient (`age1pq1…`) for new backup key
generations when the installed host helper advertises support and, where the
Safe escrows its master key, the Safe offers the hybrid import key, which
ships together with hybrid escrow. Use age's
existing implementation and wire format for this construction.

An older host helper still gets a native X25519 recipient. The existing
`verity-recovery-v1` wrapper can carry both identity types. The archive and
manifest formats are unchanged, and existing X25519 snapshots remain
restorable with their original recovery keys. A replacement key starts a
new generation and existing snapshots age out under their retention policy.

### Safe import, version 2

The Safe derives a second import key from its master key: an X-Wing key
pair ([draft-connolly-cfrg-xwing-kem](https://datatracker.ietf.org/doc/html/draft-connolly-cfrg-xwing-kem-11)),
whose 32-byte seed is HKDF-SHA256 over the master key with the info
`verity-safe-import-key/v2`, a newline and `generation=1`. Like the X25519
key, it survives a restore with the master key. Its key ID is `imp_` and
the first 16 hex digits of SHA-256 over the raw 1216-byte public key.

An envelope of version 2 names the suite `XWING-HKDF-SHA256-AES256GCM` and
follows version 1 step by step, with three differences:

1. The app encapsulates for the X-Wing public key with fresh randomness for
   every envelope. `enc` is the 1120-byte X-Wing ciphertext, and the shared
   secret is X-Wing's.
2. The HKDF salt is `enc ‖ pkR` with the X-Wing ciphertext and public key.
3. The HKDF info label is `verity-safe-import/v2`.

The binding, the AES-256-GCM step and the authenticated data are unchanged.
The binding's `importKeyId` must name the key the envelope version belongs
to.

### Moving an app's pin to the hybrid key

The app pins the X25519 import key on first use. X-Wing expands its seed
into its own X25519 component, so the hybrid key cannot reuse the pinned
key. The Server also cannot be trusted to vouch for the new key: it knows
the X25519 public key and could pair it with an ML-KEM key of its own. The
Safe therefore proves possession of the pinned key's private half, bound to
the whole hybrid key:

1. The app creates a fresh X25519 key pair and sends its public half, the
   challenge `C`, to `POST /projects/:id/safe-secrets/import-key/hybrid`.
2. The Safe computes `s = X25519(import key, C)` and refuses an all-zero
   result. It derives a MAC key with HKDF-SHA256 over `s`, salt
   `C ‖ pkR` (the X25519 import public key) and info
   `verity-safe-import-upgrade/v1`. It returns the hybrid key and
   HMAC-SHA256 under that key over `verity-safe-import-upgrade/v1`, a
   newline and the canonical JSON of the key ID and public key.
3. The app fetches the X25519 key, checks it against its pin, computes the
   same MAC and compares it in constant time.

Only a holder of the X25519 private key can compute the MAC, and the Safe
only ever proves its own hybrid key. The distinct HKDF label keeps the MAC
key independent of every version 1 envelope key, even when a challenge
reuses an envelope's ephemeral key. A device without a pin trusts the
hybrid key on first use, as it did for the X25519 key.

Once the app has pinned the hybrid key, it uses only version 2 and never
falls back to the X25519 key: a Server that stops offering the hybrid key
is reported as a changed key.

### Compatibility

- Apps from before this decision keep using version 1. The Safe still opens
  version 1 envelopes and writes a log line with a running count for each
  one, so version 1 can be retired once these lines stop.
- A Server or Safe from before this decision answers the hybrid key request
  with 404, or with 403 for a paired member because an older Server keeps
  unknown routes for administrators. An app that has not moved its pin then
  keeps using version 1; a real lack of rights shows on the X25519 key's
  request.
- Version 1 itself is unchanged, including the X25519 import key, so
  existing pins stay valid.

## Consequences

- An envelope grows by about 1.1 KB, and the app ships X-Wing from
  `@noble/post-quantum`, the library the Safe uses for the same purpose.
- Shared test vectors under `packages/secret-contracts/test-vectors` tie
  the app's sealing to the Safe's key derivation, opening and upgrade proof.
- Retiring version 1 later requires a release that removes the X25519
  import path once no version 1 imports are logged.
