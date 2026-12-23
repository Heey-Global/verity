# ADR 0038 — Device-signed approvals, canaries and emergency stop

- Status: accepted
- Date: 2026-12-09
- Amended: 2026-12-11, adding a device by comparing six digits; 2026-12-12,
  one approval covers a managed dev server's restarts; 2026-12-12, protection
  can be switched on and a replaced value is resumed; 2026-12-23, a managed dev
  server's card answers Allow once (five minutes) or Allow for this session
- Builds on: [ADR 0034](0034-secret-safe-service.md) step 5,
  [ADR 0035](0035-built-in-safe-storage.md),
  [ADR 0036](0036-destination-bound-secret-placeholders.md)

## Context

The Server decides every use of a secret. The Safe executes what the Server
asks for: it injects a value into a brokered HTTP request, issues a
placeholder or releases a value. It cannot tell an approved request from a
forged one. ADR 0035 and ADR 0036 therefore name the same gap: anyone who
controls the Server, or who can act through its API with a stolen session,
can use any secret, add a destination for it or store a value of their own
choosing.

For most secrets this is acceptable. For a few, such as a live payment key or
a production database password, a person wants a guarantee that no use
happens without their explicit consent, even if the Server, an agent or a
login is compromised.

Two further tools help against a compromise that has already happened: a
decoy secret whose use reveals the intruder, and a way to stop all secret use
of a project at once.

## Decision

### Protected secrets

A built-in secret can be marked **protected**. Every use of a protected secret
requires an approval signed on a registered device and checked by the Safe.
Secrets without the mark keep today's behaviour. Doppler secrets cannot be
protected: the Server holds the token that reads them, so a Safe check would
not stop a compromised Server.

The protection state lives in the Safe, on its state volume, per secret:
`none`, `device` or `canary`. Changing it in either direction requires a
device-signed statement. Otherwise a compromised Server could remove the mark
before using the secret.

For a protected secret:

- Each approval covers one use, except that a managed dev server's approval
  covers its restarts (below). "Allow for this session" and "Allow for
  30 days" are not offered, and the Server refuses such a decision.
- Approving is possible only in the app on a registered device, after Face ID,
  Touch ID or the device's own biometric check. The browser cannot approve.
- A brokered HTTP request must start within 5 minutes of the signature.
- A trusted CLI command is covered for at most 1 hour, a managed dev server for
  at most 12 hours. A command's approval is consumed when the run starts.
  Placeholder renewals continue until the signed end, and a new approval is
  needed afterwards.
- A managed dev server's card answers with the shared access bar (Deny, Allow
  once, Allow for this session) against a Server that offers it. Allow once is
  signed for five minutes and covers every start in that time; a server holding
  placeholders loses them at that end, and the card says so. Allow for this
  session is signed for the usual 12 hours. The Server also records the
  approving session (for Allow once with its end) and admits a new start only
  within the answer of the session it starts in. Answers of several sessions
  stand side by side only for the same person without a signed statement;
  otherwise a new answer replaces the earlier ones, and their sessions are
  asked again. A running server is never stopped by them, but a start that
  needs an approval after Allow once lapsed (a person's start, or any start of
  a server with secrets, also Verity's automatic restart after a crash or a
  Server restart) asks again and leaves the server stopped until it is given.
  An older app sends no answer scope and keeps the 12-hour approval below.
- A managed dev server's approval covers every start of the same server until
  its signed end: a restart by the person or the agent, after a crash, after a
  Server restart or when the sandbox is recreated. A dev server restarts often
  while someone works on it, and asking on every restart would leave the
  preview down until they reach their phone. The Safe records the statement's
  digest and the protection revisions of its secrets at the first start. It
  accepts the same approval ID again only for that very statement, while
  every revision is unchanged, and checks signature, device, expiry, emergency
  stop, versions and value fingerprints on each start as on the first. A
  changed command, directory, secret, delivery or destination, a new value or
  protection activation, a removed device or the end of the 12 hours each
  require a new approval. At the signed end, a server that received only
  plaintext keeps running until its next start, which asks again. A server
  holding placeholders loses them then, since the Safe renews none past the
  end; Verity's automatic restart asks for a new approval, and the server stays
  stopped until it is given.
