# ADR 0033: Domain events on the live connection

- Status: accepted
- Date: 2026-11-25
- Amends: [ADR 0026](0026-app-wide-live-connection.md),
  [ADR 0027](0027-live-resource-updates.md)

## Context

The same state appears in several places in the app: the Home overview, the
project page, project settings and the session itself. Secret requests, Quick
Actions (open `choices`), pull request and check status, sandbox provisioning
and the "sandbox needs update" hint are the visible examples.

Only the session transcript reaches the app as events. Everything else reaches
it in one of two indirect ways:

- **Overview hints** (ADR 0026) say that a session changed, without saying
  what. Each persisted event hints `events`, including every streamed text
  chunk, and the Home list answered every hint by reading the whole overview
  again.
- **Resource watches** (ADR 0027) make the server re-read an allowlisted GET
  route at a fixed interval (2–30 s), hash the response, and tell the app to
  read it again when the hash moves. Changes with no emitter — Docker
  lifecycle, the sandbox update target, forge status caches — surface only at
  the next sample.

The effects are visible staleness and avoidable traffic. A decision taken in a
session stays on Home and the project page until the next full read; a sandbox
that finished starting shows as starting for up to 15 s; a pull request opened
in a session shows on the project page after up to three cache lifetimes. The
overview reads were sent uncompressed and without validators, so a phone with
Home open while an agent streamed re-downloaded the full session list several
times a second.

## Decision

### Phase 0: cheaper reads

Before any protocol change, the overview reads become cheap to repeat:

- `/sessions`, `/projects` and `/projects/:id` are gzip-compressed and carry a
  weak ETag over their JSON (`private, no-store`). The app revalidates them
  with `If-None-Match` and reuses its last body on `304`.
- The Home list reloads at once for `status`, `permission` and `session` hints,
  but at most every 10 s for hints that only report transcript growth.
- Settling a permission removes its request descriptor from the overview
  model as well as its id, so the Home card disappears with the decision. A
  refused decision does not hide the card elsewhere, because the request may
  still be pending on the server.
- The server logs outbound bytes per route pattern and per live frame kind
  every five minutes, so later phases are measured against a baseline.

### Topics and events

A process-local `DomainEventBus` sits beside the session event bus. It
publishes typed events on three kinds of topics:

- `user:<id>` — state that belongs to one person, such as their own requests.
- `project:<id>` — project, sandbox and project-wide pull request state.
- `session:<id>` — overview fields of one session.

Each event names one entity and carries a revision that increases with every
change of that entity, plus a small patch of overview fields. The first
catalogue is `session.summary`, `permission.requested`, `permission.decided`,
`choices.opened`, `choices.answered`, `pr.status`, `project.changed`,
`sandbox.lifecycle`, `sandbox.update` and `resync`.

A question asked in prose has no event of its own. It reaches views through
`session.summary`, as `status: awaiting_input` with the `openQuestionSeq` that names it. The row is the
same for every viewer, so it cannot say whom the question is for (ADR 0023): a new number
is followed by `choices.opened`, and views read the list instead of applying such a row.

Events are emitted where the state actually changes: the approval store, the
conductor's permission and choice handling, `updateProjectState` and the
provisioner, the sandbox update checker and reconciler, the forge status
caches, and project mutations. Hash sampling of a route is not an emitter.

### Patches, not only invalidations

Events carry the changed overview fields so every view can apply them without
another read. This departs from the content-free hints of ADR 0026, so
authorization moves to the subscription: the server checks a topic once on
subscribe, with the same policy the corresponding HTTP read uses, and again
when memberships, roles or devices change. A topic a connection may no longer
read ends with `forbidden`. Patches never contain fields the HTTP read would
withhold from that viewer, such as the input of a request the viewer may not
execute; those remain behind the HTTP read.

### Protocol

The live protocol gains version 2, announced in `ready`. A client subscribes
with `topics.sub` and the last cursor it applied per topic, and receives
`domain` frames with a per-topic cursor. The server keeps a bounded ring
buffer per topic. A client that reconnects within the buffer receives what it
missed; one that fell behind receives `resync` and reads the affected
snapshots through the existing HTTP routes. A subscription without a cursor
is also answered with `resync`, sent once the subscription is live: a view
reads its snapshot then, so a change published while the subscription was
still being authorized is in either the snapshot or the stream. Cursors share
one server-wide sequence that is valid within an epoch announced in `ready`; a
client holding cursors of another epoch (a restarted server) drops them and
reads snapshots. The sequence also starts from the wall clock, so an old
cursor that still arrives answers `resync` rather than an incomplete replay.

A topic ends with `topic_ended`: `forbidden` and `limit` are final, while
`error` (an authorization check that could not decide) is retried by the
client. A recheck that cannot decide fails closed. Version 1 clients keep
hints and resource watches unchanged.

### One store in the app

