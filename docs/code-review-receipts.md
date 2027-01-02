# Code review receipts

The Server records every code review it runs before a push as a receipt in the
table `code_reviews`: one row per review of a branch's state
`base_sha..head_sha`, created when the review starts and completed when it ends.
This page describes the record, how a review runs and how the sandbox starts
one. The app's display follows in a later change.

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
  end in this state. The agent runs it again; a person may also pass it, so a
  review the Server cannot complete never holds a commit for good.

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

The Server runs a review in short-lived containers from the project's sandbox
image: the export and the reviewer with the sandbox's runtime and limits, and
the review's relay between the reviewer and the egress gateway. None of them
runs in, or can be reached from, the agent's sandbox
(`packages/server/src/code-review/`).

The image supplies only the tools (git, Python, `setpriv`, gitleaks and the
reviewer CLIs). The steps themselves — `verity-review-worker`, the secret scan
and the review prompt — come from the Server's own agent-seed, the one new
sandboxes get, mounted read-only over `/opt/agent-seed`. A sandbox started
before an update keeps its image until it restarts; its reviews still run the
Server's current steps.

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
   hide a file from the review. The sandbox writes the clone with umask 077,
   so the container reads it as the clone's owner: it starts as root with only
   the capabilities to hand its scratch to that identity, drop into it and take
   the copy back, and none that bypasses file permissions. No git transport is
   allowed at all, so a promisor remote the clone's config names cannot run a
   command of its own. The secret scan reads the patch forced to text too,
   without the branch's converters. The export confirms the Server's merge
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
3. **Review** (`verity-review-worker forward`, then `review`). The reviewer
   reaches the egress gateway the way the sandbox does: through a relay. Under
   gVisor a container may create a host Unix socket but not open one, so
   neither the sandbox nor the reviewer opens the gateway's sockets itself.
   - The **review's relay** is a container of its own, run like the project
     relay: with its runtime (`runsc-relay` where network protection is on,
     Docker's default otherwise) and its identity, which holds the socket
     group. It has the directories of the gateway's Claude and Codex sockets
     for the person's sandbox generation mounted read-only, and nothing else:
     no project files, no knowledge, no key and no capability. It runs a fixed
     forwarder from the Server's seed. When it stops, it names why as a fixed token
     (`VERITY_REVIEW_RELAY no-claude-socket`, `listen-EACCES`, …).
   - The **reviewer** runs with the sandbox's runtime and sees the exported
     tree and the project knowledge the person's sandbox sees, all read-only,
     and no clone, secret, gateway socket or Docker socket. Its only network
     is the review's own: an internal Docker network, which forwards nothing
     off the bridge and leaves the host no address on it
     (`gateway_mode_ipv4=isolated`, Docker 28 or newer), with the review's
     relay as the only other member. On an older Docker without network
     protection the host keeps that address, as it does on the sandbox's own
     network.
     The project relay's name resolves to the review's relay there, so
     address and TLS name stay what the sandbox's connector uses.
   - Both containers are created on that network; none joins a network later
     (ADR 0008 keeps the Docker client without such a verb). In the reviewer
     the Runner identity starts the egress connector, and the session
     backend's CLI runs as the agent identity, which cannot read the
     connector's key. It can reach the relay's ports, but those only carry
     TLS the gateway authenticates with that key.
   - When the reviewer fails, its message names where the model requests
     stopped: the connector's last rejection and the relay's last failed
     connect to a gateway socket, both as classifications. The reviewer reports
   its findings as JSON. The reviewer ignores the reviewed tree's own Claude
   settings, hooks and MCP servers, and treats everything it reads, the
   agent's triage included, as data rather than instructions.

Volumes, containers and the review's network are removed when the review
ends, whatever its outcome, and a review never adopts a volume or network left
from before. After a restart the Server ends the reviews its previous process
left `running` as `failed` and removes the containers, networks and volumes of
every review that is no longer running.

4. **Outcome** (`review-rules.ts`). A secret-scan match is `secrets_found`; an
   export or reviewer that could not finish is `failed`. Otherwise a review
   without a `BLOCKER` or `HIGH` finding `passed`. A blocking finding the agent
   declined in the previous round and the reviewer raises again under the same
   ID is `disputed`; any other blocking finding asks for changes, except in round 3,
   the last, where it is `round_limit`. The reviewer gets
   the previous round's findings and the agent's triage as data, capped at
   64 KiB.

## Starting a review from the sandbox

A person decides a `disputed` review or one at the round limit; no further
round starts on the branch before that decision, and the sandbox's own review
never stands in for it. Rounds and the decision count per branch name: a branch
the agent renames starts over, which only the push lock — it checks the pushed
range against its receipt — closes; a new branch that reuses the name of one
waiting for a decision waits for it too.

## A person's decision

The app reads the session's newest receipt from `GET /sessions/:id/code-review`
(Read access; a live resource, so a device showing it reads it again when it
changes) and decides with
`POST /sessions/:id/code-review/:reviewId/decision` (Code access):

- `another-round` sends the review back: it becomes `changes_requested` with
  the person recorded, the agent's earlier declines no longer stand, and the
  branch gets its next round — once past the limit, when the limit stopped it. `decidedBy` on a receipt
  names the person for both; only `overridden` releases a branch.
- `pass` releases the branch as it is (`overridden`, with the person). It needs
  a device-signed `code-review` statement (ADR 0038) naming the project, the
  receipt and its reviewed commit, signed by one of the person's own registered
  devices. The Server checks the signature itself, against the Safe's device
  registry, since it is the Server that holds the receipt. A review with a
  secret match cannot be passed. A `failed` review can be passed the same way,
  but not sent back: its next round is the agent's own next run. Passing it
  lets exactly that commit through without a Server review or secret scan, so
  only the sandbox's own scan and CI check it. It is passed only while no later
  review of the same commit exists, and a commit a later review found a secret
  in counts as cleared by no earlier receipt.

Either way the agent gets a notice in the session telling it what to run next.
The app shows the review in the session's progress bar (docs/session-progress.md)
and pins a card for a review that waits for a person with Code: *Fix it* or
*Allow one more round* send it back, *Agent is right* or *Pass as is* pass it
with Face ID. A review that could not run gets an unpinned card with its error
and *Pass without review*. Sandboxes get `VERITY_PROJECT_REVIEW_URL`, which the spawn broker
hands to the agent, so `verity review run` uses the Server's review wherever
the Server offers one.

`verity review run` (the sandbox's `verity-code-review`) calls
`POST /internal/project/review` with the container capability; the Server
binds it to the project, person and sandbox generation the socket proves, and
the session must be in that project. Sessions belong to the project, not to one
person: every member's turns run in their own sandbox on the same session. The
route answers once the receipt is open, before the review runs — a review
takes minutes and the relay gives a request 15 seconds — and the CLI polls it.
A start the relay gave up on is picked up by the next `run`, which finds it
running:

| Action   | Does                                                                     |
| -------- | ------------------------------------------------------------------------ |
| `start`  | pins the state and opens the receipt; `409` with the running review when one runs |
| `status` | the session's own receipt                                                |
| `mark`   | records the agent's triage for that receipt's finding IDs                |

The CLI prints each finding with its ID and the round, and the next step.
`verity review mark [--accept ID]... [--decline ID "reason"]...` sends the
triage and writes the local pre-push marker only once the receipt for this
`HEAD` is `passed` or `overridden`. The reviewer uses the session's backend:
Claude sessions are reviewed by Claude, Codex sessions by Codex, on the account
the session runs on. OpenCode has no gateway of its own: its sessions are
reviewed through Codex, or through Claude when the person has no Codex account.

The Server reviews the session worktree, so the project's own repository only.
In a checkout of another repository opened in the session, the CLI does not ask
the Server and reviews in the sandbox; the review lock does not cover those
repositories either. The CLI tells them apart by their Git directory, compared
with that of `VERITY_SESSION_WORKTREE`.

The CLI keeps the review in the sandbox where the Server offers none: a server
or relay image without the route (`404`), and a Server that answers `503` with
`fallback` — a project without a code host, no data volume or Docker, no gateway of the requesting sandbox
generation, no egress connector, no admissible image, no query container to
read the branch with, or an OpenCode session whose person has neither a Codex
nor a Claude account. Where the review lock applies (below), only what can never
change for the sandbox still falls back. A relay that is down or an image that
cannot be checked is a `503` to retry for up to five minutes of one continuous
outage per sandbox generation, after which the sandbox's review stands in,
exempted. A branch that waits for a person's decision is
refused before any of these answers wherever the Server can read the branch,
and otherwise when the session's own last review waits for one. Any other refusal is
an error to fix and retry, never a way around the receipt: a code host that
cannot report the default branch, a branch without a change, the default
branch, or a session outside the project (`403`).

## The review lock

Where the Server reviews a project's code itself, a receipt is what lets code
leave the sandbox and reach the default branch: the sandbox's pre-push hook
runs inside the sandbox the agent controls, so it is a guide, not a guard.
The lock applies on a Server with project relays, a data volume and a Docker
client able to run the review containers, to every project with a code host
whose clone lives on that volume, and only to the project's own repository.
There is no switch: a project the Server cannot review is not locked at all.

- **Push.** The forge proxy reads the command list of every
  `git-receive-pack` request — the ref updates before the pack, never the
  pack — and lets it through only when each branch or tag it creates or moves
  points at a commit a `passed` or `overridden` receipt names as its head.
  Otherwise it answers the push itself: Git reports every ref of the push as
  rejected, with `no passed Verity review for <commit>` and a `remote:` line
  telling the agent to run `verity review run`; the pack never reaches the code
  host. Deleting a ref passes. A request whose commands cannot be read is
  refused, not forwarded. An annotated tag names its tag object, which no
  receipt covers, so it is refused; a lightweight tag on a reviewed commit
  passes.
- **Merge.** Verity's own merges — from a session and from the project's pull
  request list — merge the default repository's pull request only at a head
  with a cleared receipt, and pinned to that head. Otherwise they answer `409`
  with `code: merge_review_missing`. A merge whose head is unknown answers
  `409` `pull request revision is unavailable`, to be refreshed, not reviewed.
- **What the app shows.** The app never decides the lock itself: only the
  Server knows every receipt and exemption that clears a head. The Server tells
  it, with the merge's own checks, so the app offers no Merge the Server would
  refuse:
  - A session's pull request statuses carry `reviewHead` (`cleared` or
    `missing`) for each open pull request of the project's own repository
    (`withReviewHeads`). A session can show a Renovate pull request it never
    pushed to, so a head without a receipt is asked there too whether only
    dependency automation moved its branch. The session list, the branches route and the
    live `pr.status` event all carry it. When a receipt of the session changes,
    the Server reads the session's pull request status again and announces it,
    so Merge returns without a restart once a review passes.
  - The project's pull request list reports a ready pull request whose head the
    lock holds as `unreviewed` (`headsWithoutReceipt`). Its heads are
    asked the same.
  - The answer about dependency automation is kept per head, a "no" for ten
    minutes, since it may be a failed read. A session's status waits for it only
    briefly and is read again when a later answer clears the head.
  - Without the lock, or from an older Server, the field is absent and the app
    shows what it showed before. A refusal that arrives anyway (a commit just
    before the tap) shows the same "Review missing" state, not an error.
  The app shows such a head as *Review missing*, in the session's progress bar,
  on Home and in the project's pull request list. In a session, *Request
  review* sends the agent a fixed message to run `verity review run` for that
  head (docs/session-progress.md).

A review the Server can never run for the session — no reviewer account, no
egress connector in the sandbox, no gateway for the reviewer in a running
relay — falls back to the sandbox as before, and the lock lets exactly the
head that review was asked for pass. The Server keeps these exemptions in
memory for a day; after a restart the next `verity review run` records them
again.

### Dependency automation

Renovate and Dependabot push to the code host directly, so their pull requests
never get a receipt. A merge lets such a head pass without one when only
dependency automation ever moved its branch
(`packages/server/src/code-review/automation-merge.ts`):

- **Who moved the branch, not who wrote the commits.** Any app that may write
  contents can create a commit through the code host's API that names another
  author, and the host signs it alike, so commit authors and signatures prove
  nothing. The code host records the account that authenticated each ref
  update; on GitHub that is the repository's activity log, read with the
  project's own installation token (metadata access suffices).
- **The whole branch, since its latest creation.** Every update from that
  creation to the merged head must come from a listed account, each continuing
  the one before. A push by an agent, a workflow or a person's "Update branch"
  puts the head back under the lock; a pushed fix then needs its receipt as
  usual. A record that is unreadable, has a gap, or does not reach the creation
  within five pages keeps the lock.
- **A fixed list, compared by account id:** `renovate[bot]` (29139614) and
  `dependabot[bot]` (49699333) on github.com. Their keys sit with the hosted
  services, out of reach of any repository. Accounts whose key a repository
  secret holds — a release app, `github-actions[bot]` — stay off the list: a
  workflow an agent pushes could act as them. Self-hosted Renovate under its
  own account and Forgejo projects, which keep no such record, stay under the
  lock.

Out of reach of the lock, by design: changes made through the code host's API
(the forge proxy still allows contents and pull request writes), pushes that
do not go through Verity at all — from a person's own machine or the code
host's web editor — and merges made on the code host itself. The merge lock
covers the first two for merges Verity performs; a check run the code host's
branch protection can require is a separate, later step, because the GitHub
App would need the `checks: write` permission.