- A new value requires a signed statement naming the secret, the new version
  and the digests of the import binding and the parsed envelope (ADR 0035). The Safe keeps the highest
  signed version and the fingerprint of the resulting ciphertext. It refuses an
  older or different ciphertext, so a
  compromised Server can neither plant its own value nor restore an earlier
  one.
- The Safe commits a signed value before the Server stores the sealed result.
  Should storing fail, the Safe already refuses the older stored value and a
  new attempt for the same version. The Server therefore keeps the import,
  which holds no plaintext, until the value is stored, and replays it with the
  same statement on the next access to the secret, every minute and after a
  restart; the Safe
  recognises its receipt and returns the same ciphertext.
- A person who manages the secret switches device protection on or off on the
  secret's page in the app, each time with a signed `protection` statement. The
  browser shows the state but cannot change it. A person cannot mark a secret
  as a canary; Verity sets up the one trap secret of a project itself (see
  Canaries).

### Device keys

Each device creates its own approval key: ECDSA over P-256 with SHA-256. Only
this curve is available in the iPhone's Secure Enclave and broadly in Android's
hardware-backed keystore, so the private key never leaves the device's secure
hardware. The key is usable only after a biometric check. The public key is the
65-byte uncompressed point; its key ID is the SHA-256 of those bytes.
Signatures are the 64-byte `r || s` form.

The Safe keeps the registry of approval devices on its state volume, for the
whole instance. Each entry has the key, a label, the person it belongs to, when
and by whom it was added. The Safe accepts at most 32 devices.

- **First device:** trust on first use. When the registry is empty, the Safe
  accepts a self-signed enrollment. It records the enrollment in its log on the
  volume, and the Server notifies every device of the instance.
