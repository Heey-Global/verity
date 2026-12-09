# ADR 0035 — Built-in Safe storage

- Status: accepted
- Date: 2026-12-05
- Amended: 2026-12-06 (escrow recipient comes from the Server and is pinned;
  security review), 2026-12-07 (restore checks the snapshot's data keys;
  gateway container hardened; the Safe logs plaintext releases)
- Implements: step 3 of [ADR 0034](0034-secret-safe-service.md)
- Amends: [ADR 0023](0023-multi-user-projects-and-turn-identity.md) (who may
  approve secret use), [ADR 0034](0034-secret-safe-service.md) (ownership
  scopes)

## Context

ADR 0034 made the Safe a separate service that reads Doppler values and uses
them inside its own process. Projects without Doppler had no place for a
secret, and teams asked for keys their non-coding members can use, such as a
newsletter or social media token. ADR 0034 named four ownership scopes
(system, project, personal and shared groups). A usability review of the first
screens showed that four separate places were hard to understand. People did
not know where a personal or a group secret would live.

## Decision

### One place per project, one rule per secret

Secrets are stored in the Safe ("Stored in Verity") and managed under
Project settings › Connectors › Secrets, next to the project's Doppler
bindings. There are no separate app areas for personal, group or system
secrets.

Each secret records a **usage rule**, not a list of people:

| Rule | Value | May use the secret |
| --- | --- | --- |
| Everyone in the project | `everyone` | anyone who can work with the agent in the project |
| Everyone who can work with code (default) | `code` | members with the Code right |
| Only me | `owner` | the person who chose this rule, in their own turns |

"Use" means an agent may use the secret in that person's turn after the
person approves it on the approval card. Nobody sees the value after saving.
Verity evaluates the rule against the turn initiator's current project rights
before showing an approval card and again when resolving the value for use.
A personal secret is advertised only in its owner's turns. It still reserves
its bare name in the project. Personless work may use project-owned secrets
only where ADR 0023 permits it. Members who join later are covered
without changes to the secret. A member who loses the right or leaves loses
access, and their standing approvals end. An `owner` secret is deleted when its
owner leaves the project it was created in.

This amends ADR 0023. A person with Execute may approve a web request, command
or managed dev server using a built-in secret if they meet its rule. A
request using multiple built-in secrets requires the person to meet every
rule. A brokered request that also uses Doppler requires Code for that source.
The command card warns that the command can read and share the full
value.

Members with Manage add, replace and delete secrets and change their rule.
A replacement, deletion or rule change names the version the person saw, so a change made
meanwhile is not overwritten unseen. Each change is recorded as
`secret_changed` (secret ID, name, version and action, never the value) in the
project's secret audit chain, in the same transaction as the change. A rule
change increments the version, invalidates approvals bound to the old version
and records both rules on a `rule_changed` event.
An `owner` secret belongs to the member who chose "Only me", whether they
created it or switched it later. Only that member changes its rule again or
replaces its value; another member with Manage may still delete it. The
project's list shows someone else's "Only me" secret only to members with
Manage there, who may delete it or, for a shared secret, remove it from the
project. The rule choice is offered
when adding a secret only if the project has other members; the detail page
always shows it. The invitation screen states how many secrets the invited
person could use with the chosen rights.

### Use in other projects

A secret can be made available in further projects from its detail page,
which replaces explicit groups. Sharing needs Manage in the secret's project
and in the target project, and a secret reaches at most 64 further projects.
The secret keeps its name and rule. The rule is
evaluated against the person's rights in the project where it is used.
Sharing fails when the target project already has a built-in secret of that
name or its default Doppler binding has one, the same check as when adding.
Only the owner shares an "Only me" secret, and a shared secret switches to
"Only me" only after its shares end. The secret stays managed in its own
project; the target lists it as shared from there, and the secret's project
lists the projects it is shared into so that its managers can end a share
without rights in the target. Managers of either project
can end a share. Ending it ends the standing approvals and saved dev-server
approvals given for the secret in that project, and sharing again does not
revive them. Both projects' audit chains record a share and its end. A member
leaving a project ends the shares of their "Only me" secrets into it.
Deleting the secret or either project ends its shares without further records.

