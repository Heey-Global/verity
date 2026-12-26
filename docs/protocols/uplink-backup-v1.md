# Uplink backup v1

Status: specified. The Core side is implemented against an in-memory reference
service (`packages/server/src/backup/remote/reference-server.testing.ts`). The
hosted service is developed separately and is not part of this repository.

This contract lets an installation keep encrypted copies of its backups in the
hosted service. The decision behind it is [ADR 0042](../adr/0042-remote-backup-through-uplink.md).
"Must" is normative for both sides.

## Roles

- **Installation:** creates, encrypts and signs everything it uploads.
- **Service:** authenticates, stores, applies quota and retention. It must not
  need, request or accept a recovery key or any plaintext.
- **User:** holds the only recovery key.

## Entitlement and tokens

The feature is `backup-storage` in the lease (`features[]`); the wire capability
is `backup-storage-v1` in `hello.capabilities[]` and `welcome.capabilities[]`.
Without both, the installation offers no remote backup.

Tokens are requested on the control connection:

```
→ backup.token  { requestId, repositoryId }
← backup.issued { requestId, repositoryId, origin, token, expiresAt }
← backup.error  { requestId, code }      not_entitled, quota_exceeded, foreign_repository, unavailable
```

- `repositoryId` is 32 lowercase hex digits, chosen at random by the installation,
  one per recovery key generation. The first token binds it to the subscription;
  another subscription's request for it must be refused with `foreign_repository`. The
  installation then starts a new repository; the copies in the old one keep their retention.
- `origin` is an HTTPS origin without a path. `token` is at most 2048 characters.
- `expiresAt` is ISO 8601 and at most one hour ahead. A token is valid for this
  repository only. The subscription key must never reach the storage API.

## Transport

HTTPS over TLS 1.3. The service must support the group `X25519MLKEM768`; the
installation offers no other. Requests carry `Authorization: Bearer <token>`.

All paths start with `/backup/v1/repositories/{repositoryId}`.

| Method and path                       | Body                | Success                                              |
| ------------------------------------- | ------------------- | ---------------------------------------------------- |
| `GET` (the repository)                | None                | `{ usedBytes, entries[] }`, newest entry first       |
| `POST /objects/missing`               | `{ ids[] }`         | `{ missing[] }`, a subset of `ids`                   |
| `PUT /objects/{id}`                   | Object bytes        | `2xx`; repeating it is harmless                      |
| `GET /objects/{id}`                   | None                | Object bytes                                         |
| `PUT /entries/{entry}/references/{n}` | Raw 32-byte IDs     | `2xx`                                                |
| `PUT /entries/{entry}/catalog`        | Catalog bytes       | `2xx`                                                |
| `POST /entries/{entry}/commit`        | See below           | `{ committedAt, retainedUntil }`                     |
| `GET /entries/{entry}/catalog`        | None                | Catalog bytes of a committed entry                   |

An entry in `entries[]` is `{ id, type, committedAt, retainedUntil }`.

### Limits

| Value                         | Limit                       |
| ----------------------------- | --------------------------- |
| Object                        | 2,162,752 bytes             |
| Catalog                       | 8,454,208 bytes             |
| IDs in one `missing` request  | 1,000                       |
| IDs in one reference part     | 32,768 (1 MiB)              |
| Reference parts per entry     | 4,096, numbered from 0      |
| Parallel requests per client  | 4                           |

### Objects

`{id}` is the lowercase hex SHA-256 of the object. The service must verify it and
must never replace an existing object. Every object and catalog is a 64-byte
signature followed by an age file with exactly one `mlkem768x25519` recipient.
The service must refuse anything else with `422 post_quantum_required`. The
installation checks the same before sending.

Uploaded objects that no committed entry references stay available for at least
seven days, so an interrupted upload can continue.

### Commit

```
{ type, parts, objects, catalogDigest }
```

- `type` is `snapshot`, or `update` for device revocations without a snapshot.
- `parts` and `objects` count the reference parts and the IDs in them. The IDs are
  sorted and unique. They tell the service what the entry keeps alive.