The app holds overview entities in one store keyed by id. Home, the project
page, project settings and the session screen read from it, so one event
updates every view at once. A patch applies only when its revision is newer
than the stored one; a snapshot read replaces the entity and its revision.

### Freshness classes

- **On open or after an action:** opening a session, a project or its pull
  request list asks for a fresh read that bypasses server caches, with
  single-flight and a two-second floor per entity. The result is also
  published as an event, so other devices benefit from the same read. After
  an action such as Allow, merge, push or rebuild, the server checks the
  affected state immediately.
- **In the background:** push only; the app does not poll.

### Forge status without webhooks

Webhooks are deferred. The server keeps polling forges and publishes every
change the session pull request cache observes as `pr.status`, whichever read
observed it. Several viewers share one read.

Background reads are not limited to branches someone is viewing. The
background sweep drives automatic pull request repairs, which start a repair
turn when a session's checks fail, and the pull-request-ready monitor sends its
notification without a viewer; both need every open pull request. Sessions
without a pull request and those whose pull request is merged or closed are
already read at most every five minutes in the background, so limiting them to
viewed branches would save little. Revisit this with counts of forge calls per
cause before narrowing background reads.

### Branch changes

The session row (`session.summary`) carries the branch, so a branch change
needs no event of its own. Every git read of the server's branch cache that
finds a branch other than the one last announced for the worktree schedules
the row, whichever read it was: tool activity, a switch in the app, a view's
read. The row goes out when someone follows the session or its project.

Git run in the sandbox's terminal raises nothing the server sees. The session
screen therefore follows its `session:<id>` topic, and the server reads the
branch of every session whose topic someone follows every ten seconds: one
read per open session, shared by every device, which never wakes a sleeping
sandbox. A git hook inside the sandbox would report checkouts at once, but it
would have to join the hook configuration of every repository; it can be added
later without changing the event.

### Changes announced as invalidations

Some changes the overview routes show have no event of their own: writes
through the project routes (settings, members, secrets, QA, the order),
QA and repair state, vulnerability findings, and what the branch list shows
beyond the branch (local commits, pull requests of other repositories, a
merge or push, a pull request read that finished after the response). They
announce themselves as resource invalidations, which the server turns into
events:

- an invalidation of a project route becomes an empty `project.changed`;
  views read the project again. Subresources the project routes do not show
  (knowledge, vulnerability scans, shares) raise none. A change of the list
  as a whole (the order, a new project) reaches every followed project;
- an invalidation of a session's branch list, or a write that may change it,
  becomes `branches.changed` on the session topic; the open session reads its
  list again, which answers `304` when nothing it shows moved;
- the vulnerability monitor reports only the sessions and projects whose
  findings changed: sessions schedule their row, projects are invalidated.

Each burst of invalidations becomes one event per entity. With these, the
resource watches of the overview routes carry nothing the topics do not, and
version 2 clients can stop watching them.

### Ending the watches

A view asks with every read whether its topics cover it live, and watches
the route only while they do not. The server samples a route only while
someone watches it, so a covered view costs no sampling, no provisioning
detection and no read after each change the topics already announced.

- the session's branch list is covered by `session:<id>`;
- the project page by `project:<id>`;
- the project list by `collection:projects` and the topic of every project
  it shows;
- the session list by the topic of every project it shows, while each listed
  session has a project; sessions entering or leaving the list follow hints.

A topic counts as followed once the server answered its subscription and
while it is not retrying after an error. A project past the topic limit is
not followed, so a long list keeps watching for it. The connection reports
every change of what it follows — a topic subscribed, answered, ended,
failed or dropped with the socket — and the views ask again then, and when
what they show changes, so one that loses coverage watches again without
waiting for a read. The routes stay observable for version 1 clients and
for these fallbacks.

## Consequences

- Resource watches remain for logs, meetings and updater progress. The
  overview routes stay in `packages/events/src/live-resources.ts` for version
  1 clients and for views their topics do not cover; their sampling and the
  body-sniffing provisioning cadence run only for those.
- The 15-second client fallback applies only to servers without version 2.
- The bus is process-local, like the session bus. A multi-process deployment
  would replace it behind the same interface.
- Project writes reach the emitter through the store's project change feed:
  every store method that writes a project's state announces the project after
  its write committed, and writes inside a caller's transaction go through a
  project lock that announces after commit. A guard derived from the sources
  checks both: store methods that update `projects.state` must announce, and
  every in-transaction state write must sit inside the announcing lock. It
  reads the code's usual shapes rather than proving every write, so a writer
  that bypasses the store and the lock still needs review.

## Verification

Phase 0 is covered by route-level tests of the validator and compression, a
guard that the overview routes keep the conditional option, client tests of
revalidation and credential isolation, and model tests of hint spacing and
permission settlement. Later phases add tests for resume gaps, topic
authorization including revocation, revision ordering, version 1
compatibility, and a two-socket integration test in which a decision on one
device clears the Home card on another within one second.