### References

The agent-facing reference grammar of ADR 0031 does not change. `NAME`
resolves to a built-in secret of the project, including one shared into it,
and otherwise to the project's default Doppler binding.
`project/config/NAME` always reaches the named Doppler binding.

Names follow the same classic form as Doppler (`[A-Z][A-Z0-9_]*`, at most 128
characters). A project's built-in names, its own and shared ones, are unique.
Adding a built-in secret whose name exists in the default Doppler binding is
refused. The check reads the default binding with the adding person's own
Doppler access (ADR 0023 §3). Names the person cannot read there, because
they lack access or Doppler does not answer, are not checked. If Doppler gains
the name later, or holds it out of the person's view, the built-in secret wins
for `NAME`, the full Doppler form still reaches Doppler, and the approval card
names the source either way.

### Keys

- **Master key.** On first start the Safe creates a 256-bit master key on its
  own state volume (`VERITY_SAFE_MASTER_KEY_PATH`, by default
  `/var/lib/verity-agent-gateway/safe-master.key`), readable only by the Safe
  process. The Server never receives it. A damaged key is never replaced;
  the Safe then offers no built-in operations and says so in its log. It does
  not create a missing state directory, and it logs every key it creates, so
  a missing or emptied volume does not pass unnoticed. It is separate from the spill key the Server supplies for the
  provider credential spill.
- **Owner keys.** Each key owner has its own 256-bit data key: a project for
  `everyone` and `code` secrets, the owning person for `owner` secrets. The Safe wraps
  data keys with the master key (AES-256-GCM, bound to the owner and key ID).
  The Server stores only wrapped keys, so they are part of every backup.
- **Values.** The Safe encrypts each value with its owner's data key
  (AES-256-GCM, random 96-bit nonce). The authenticated data binds the
  secret's ID, project, name, owner, version and data key ID
  (`safeSecretAad` in `@verity/secret-contracts`). Ciphertext moved to
  another secret, project, owner or version fails to decrypt. Changing a rule
  between `owner` and a project rule re-encrypts the value inside the Safe
  under the new owner's key.
- **Import key.** The Safe derives an X25519 key pair from the master key
  (HKDF-SHA256, a fixed label and a generation number). It survives a restore
  with the master key, so the app's pinned fingerprint stays valid. The
  generation stays 1 in this step; the import key changes only with a new
  master key. X25519 cannot sign, so a later rotation needs a separate
  signing key derived from the same master key, which the app pins as well,
  to tell it from tampering.

### Value transfer from the app

The app encrypts a new value for the Safe's import key; the Server forwards
only ciphertext. The scheme is modelled on HPKE base mode but is not
RFC 9180 compatible; the steps below and `safeImportKdfInfo` define it. The
envelope names it `X25519-HKDF-SHA256-AES256GCM`:

1. The app creates a fresh ephemeral X25519 key pair for every envelope, a
   retry included, because the nonce is derived from it. It computes the
   shared secret with the Safe's import public key. The Safe rejects an all-zero shared
   secret.
2. HKDF-SHA256 derives 44 bytes from the shared secret. The salt is the raw
   ephemeral public key followed by the raw import public key (`enc ‖ pkR`,
   32 bytes each). The info is the label `verity-safe-import/v1`, a newline and
   the canonical binding (`safeImportKdfInfo`). The first 32 bytes are the key,
   the next 12 the nonce.
3. AES-256-GCM encrypts the value with the canonical binding as authenticated
   data. The envelope's `ciphertext` is the encrypted value followed by the
   16-byte tag.