- **Further devices:** the new device signs its own enrollment, which proves it
  holds the key, and a registered device signs a `device-add` statement for the
  same key, with its own approval ID. The Safe accepts only both together.
  The two devices agree on that key by comparing six digits; see
  [Adding a device](#adding-a-device).
- **Removal:** a registered device signs `device-remove`, also for itself. The
  Safe refuses to remove the last device, so a signed removal never reopens
  trust on first use; only the host command below empties the registry.
- **No device left:** an administrator runs a host command inside the Safe's
  container that asks the Safe to clear the registry. It leaves only a marker
  beside the registry, which the Safe applies before its next registry
  operation, so the Safe stays the only writer of the registry. The next
  enrollment is trust on first use again. The Safe logs the reset; from
  rollout step 5 the Server also notifies every device. The command is
  `docker compose exec verity-agent-gateway node packages/vault/dist/reset-approval-devices.js`.

The registry, the consumed approval IDs and the log share one file,
`safe-approvals.json` beside the master key, written atomically with mode
`0600`. A damaged file refuses every approval rather than start over, which
would reopen trust on first use. Only the host reset starts over then; it
keeps the damaged file beside the new one for inspection. The consumed
approval IDs are lost with it; statements consumed before the damage could
be used again within their validity, which after a reset only re-enrolls a
device that signed its own enrollment.

Enabling protection signs the current version and ciphertext fingerprint.
The Safe opens the stored record to authenticate it and pins the fingerprint.
On first activation it prepares a protected-state directory with devices,
protection, version fingerprints and consumed IDs together. It then atomically
replaces the device-only registry with a link to the new state. A staged protected state takes precedence over a legacy file. A dangling
link makes loss of its file or directory an error. A normal device reset
preserves this state.
Restore the intact state before using built-in secrets after corruption.
Master-key escrow does not include that state. A restored installation blocks
Safe secret use, import, reseal, and approval management even when escrow is absent
while `safe-approvals.json.restore-pending` is present. Before removing the
marker, a host administrator restores and verifies the Safe state from the
same snapshot as the database, including the `safe-approvals.json`
activation symlink, its `safe-approvals.json.protection/state.json` target,
any pending canary alert files, and the `safe-approvals.json.stop-pending`
marker if present, including its fallback at `safe-approvals.json.protection/stop-pending`.
If escrow cannot supply the key, restore the original
`safe-master.key` from the matching Safe volume snapshot. With the gateway
stopped, compare the marker contents to
the SHA-256 digest of the restored registry file. A matching digest confirms
the stop committed. Leave the marker in place for the Safe to clear after
the restore gate is lifted. If the digest differs, leave the restore gate
in place and obtain an intact snapshot of the committed state before
enabling Safe use. An active or resumed emergency stop requires the
matching state even on installations without protected secrets.
Remove the marker without restoring the state only after verifying that the
installation had neither protected secrets nor emergency-stop history at the
time of the backup. The standard backup carries the database and escrowed
key. Deployments that use protection or emergency stops must also retain a
matching Safe state snapshot until backup and restore support is integrated.

The Safe commits each protected import with its consumed approval ID and
a compact receipt before replying. If the reply is lost, the same signed
envelope, owner key and nonce reproduce the exact encrypted result after the approval expires,
while its signing device remains registered. It cannot produce another
ciphertext, advance the stored version again or authorize secret use.

Signed HTTP and CLI currently require built-in sources for every alias in
the signed request. The existing unsigned Doppler paths continue to work.

The Safe exposes one signed CLI delivery request for the entire invocation.
It checks the parsed CLI request digest and the signed secret versions and
delivery modes before returning any plaintext or placeholders. The Server
starts the command in the sandbox. Placeholders retain the existing project,
peer and destination checks, and renewal cannot extend them beyond the
signature's expiry. The plaintext audit records the Safe's intent before
dispatch. A later cancellation or write failure can prevent delivery.
A signed protection or value change revokes live
placeholders for that secret.

### Adding a device

The registered device must sign the new device's key, not a key the Server
substitutes on the way. Both devices therefore show six digits derived from
that key, and the person confirms only when they match. Six digits alone
would let a compromised Server search for a key of its own with the same
digits, so the digits also depend on random values that each side reveals
only after the other has committed, as in Bluetooth numeric comparison:

1. The new device creates its key and a 32-byte random value `rN`, and sends
   its label with a SHA-256 commitment to its public key and `rN`.
2. A registered device that takes up the request sends its own 32-byte
   random value `rC` and its key ID.
3. The new device reveals its public key and `rN`. The registered device
   checks them against the commitment.
4. Both compute the digits from SHA-256 over the domain, the public key, `rN`,
   `rC`, the registered device's key ID, and the new device's label and person:
   the first four bytes as an unsigned big-endian number, modulo 1,000,000, as
   six digits. The label and person are what the confirming screen asks
   about, so a Server that renamed the device changes the digits instead of
   misleading the person.

   The exact texts that are hashed are defined in
   `@verity/secret-contracts` and fixed by
   `packages/secret-contracts/test-vectors/device-pairing-v1.json`.

Each request uses a new `rN`, `rC` and commitment; "show new numbers" starts
a new request rather than repeat one. The new device reveals once per
commitment and accepts only the first response; the registered device sends
one response per request and accepts only the first reveal. A reused random
value would let the Server learn it in one request and search the digits of
the next one offline.

A Server that relays a different key has to commit to it before it learns
`rC`, and has to send a random value to the new device before that device
reveals `rN`. Either way the digits on the two screens match only by chance,
one in a million per request, and each attempt is a request the person sees.

After the person confirms the matching digits with a biometric check, the
registered device signs `device-add` and hands it back through the same
relay; the new device signs its enrollment and submits both through the
existing registration route. The Server relays a
request for at most 5 minutes and keeps at most one open per person. It
sees only the commitment, random values, public keys and labels.

The request goes to the registered devices of the same person. A person
with no registered device yet, such as a second member of the instance, is
confirmed by any registered device of the instance; the Server notifies all
of them. The Safe does not see this rule: it accepts any registered device's
`device-add`, so the rule decides only where the request appears, and a
compromised Server can always claim that a person has no device yet.

The comparison protects only when someone sees both screens. When the
confirming device belongs to another person, its screen names the person and
device and asks them to compare the digits with that device side by side,
never over chat or a call, which the Server may relay too. A confirmer who
approves without comparing accepts whatever key the Server sent.

In the app, a device sets itself up when the person first allows a protected
secret on it: the first device of the instance enrolls on first use, any
other starts the comparison above and completes the waiting approval once it
is registered. Settings › App & Server › Secret approvals lists the
registered devices, removes one with a biometric check except the last, and
offers to add the current device without waiting for a request. A web
browser holds no approval key; it can deny a protected request, never allow
it.

### What a device signs

Every signed statement contains:

- `v: 1` and its `kind`;
- `safe`: the SHA-256 of the Safe's X25519 import key that the app pinned
  (ADR 0035), so a signature is valid for only one Safe;
- `approvalId`: 128 random bits chosen by the app;
- `deviceKeyId`, `issuedAt` and `expiresAt`.

The kinds and their own fields:

| Kind            | Covers                                     | Longest validity |
| --------------- | ------------------------------------------ | ---------------- |
| `http`          | secrets, request digest, destination host  | 5 minutes        |
| `cli`           | secrets with delivery and placeholder destinations, request digest      | 1 hour           |
| `dev-server`    | secrets with delivery and placeholder destinations, request digest      | 12 hours         |
| `value`         | secret, new version, import binding and envelope digests | 5 minutes        |
| `protection`    | secret, new protection state, current value version and fingerprint, activation revision for removal               | 5 minutes        |
| `resume`        | project, number and cause of the stop      | 5 minutes        |
| `device-enroll` | the device's own key, label and person     | 5 minutes        |
| `device-add`    | the new device's key, label and person     | 5 minutes        |
| `device-remove` | the removed key ID                         | 5 minutes        |
| `code-review`   | project, receipt and its reviewed commit; checked by the Server, not the Safe (docs/code-review-receipts.md) | 5 minutes        |

Every kind except the three device kinds also names a `projectId`. For a
use, this is the project the agent works in, which for a secret shared into
it (ADR 0035) differs from the secret's own project. For `value` and
`protection`, it is the secret's own project.

Built-in secret uses bind each such request alias to the secret’s owning project, ID, version and ciphertext fingerprint, so swapping
credentials between aliases is refused and a renamed
or replaced secret is not covered. The Server resolves the names in a request
to secret IDs, and the card shows them. The Safe uses exactly the signed
secrets and refuses a request that needs another one. The request digest is the SHA-256 over the UTF-8 bytes
of a canonical encoding of the request the card shows, as its tool schema parses
it, with defaults such as the HTTP method filled in. The app computes it from
that request, and the Safe from the request it executes. Both run the same
code from `@verity/secret-contracts`. For a managed dev server, the digest
covers the catalog entry, the exact command, the normalized working directory
and every alias-to-environment binding, also defined there.

The Server tells the app what to sign. Each card for a brokered HTTP request
or a trusted CLI command, and the view of a managed dev server, carries
`secretApproval`: the card's project and, for
every built-in secret the request names, its alias, secret ID, version,
owning project, ciphertext fingerprint and protection state, read from the
Safe. The Server always sets the field, so an agent's input of that name never
reaches the app. A wrong entry only makes the Safe refuse the use.
A command's statement names each environment variable with its secret and the
delivery the card's `secretDelivery` shows: a placeholder with its destinations,
sorted, or plaintext. A secret the agent asks to receive in plaintext goes out
in plaintext for every variable that names it. The Server sends the Safe one
signed release with exactly these deliveries, so a placeholder or value outside
the statement is never issued.
An allow on a card with a protected secret carries `deviceApproval`, the
signed statement. Where the Server can read the card, it refuses an unsigned
allow, any scope other than once, and an edited request, and it compares the
statement with the card it derives again from the request. The gateway never
runs an edited secret request in any case. A secret card the Server cannot
read is allowed once at most. The Server holds the statement in memory under
the card's ID until the run collects it, at most until the statement expires;
after a restart the Safe refuses the run and the person approves again. The
Safe remains the only check of the signature.
A managed dev server's approval carries `deviceApproval` too. The Server
checks it against the server's current command, directory, secrets and their
delivery, and keeps it with the approval in its database, since it has to
outlast a Server restart. Editing the command, directory or secrets clears it.
Each start hands it to the Safe in one signed release. A start the statement
does not cover asks for a new approval but keeps the statement: a recovery runs
what last ran, and the statement may already approve the edited server. The
Server drops it once it has expired or the Safe refuses it for good, such as a
replayed, unknown or malformed statement, and the start reports that it needs a
new approval; a busy Safe or a skewed clock leaves it in place. The view tells
the app until when the stored approval covers starts.

The signed bytes are the domain `verity-device-approval-v1`, a line feed and
the canonical JSON of the statement: object keys sorted, no whitespace. The
schemas allow only printable ASCII in a statement, so every platform produces
the same bytes. Test vectors in the contracts fix the encoding.

The Safe checks a signature against its own registry, its own clock and its
record of consumed approval IDs. It accepts an `issuedAt` up to 60 seconds in
its future, but never a statement at or after its `expiresAt`. It writes a
consumed ID to its volume before it acts, and keeps it at least until the
statement expires, so neither the tolerance nor a restart makes an approval
usable again.

For an enrollment, the Safe also checks what the schemas cannot: that the key
ID is the SHA-256 of the public key, that the point lies on the curve, and
that the enrollment verifies against the key it names rather than one in the
registry. It consumes the approval IDs of an enrollment and its `device-add`
together.

### Canaries

Canary activation is available from rollout step 4, when the Safe can stop the affected projects.

A canary is a protected secret with a decoy value that no legitimate work
uses. The Safe never injects, releases or issues a placeholder for it. A signed
protection change to a canary must name its active revision. Remove the
canary protection with that signed change before replacing the decoy. Any
attempt to use it, signed or not, starts the emergency stop for the
project it was used in and, if the canary is shared, for its own project too.

Few people would set up a decoy by hand, so Verity sets up one trap secret per
project on its own: once the project keeps secrets of its own and the Safe has
at least one approval device, without which a stop could not be lifted again.
The Server picks a name from a fixed list of credentials an agent would reach
for but no task needs, skipping names the project already uses, including those
of its default Doppler config that a bare name would also reach. When it cannot
read those Doppler names, it waits for a person with access to open the
project's secrets. The Safe's `secret-decoy` operation generates the value,
seals it like any stored secret and marks it as a canary in one step. This needs
no device: unsigned, the Safe only adds a canary to a secret without a
protection entry, which takes no capability away from a real secret. The trap
is listed to agents like every other secret; the app marks it for people.

The trap trips on the attempt, not on an approval. Before a card for a command,
an HTTP request or a dev-server start appears, the Server asks the Safe to
`attempt` the named secrets. When one is a canary, the Safe stops the projects
and the Server refuses the call without a card, telling the agent only that
the project's secrets are stopped. A card waiting from before is retired the
same way. The Safe still trips the canary on any later use, so a Server that
skipped the attempt changes nothing.

A person with Manage turns the trap off on a device with a signed `protection`
statement of `none`; the Server then deletes the trap secret and remembers that
the trap is off, so Verity sets up none until it is turned on again. A trap
cannot be deleted while it is still a canary.
The Safe commits the stop and its audit entry together. An alert stays queued
until the Server has submitted it to the push provider for every registered
device of the affected project's members. The queue survives either service
restarting. A restart between provider acceptance and the Safe's delivery
checkpoint can repeat a notification. Pending alert files live alongside
the approval registry and are part of the Safe state snapshot. The Safe
commits the stop and its incident log before publishing the pending alerts.
The outbox stores up to 1,024 pending alerts and limits the device retry
checkpoints per alert. If the outbox is full or unavailable, the bounded
Safe state preserves unpublished recent alerts and the newest unpublished
alert per affected project even when its audit history rolls over. The stop happens in
the Safe, so a compromised Server cannot suppress it, only the notification.

### Emergency stop

A member with Manage can stop a project's secrets at any time through the
project emergency-stop API. The app and browser controls follow in step 5.
Stopping needs no signature, because it only takes capability away. The Safe then:

- revokes every live placeholder of the project;
- refuses every use and release in the project, including secrets shared
  into it, built-in and Doppler;
- refuses every use of the project's own secrets in other projects they are
  shared into, and every import of a value for them;
- keeps the state on its volume across restarts.

The Safe numbers a project's stops and never reuses a number; it keeps the
last number after a resume. If its reserved stop storage is exhausted,
the Safe fails closed until an administrator restores its state. An unresolved
stop write likewise keeps the Safe closed. When the volume rejects both the
stop record and its pending marker, that process stays closed and an administrator
needs to resolve the failed stop before restarting it. Committed alerts can still be sent
when stop storage capacity alone is exhausted. A canary that
fires while the project is already stopped starts a new stop with the next
number and its own cause. A manual stop while stopped changes nothing, so it
cannot replace a canary cause the person has not seen yet.

Doppler values are refused only on the Safe's paths. A compromised Server
still holds the Doppler token.

Only a signed `resume` statement ends the stop. Until app enrollment and
resume signing ship, use the Safe socket to provision an approval device
for signing. Device enrollment remains available while a project is stopped. The app shows the cause, for
example a triggered canary, before the person resumes. The statement names
the number and cause of the stop the person saw, and the Safe refuses it for
any other stop. A resume signed for a manual stop therefore cannot end a
canary stop that begins while the statement is still valid, and a Server that
shows a canary stop as a manual one collects a signature that does not
match.

### Capability

The Safe reports `device-approval` for device management and
`secret-protection` for signed-use enforcement, and `emergency-stop` for
project stops and canaries. The Server requires the emergency-stop capability
before calling the stop, resume, or alert APIs. The Server requires the enforcement
capability before it offers protection. The Server rollout in step 5 must
also require it before sending any use of an already protected secret,
including through a legacy delivery route. This protects mixed-version
deployments once the Server integrates the enforcement capability. A gateway
rollback on a volume with active protection needs that Server-side guard.
Keep a gateway with emergency-stop support in service while any project is
stopped. A gateway from before step 4 cannot enforce the stop on every
delivery path. The gateway requires a readable Safe key when configured with a Safe
state path. A gateway started without a Safe state path supports Doppler
delivery without built-in storage.
The Server also serializes first activation with replacement and reseal,
so the signed activation names the record currently stored in the database.

## Security boundary

- Against a stolen login, a compromised agent or misuse of the Server API, a
  protected secret is not used without a person approving the exact use on
  their device. The same holds for a compromised Server process that can only
  reach the Safe's socket.
- **The Server still holds the Docker socket.** With it, a compromised Server
  can start a container that reads the Safe's volume and memory, including
  the master key and the device registry, and so bypass every check above. This
  path closes only with the Docker Policy Gateway of
  [ADR 0017](0017-docker-policy-gateway.md) or a separate Safe host (ADR 0034
  step 6). Until then, device-signed approvals protect against compromises
  short of the Server process itself.
- The app learns what it signs from the Server. A compromised Server can show
  a misleading description, but the signature covers the exact secrets, host
  and request digest. The Safe executes only that request, so a mismatch fails.
- A person who approves a harmful request authorizes it. Destinations and
  digests limit what is approved, not whether it is wise.
- Plaintext delivery to a command or dev server still lets the process copy
  the value. The signature ensures that it happens once, with consent; for a
  dev server, once per start within the approved 12 hours.
- Within those 12 hours, a compromised Server can start the same dev server
  again, with the same command, directory and secrets, and so receive the same
  values or placeholders again. It cannot obtain any other secret, change what
  runs, or extend the approval past its signed end.
- The first device is trusted on first use. An instance whose Server is
  already compromised at that moment can enroll a key of its own. The Safe's log
  and the notification to every device make this visible, but cannot prevent
  it. The same applies after a host reset.
- Device notifications and the device list in the app come through the
  Server, which can suppress or alter them. The Safe's log on its volume is the
  record to check after an incident.
- The Safe does not know project membership. Any registered device can sign
  for any project. The Server still checks membership before it shows a card;
  against a compromised Server, a person signs only what they see.
- ECDSA P-256 is not resistant to quantum computers. A signature only has to
  hold until it expires, so recorded signatures give no lasting advantage. The
  algorithm can change with the statement version once secure hardware offers
  post-quantum signatures.

## Rollout

Delivered in separate pull requests:

1. This ADR, the mockups and the contracts in `@verity/secret-contracts`.
2. Safe: device registry with enrollment, addition, removal and host reset,
   the log, and the `device-approval` operation.
3. Safe: protection states, signature checks for brokered HTTP, release,
   placeholders and imports, consumed approval IDs.
4. Safe and Server: emergency stop, canaries and the security alert; the
   trap secret Verity sets up and trips on the attempt.
5. Server and app: device key in secure hardware, approval card, secret
   protection, approval devices, emergency stop and alert screens.
6. Security review of the rollout, recorded in this ADR.

Reusable dev-server approvals add an optional `reuse` record to consumed
approval IDs in the Safe's state file. A Safe build from before that change
cannot read the file while such a record is live, at most 12 hours after its
statement was signed. Rolling the Safe back across that change therefore
waits until those approvals have expired, or accepts that approvals fail
until then.

## References

- [ADR 0017 — Docker Policy Gateway](0017-docker-policy-gateway.md)
- [ADR 0034 — Secret Safe service](0034-secret-safe-service.md)
- [ADR 0035 — Built-in Safe storage](0035-built-in-safe-storage.md)
- [ADR 0036 — Destination-bound secret placeholders](0036-destination-bound-secret-placeholders.md)
