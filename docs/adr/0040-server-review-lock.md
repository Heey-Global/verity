# ADR 0040 — The Server's review lock on pushes and merges

- Status: accepted
- Date: 2026-12-21
- Builds on: [ADR 0023](0023-multi-user-projects-and-turn-identity.md) (Code permission for
  pushes), [ADR 0038](0038-device-signed-approvals.md) (a person's signed
  decision on a review)

## Context

Every push from a sandbox ran a code review, but only because the sandbox's
own pre-push hook asked for it. The hook, its marker and the review itself run
inside the sandbox the agent controls. The agent can skip, change or satisfy
them, so the gate guides an honest agent but stops nothing. The Server now
runs the review itself and records a receipt per reviewed head
(docs/code-review-receipts.md). A receipt only protects anything if something
outside the sandbox requires it.

## Decision

The Server requires a cleared receipt — `passed`, or `overridden` by a person
— for the exact commit at the two places code leaves a session:

1. **The forge proxy** reads the ref updates of every `git-receive-pack`
   request and forwards the push only when every branch or tag it creates or
   moves points at a cleared head. Otherwise it answers the push itself, in
   Git's own report format, so the agent sees which ref was refused and why.
   The pack is never read or sent on.
2. **Verity's merges** of the default repository's pull requests require a
   cleared receipt for the head they are pinned to.

The lock is always on, without a switch, wherever the Server can review: a
Server with project relays, the data volume and a Docker client able to run the
review containers, for projects with a code host whose clone lives on the data
volume, for the project's own repository. Where it applies, the sandbox's own
review no longer stands in for a transient outage (a relay that is down, an
image that cannot be checked right now): the agent retries instead. A review
the Server can never run for a session — no reviewer account, no egress
connector — still falls back to the sandbox, and the lock exempts exactly that
head, in memory, for a day.

A review that fails is never an exemption by itself: the agent's own branch
can make a review fail (an oversized diff, missing history), and an automatic
exemption would let it choose its own review. Instead a person may pass a
`failed` review with the same device-signed approval as a dispute, which clears
exactly that commit. Without that, a fault in the review itself — as on Staging
with 4.135.0, where the export could not read the clone — would block every
push with no way out.

## Consequences

- An agent cannot push or merge unreviewed code through Verity's Git and merge
  paths, whatever it does inside its sandbox.
- Writes through the code host's API stay allowed. Restricting them would
  break pull request and release work that agents do through `gh`. The merge
  lock keeps commits made that way out of the default branch for Verity's
  merges, but not an API write that commits to the default branch directly
  (the Contents API takes a branch name): that gap stays until such writes are
  restricted.
- Annotated tags are refused: the push names the tag object, which no receipt
  covers. Lightweight tags on a reviewed commit pass.
- Pushes that never pass through Verity, and merges made on the code host
  itself, are outside the lock. A `verity/review` check run that branch
  protection can require would close that gap; it needs the GitHub App's
  `checks: write` permission, which every installation must confirm, and is a
  separate step.
- Exemptions live in memory. After a restart a push of an exempted head is
  refused once, until the next `verity review run` records it again.