The binding (`safeImportBinding`) names the project, secret ID, name, owner,
version and import key ID. The app picks a new secret's ID and uses version 1;
a replacement uses the current version plus one. The Server checks that the
binding matches the request and the person's rights before forwarding it; a
person owner must be the requesting member, who chooses "Only me". The
Safe accepts only the binding it decrypts with, so the Server cannot redirect
a value to another secret or replay it as a later version. Values are at most
64 KiB.

The app uses `@noble/curves`, `@noble/hashes` and `@noble/ciphers`, which
are pure JavaScript and independently audited. It pins the import key's
fingerprint per Verity instance on first use: the SHA-256 of the raw public
key, which the app computes itself; the Server sends only the key. If the fingerprint changes, the
app blocks saving and explains that this follows a reinstall without backup or
tampering with the server.

### Backup and restore

The Safe encrypts its master key with `age` for the backup recipient of ADR
0025, the public half of the recovery key. The Server asks for this escrow
after backup setup, after a key replacement, at start and before every capture,
and stores the result in the database, which places it in every snapshot. It
keeps one current escrow and a history of changes without ciphertext, so an
envelope for a replaced, possibly exposed recovery key does not reach later
snapshots. When a new escrow fails, the Server removes an escrow for an
earlier recipient rather than keep it.

The recipient comes from the Server. The Server creates the recovery key, so
the host holds no copy that the Server could not also change, and no read-only
host state exists to take it from. The Safe therefore trusts the first
recipient it is asked for and pins it, together with the backup key generation,
on its own state volume. Afterwards it encrypts for another recipient only when
the Server presents a higher key generation, which is what a key replacement
does, and never for a recipient already in its log. It records the first escrow
and every change of recipient in a log on its volume, keeping the first entry
and the latest 31 changes, and the backup status shows a replacement to
administrators for 30 days. Installations that set up backup before this change
pin the recipient at the first escrow after the update. A refused escrow raises
its own backup alert. Resetting the pin is a deliberate action on the host:
removing the pin file from the Safe's state volume, after which the next escrow
is trusted again. The backup status shows such a reset as a replacement as
well, because it moves the escrow to another recovery key. The reset also
removes the Safe's log; only root on the host can do it, which is outside this
boundary already.

The installer restore holds the recovery key, so it opens the escrow. While
staging, it records whether the snapshot holds secrets stored in Verity and
whether its escrow is for this recovery key and passes the checks below; when
they cannot come back, the
trial says how many secrets will have to be entered again, before acceptance.
After acceptance it reads the escrow from the restored database, checks the
decrypted key against the recorded master key identity and against the
snapshot's data keys, and writes the key, with
a pin for the restored installation's recovery key and key generation, into the
restored installation's gateway state volume before the Safe first starts. It
never replaces a different key already there. A failure to write the volume
stops acceptance so the installer retries it, because a Safe that started
without the key would create one of its own. When the cause lies on the host,
such as a full disk or a volume driver that refuses ownership changes, the same
installer action completes the restore once it is fixed. The recorded identity
is only what the Server wrote beside the envelope, so the key must also open a
data key in the snapshot; a key that opens none of them is refused. One is
enough: a Safe that lost its volume and created a new key leaves data keys of
the lost key beside its own, and the current key still restores its own
values. If such a Safe had stored nothing under its new key before the backup,
restore refuses that key as well; no value is lost by this, but the restored
Safe creates another key, and the app warns about the changed import key. An escrow that does
not open or match, a different key on the volume, or an installer that did not
mount the volume leaves the rest of the restore in place and is reported with
the number of secrets to enter again; the snapshot keeps its escrow for another
attempt. The secrets screen shows a warning while no backup is set up.

### Deferred

System secrets (values only fixed Verity operations use) are deferred because
nothing in this step uses them. Owner keys keep room for a system owner.

## Security boundary

- The Server owns membership, the usage rule and every approval. A compromised
  Server can deny use, approve use for an agent it controls, restore an older
  stored ciphertext of a secret, and read values: `release` returns any built-in
  value whose ciphertext and owner key the Server sends, because the Safe cannot
  tell an approved request from a forged one. Built-in storage keeps values out
  of the database, backups, logs and every process that cannot reach the Safe's
  socket; it protects against a compromised Server only once approvals are
  signed on a device and checked by the Safe (ADR 0034 step 5,
  [ADR 0038](0038-device-signed-approvals.md)).