- `catalogDigest` is the SHA-256 of the catalog.

The service must check that every referenced object exists, then make the entry
visible atomically. An uncommitted entry must not appear anywhere. A repeated
commit with the same content returns the original answer; different content is a
`409 conflict`. A committed entry never changes.

### Catalog

Opaque to the service. Decrypted with the recovery key it holds the repository
name, the V2 root envelope, the object IDs of the sealed reference blocks, and the
names of the sealed files a restore needs: repository header, key bundle and the
revocation journal with its counter. Reference blocks are sealed again for every upload.

## Retention and deletion

`retainedUntil` is a promise: the service must not delete the entry or anything it
references earlier, whoever asks and whatever token they present. The service
chooses the minimum and applies its own retention after it. Version 1 has no
deletion request; ending the service is an account operation.

When the subscription ends, the service refuses writes at once with `not_entitled`. It
keeps the entries readable for 30 days and then removes them, no earlier than their
retention allows. A subscription renewed in that time continues with the same repository.
Reading needs a token like every request. An installation gets none on the control
connection without a valid subscription, so in version 1 this period serves tokens issued
before the end, a renewal, and the account-based restore once it exists.

## Errors

Every request can be repeated safely. The installation repeats one up to twice after a lost
connection or a 429, 502, 503 or 504, before the reaction below applies.

Errors are `{ code }` with a matching HTTP status. Unknown members are ignored.

| Code                    | Status | Installation's reaction                       |
| ----------------------- | ------ | --------------------------------------------- |
| `unauthorized`          | 401    | One new token, then failure                   |
| `not_entitled` | 403 | Reports it; tries again after an hour |
| `quota_exceeded` | 413 | Reports it; tries again after an hour |
| `post_quantum_required` | 422 | Reports it; tries again after an hour |
| `missing_objects`       | 409    | Starts the upload again                       |
| `conflict`              | 409    | Starts the upload again                       |
| `invalid_request`       | 400    | Reports it                                    |
| `not_found`             | 404    | Reports it                                    |
| `rate_limited`          | 429    | Tries again later                             |
| `unavailable`           | 503    | Tries again later                             |

A subscription key that Uplink refused on the control connection is the exception to the
hourly attempt: the installation does not dial again with it until its credentials change,
it restarts, or someone asks for a new attempt.

## What the service learns

Sizes, counts and times; which entries share objects; the subscription; the
network address. It must not log tokens. Names, sequence numbers, snapshot kinds
and the installation ID used in backups are not visible to it.

## Restore

Rebuilding the local directory from an entry and the recovery key is implemented
in `download.ts`. Obtaining a token on a fresh host, through the account and
without a control connection, is not part of version 1 and must exist before the
service is offered to customers.

## Acceptance

| ID   | Case                                             | Expected                                              |
| ---- | ------------------------------------------------ | ----------------------------------------------------- |
| UB01 | Restore from the service alone                   | Records equal the local snapshot                      |
| UB02 | Search everything the service received           | No plaintext, names, installation ID or recovery key  |
| UB03 | X25519 backup, or state claiming a hybrid one    | No request at all                                     |
| UB04 | Service without `X25519MLKEM768`                 | Handshake fails; no request                           |
| UB05 | Connection lost at each request in turn          | No visible entry; the next upload completes           |
| UB06 | Answer to the commit lost                        | Exactly one entry                                     |
| UB07 | One changed page                                 | Only it, the blocks and the files are sent            |
| UB08 | Altered object or foreign recovery key           | Download refused                                      |
| UB09 | Expired token                                    | One renewal                                           |
| UB10 | Delete before `retainedUntil`                    | Refused by the service                                |
| UB11 | Second subscription asks for the same repository | Refused by the service                                |

UB01 to UB09 run in `packages/server/src/backup/remote/transfer.test.ts`. UB10 and
UB11 belong to the service's own tests.
