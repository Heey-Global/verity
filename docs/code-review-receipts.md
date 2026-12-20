# Code review receipts

The Server records every code review it runs before a push as a receipt in the
table `code_reviews`: one row per review of a branch's state
`base_sha..head_sha`, created when the review starts and completed when it ends.
The review itself, the routes that start it and the app's display follow in
later changes; this page describes the record.

## What a receipt holds

| Field                         | Meaning                                                             |
| ----------------------------- | ------------------------------------------------------------------- |
| project, repository, session  | where the review ran                                                |
| `branch`, `base_sha`, `head_sha` | the reviewed range, pinned by the Server                         |
| `round`, `previous_id`        | the round on this branch and the receipt it follows                 |
| `state`                       | see below                                                           |
| `secret_findings`             | rule, file, line and commit of each secret-scan match — never the value |
| `findings`                    | the reviewer's findings, each with an ID and a severity             |
| `triage`                      | the agent's accepted or declined findings, with reasons             |
| `backend`, `model`            | which reviewer ran                                                  |
| `diff_bytes`, `started_at`, `finished_at` | size and duration, to check the round limit against real numbers |
| `overridden_by`, `override_reason` | the person who passed a review, and why                        |

## States

- `running` — at most one per session.
- `passed`, `overridden` — the review clears its head.
- `changes_requested` — the agent fixes or declines the findings in another
  round.
- `disputed`, `round_limit` — a person decides; passing it sets `overridden`
  with the person and the reason.
- `secrets_found` — the secret scan matched. No triage and no person can clear
  it: a pushed secret cannot be taken back.
- `failed` — the review could not run; reviews a stopped Server left running
  end in this state.

The agent's triage is recorded on the receipt but never changes its state:
only the reviewer's next round and a person's decision do, so an agent cannot
pass its own review by declining what the reviewer found.

## Rounds

Rounds count per repository and branch, also when several sessions work on
the branch. A review continues the branch's
previous receipt as its next round until a review clears (`passed` or
`overridden`); the next review after that starts again at round 1. A review
that could not run (`failed`) uses up no round.

A receipt outlives its session: deleting the session clears the link but keeps
the record of who passed what. Deleting the project removes its receipts.

## How a review runs

The building blocks below are in place; the route and the `verity review`
CLI that start a review follow in the next change. The Server runs a review in
two short-lived containers from the project's sandbox image, with the sandbox's runtime and limits. Neither runs in, or can be
reached from, the agent's sandbox (`packages/server/src/code-review/`).

1. **Pin the state.** The Server reads branch and `HEAD` of the worktree in a
   query container on the read-only clone, never through the git of the live
   sandbox, whose binaries the agent controls. The base is the merge base with
   the default branch's commit as the code host reports it: a ref in the clone
   is the agent's to move, and moving it could empty the reviewed range.
2. **Export and scan** (`verity-review-worker export`). Without network and
   with the clone read-only, the container writes the tree of `HEAD` and the
   diff to a volume of the review's own, and runs `verity-secret-scan range`
   with the allowlist of the default branch's commit. The tree is read object
   by object and the diff forced to text, with git's settings forced through
   its environment, so neither the clone's config nor its `.gitattributes` can
   hide a file from the review. No git transport is allowed at all, so a
   promisor remote the clone's config names cannot run a command of its own. The secret scan reads the patch forced to text
   too, without the branch's converters. The export confirms the Server's merge
   base with grafts and replace objects switched off, refuses an empty range,
   and stops at 1 GiB of files or a 64 MiB diff. Every object it reads — the
   exported tree, the base tree, the range's history and the allowlist files —
   is checked against its id, since the clone's object store is the agent's to
   write and git does not re-hash what it reads, and copied into a private
   repository on a volume only the export mounts. Merge base, diff and secret
   scan read only that copy, so the live sandbox cannot swap an object between
   the check and its use. The export works out the history itself from checked
   commits — the range, the base's ancestry and the default branch's side —
   and copies the trees of every commit in the range, of the base and of every
   parent outside it, so branches that merged the default branch review too.
   Nothing the clone lists decides what belongs to the range: a shallow
   boundary is a commit whose parent is really missing, and one inside the
   range stops the export. A merge is scanned against its
   first parent; a `.gitleaksignore` fingerprint names a commit, so a secret
   the default branch tolerates by fingerprint reappears under the merge that
   brings it in. Only rule, file, line and commit of a
   match leave the container. A match ends the review before any model call.
3. **Review** (`verity-review-worker review`). The reviewer sees the exported
   tree and the project's own Wiki, both read-only, and no clone, secret or
   Docker socket, and has no network at all. Its only way out is the egress
   gateway: the directories of the gateway's Claude and Codex sockets for the
   person's sandbox generation — the sockets the project relay forwards to —
   are mounted read-only, and a forwarder on loopback stands in for the relay,
   whose name resolves to loopback in this container. No container joins a
   network for a review (ADR 0008 keeps the Docker client without such a
   verb). The forwarder alone holds the socket group; it runs as the Runner
   identity, which then starts the egress connector, and the session backend's
   CLI runs as the agent identity, which can neither read the connector's key
   nor open the sockets. It can reach the forwarder's loopback port, but that
   only carries TLS the gateway authenticates with the connector's key. The reviewer reports
   its findings as JSON. The reviewer ignores the reviewed tree's own Claude
   settings, hooks and MCP servers, and treats everything it reads, the
   agent's triage included, as data rather than instructions.

Volumes and containers are removed when the review ends, whatever its
outcome. Hosts with network protection keep the sandbox's own review for now.