- Until then the Safe records every plaintext release of a built-in value in
  `safe-releases.json` beside its master key: time, secret ID, the secret's
  project, the project it was used in, name and version, never the value. The
  entry is on disk before the value leaves the Safe; when the Safe has no log
  path or the log is damaged or cannot be written, it releases nothing built-in
  and says so in its container log instead of starting a new one. A deleted
  file does start over, with a new `since`. Each release is also written to the
  container log. The file keeps the newest 256 entries, and its `total` counts
  every release since `since`, so flooding the log still shows.
  Doppler releases are not recorded: the Server holds the token that reads
  them. Values injected into brokered HTTP are not released in plaintext and
  are not recorded either. The log is outside the Safe socket's reach, not
  outside the Server's: with the Docker socket it can rewrite the volume and
  the container. Tampering therefore needs that route, and the log is a record
  to check after an incident, not a control. An administrator reads it on the
  host, for example with
  `docker compose exec verity-agent-gateway cat /var/lib/verity-agent-gateway/safe-releases.json`.
- The import scheme does not authenticate the sender. The import key is
  public, so a compromised Server can store a value of its own choosing, for
  example a token for an account it controls, or replay a person's earlier
  import to bring back a deleted secret. The binding only stops it from
  redirecting a value a person sent to another secret or version. Signing imports with a
  device-held key belongs to the per-use device approval of ADR 0034 step 5
  ([ADR 0038](0038-device-signed-approvals.md)).
- The Server holds no key that opens built-in values. Root on the shared host
  can still read the Safe's volume and memory, as ADR 0034 notes, and so can
  every process with the Docker socket, which is the Server. Agent turns on
  the control-plane runner no longer hold it since [ADR 0006 Amendment 2](0006-runner-in-sandbox-extraction.md#amendment-2-2026-12-06--an-approval-gated-docker-tool-replaces-the-socket)
  replaced their socket with an approval-gated tool.
- The import key's first fingerprint comes through the Server (trust on first
  use). An instance whose Server is already compromised at first contact is
  not protected by pinning.
- Commands receive plaintext and can copy it. Web requests and signing keep
  the value inside the Safe.
- Escrow protection starts at backup setup, or at the first escrow after the
  update for existing installations. A Server compromised before that moment
  can direct the first escrow to a key of its own. Later, a compromised Server
  cannot return the escrow to an earlier recipient, but it can claim a key
  replacement with a new recipient of its own and obtain the master key. Such a
  replacement cannot be prevented, only seen: in the Safe's log, which the
  Server cannot change, and in the backup status, which a compromised Server
  could suppress. Creating the recovery key on the device would close this gap
  and needs a change to ADR 0025.
- Restore checks the escrowed key against the snapshot's data keys, already
  during the trial. The data keys come from the same database, so a Server
  compromised before a backup can still escrow a key of its own if it also
  stores a data key wrapped with it, or if the snapshot holds none yet. Its key
  opens none of the values stored before, which are lost on restore, and the
  restored Safe uses it for values entered afterwards. A forged key and
  readable existing secrets do not come together.
- Replacing the recovery key does not replace the master key. Snapshots taken
  before the replacement keep the escrow for the earlier key, like the rest of
  their data, which that key opens under ADR 0025. Only later snapshots leave
  it out.

## Rollout

Delivered in separate pull requests: contracts and this ADR; Safe keys and the
`public-key` and `import` operations with built-in sources for `use-http` and
`release`; Server storage, routes, rule checks and resolution; sharing into
other projects; app screens with encryption and fingerprint pinning; escrow;
restore of the escrowed key; the security review below with deployment checks
for built-in secrets.

## Security review

Reviewed on 2026-12-06 against the code of the rollout, for the four areas ADR
0034 asks for. The boundary above already states the results; this section
records what was checked and what follows.

- **Gateway key storage.** The master key is 32 random bytes, created on the
  gateway's state volume with mode `0600` through a temporary file and a hard
  link, so a crash never leaves a short key and two starts share one key. A
  damaged key turns built-in storage off instead of being replaced. Only the
  gateway, the installer restore and uninstall mount the volume. Data keys,
  values, imports, escrow copies and a restored key are wiped after use; the
  review added wiping for the copy in the key identity and for the import key's
  DER encoding. Errors leave the Safe without key material. The gateway
  container runs with all capabilities dropped, `no-new-privileges`, a
  read-only root and no core dumps; it writes only its control and state
  volumes. The deployed gateway creates a master key only when its state
  directory is a mount of its own, so a gateway started without its volume
  turns built-in storage off instead of keeping a key in its container layer;
  a gateway run directly on a host opts out with
  `VERITY_SAFE_ALLOW_UNMOUNTED_STATE=1`.
  A key already present is used wherever it lies. Self-update replaces the
  gateway's image and keeps its container settings, so an existing
  installation receives the hardening when Compose next recreates the
  container.
- **Control-channel authentication.** Nothing but file permissions
  authenticates the Server: a `0700` directory and `0600` sockets on a volume
  only the Server and the gateway mount. Both run as the same user, so a peer
  credential check could not tell them apart. The TCP listeners require client
  certificates and offer no Safe operation. The effective boundary is who can
  reach that volume, which includes every holder of the Docker socket. The
  control-plane runner's default Docker access is decided: ADR 0006 Amendment 2
  replaces it with an approval-gated tool that cannot `exec` into the Safe.
- **Bound fields.** A value's ciphertext is bound to its secret, project, name,
  owner, version and data key, and a data key to its owner and master key.
  Copying a value to another secret or project, relabelling it, or swapping a
  project's data key for another project's or a person's fails to decrypt;
  tests cover each, and the review added the data key and project-to-project
  cases. Restoring an older ciphertext with its version and changing between
  `everyone` and `code` are not detected, as stated above.
- **Audit chain.** Every change route records `secret_changed` in the same
  transaction, including removal of a member's "Only me" secrets and both
  sides of a share, and every use of a built-in secret records `secret_used`
  with its source. Earlier events keep their hashes because optional fields are
  left out of the pre-image. Escrow changes are recorded by the Server and in
  the Safe's own log, but in neither hash chain; against a compromised Server
  only the Safe's log counts.

Follow-up work, each in its own change: the Docker tool of ADR 0006
Amendment 2 and the removal of the runner's socket, and a restore check that
the escrowed key opens the snapshot's data keys, hardening of the gateway
container with a refusal to create a key without its volume, and a log of
built-in releases on the Safe's volume until device-signed approvals exist,
all done.

## References

- [ADR 0011 — Pragmatic Secret Brokerage](0011-pragmatic-secret-brokerage.md)
- [ADR 0023 — Multi-user projects and turn identity](0023-multi-user-projects-and-turn-identity.md)
- [ADR 0025 — Encrypted backup and installer recovery](0025-encrypted-backup-and-installer-recovery.md)
- [ADR 0031 — Multiple Doppler connections](0031-multiple-doppler-connections.md)
- [ADR 0034 — Secret Safe service](0034-secret-safe-service.md)

## Hybrid recipients for master-key escrow

The Safe accepts native hybrid age recipients for backup master-key escrow
alongside the original X25519 recipients. The escrow pin still binds the
full recipient and its generation. See
[ADR 0037](0037-hybrid-post-quantum-key-establishment.md).

## Hybrid import key

The Safe also offers a hybrid X-Wing import key (envelope version 2). Apps
move their pin from the X25519 key to it only with the Safe's proof of
possession of the pinned key. Version 1 stays available for older apps. See
[ADR 0037](0037-hybrid-post-quantum-key-establishment.md).
