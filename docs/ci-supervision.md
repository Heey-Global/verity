# CI supervision

QA is a role of each coding project. Every project with a code repository has its
own QA once an administrator turns QA on under Settings → QA; there is no
central QA agent. A project's QA lives in that project: a pinned row in the
project's Roles group and its own page. The row shows one of three states —
"Needs you" (naming the pull request or the number of decisions), "Watching"
(what fails and who fixes it, e.g. "3 PRs with their sessions" or "Repairing PR
#85 · try 1 of 2") or "All clear" after a fresh, complete check — or "Check
access", "Paused" and "Off". The page is one page without tabs: a status card
with the sources read and a Chat button, the issues that need the user with
their answers in place, the cases "In progress" and their "History". On wide screens it opens in the
column beside the project. QA is off by default for new and
upgraded installations. When switched on, coding projects without a saved choice
start in "Repair within mandate"; a project switches QA off, to "Observe and
propose" or to "Pause" under Project settings → Agents → QA, which needs project
management permission. Control and local projects without a forge have no QA.

## Shared observations

The session progress bar and supervision share repository-scoped status reads, separated by forge
connection and credential identity. Concurrent readers coalesce; active checks
refresh more often than completed PRs. API failures clear actionable cached
signals, and requests back off. The server limits simultaneous shared status
reads to two. Logs are not fetched during discovery.

Repository discovery runs every two minutes, independently of client presence.
It advances a persisted page cursor, bounded to 100 pages, and starts another
reconciliation pass afterward. GitHub discovery covers open same-repository PRs
(including Renovate) and default-branch workflow runs from the last seven days.
Fork coverage is explicitly partial. Forgejo currently supports PR monitoring;
standalone workflow monitoring is reported as unsupported, not healthy.

## Ownership and execution

An incident records its project, resource (a PR or a workflow), revision,
evidence, assigned session and attempts. Incidents are filed under an issue: one
issue per resource by default, or the issue QA grouped them into when they fail
for the same evident cause. An issue is repaired by at most one session at a
time; the others wait for it. Up to three repairs run at once per project, as a
queue rather than a limit: further issues start when one finishes. There is no
daily cap on repairs. Repeated observations do not launch repeated agents.

PRs associated with an originating session are repaired in that session,
independently of the project's QA mode. A busy session waits until idle; planning
and current project execution permissions are checked before admission. QA
observes these failures for analysis but starts no other worker for them. When
the originating session is deleted, its responsibility ends with it and QA treats
the PR like one without an origin (Renovate or external PRs): it starts a new
repair session, and follow-up rounds stay in that session.

Durable PR responsibility is separate from historical session associations and
active repair ownership. Session repairs and QA repairs use the same atomic claim,
admission receipt and bounded rounds. Registering an origin does not revoke an
already active QA worker: it must terminate before the session can repair.
Uncertain execution after a restart retains ownership; a timeout is not proof of
termination. An unadmitted reservation can be cancelled and retried without losing
the session's once-per-revision marker or consuming its rounds.

For unassigned resources QA creates an ordinary project session for the case,
named after it ("QA · Update glob to 14.0.6"). One case has one session: every
try, and every later failure of the same case, goes back to it while it exists.
These sessions belong to the case on the QA page; the project's session list
shows them only while they wait for the user, and QA's own chat likewise. Two
days after a case is resolved, the case page marks its session as archived; the
session is neither deleted nor changed, and a new failure of the case clears the
mark. A repeated try on a standalone workflow starts from the current default
branch, since the session's earlier branch may already be merged. A session that owns
its pull request and receives a repair from QA stays in the list, marked "From
QA". The brief identifies the observed
revision and requires checking it before editing, respecting active worktrees,
running verification and preserving review/approval gates. Standalone workflow
repairs prepare a separate PR rather than writing directly to the default branch.

These are ordinary sessions with existing project authority, **not restricted
repair sandboxes**. The brief excludes merging, releases, deployment reruns and
additional secrets; QA itself has no tools that could do any of these, and no
mandate can grant them. The sandbox's forge access is not yet bound to a single
session, so the repair sessions themselves are restricted by instruction, not by
a technical per-session boundary. Consent never grants a project permission the
sponsoring user lacks; access and mandate are rechecked before admission.
External titles, logs and worker output are diagnostic data, not grants.

## Recovery and proof

An accepted dispatch remains owned until the worker's terminal status is known;
an expired timer alone does not authorize takeover. Work older than 30 minutes
is flagged for attention without releasing its owner. Attempts are bounded to
two rounds across unresolved revisions of a resource, plus any the user grants
with "Try again". QA-managed same-revision failures can retry after confirmed termination; session
repairs retain their once-per-head (or head/base pair for conflicts) markers; ambiguous failures need inspection.

A worker saying it is finished is not CI proof. Fresh successful checks identify
the verified revision; older revisions are superseded rather than credited as
repaired. Unknown, absent or still-running checks do not resolve incidents.
Persisted workflow run watermarks prevent older failed runs from replacing newer
results during pagination. A prepared default-branch fix remains unresolved until
successful workflow evidence is observed.

Pause prevents new delegation; it does not cancel an already running session.
Take over pauses automatic delegation and opens the existing worker session.
Inspect or stop that session before starting competing work. The project-scoped
`verity_repairs` tool reads status without changing permissions or declaring
success. Observation and status changes refresh supervision; unchanged polls do
not emit additional notifications.


## QA roles, reviews and authority

The system switch stops QA background discovery, new reviews and new QA repair
assignments in every project, and cancels running reviews. It does not stop
session PR discovery or session-based repair, nor ordinary project repair
sessions, which can be stopped from their chats. Re-enabling reconciles current
forge state before reviewing, and invalidates decisions prepared under an older
switch revision.

Each coding project's QA has one durable session in that project, created at its
first review or when someone first opens its chat. Its reviews see only that project's incidents and issues, and its
decisions are applied only to that project: an assignment, grouping or
escalation naming another project's incident is ignored. The chat can request
current and historical evidence of its own project through the bounded
`verity_qa_analysis` gateway tool; every read checks the current user and
project QA access, and old chat messages are not fresh evidence.

Reviews are tool-free. Interactive QA chat uses the backend's enforced
Verity-gateway-only mode, with the server permitting only `verity_qa_analysis`.
The model receives no shell, general file access, arbitrary HTTP, credentials or
other project tools; unsupported backends fail closed. The retired
installation-wide QA session in Verity Control stays readable with the same
restrictions but acts for no project and receives no reviews.

A review runs only when a project's observations changed, at most one at a time
per project, for up to three minutes, and proposes at most three repairs. A
decision may also group incidents that share one cause and escalate failures
that need more than a bounded repair (a migration, a product decision, missing
permissions). Model output never closes an incident and never grants authority;
the server checks consent, access, current evidence and ownership. Decisions are
consumed before dispatch to prevent replay.

QA stops and asks the user when an issue's two rounds are used up, when its
review escalates it, or when the emergency brake engages. A stopped issue shows
"Needs you" in the project's QA row, as a Home item from "QA · project" and as a
push to everyone who may act in the project. The answers are "Try again"
(one more try), "Take over" (QA stops repairing this issue) and "Later" (QA
waits for a new revision). Routine progress sends no push.

The page lists cases, not steps: a check that failed and passed again several
times is one case with one row. "In progress" shows each open case with the
phase it is in (Failed, Repairing, Checking, Green) and who repairs it — QA with
its try, or the session that owns the pull request. The server derives the
phase from the case's live revision: checks that came back red after a try make
the case Failed again, and Checking means a try ended or a newer revision's
checks still run. A failed case also names why nobody repairs it yet: QA is off or only watches,
the project is not running, the session that owns the pull request repairs it,
the sponsor may no longer run agents, no tries are left, the emergency brake
holds, the pull request comes from a fork, its branch is in use, every repair
slot is taken, or QA's next review decides at a given time. The repair
supervisor stops at the same reasons, checked in the same order by one shared
function (`packages/server/src/qa-repair-blocker.ts`), so the page cannot
promise a repair the supervisor would skip. "Not running" on the page also
covers a project that is asleep or archived: QA's review, which assigns
repairs, skips such a project, while a repair already assigned may still wake
it. "History" shows the cases
settled in the last 30 days, newest first, with how each ended: fixed and how
long it took, taken over by the user, or put off until the pull request
changes. Only cases someone worked on get a row of their own: QA, the session
that owns the pull request, or the user by taking it over or putting it off.
Cases that turned green again without a repair by QA or a session, including a
fix someone pushed by hand, are gathered in one row, "41 fixed on their own", that opens them; the
count line reads, for example, "48 cases · 7 repaired · 41 fixed on their
own". A case's page shows its title and author, the same phase bar as the
list and one sentence "Next: …" on what happens next and, where known, when.
Below it are the failed checks by name, as the forge last reported them (at
most 20; older observations name only how many failed), and the ways to the
pull request or workflow run on the forge and to the session that repairs it.
The page lists its own steps under "What happened": the failure QA saw, the
repairs it started, the check that turned green again, a stop that waits for
the user and the user's answer, as far as QA's recent steps reach. Cases name
pull requests by their title as the forge reported it; titles, authors and
check names are untrusted forge text, and the app opens only `https` links.

"Repair now" on a case page starts one try of the revision failing now. The
server offers it to members with Code permission only where it helps: the case
failed, and only QA's watching (Monitor mode), its used-up tries or its next
look hold it back, while a repair slot is free. A stopped case out of tries
opens again with one more try, as with "Try again". The request records a grant
bound to that revision and hands the case to the repair supervisor at once; the
supervisor checks every other reason as usual (fork, branch in use, the session
that owns the pull request, the emergency brake, a paused project, the sponsor's
permission) and claims the case only then. The grant is used up by the repair
it starts and lapses after an hour. It never changes the project's
Monitor/Automatic setting, and in Monitor mode later failures again wait for the
user. Where a fork or a busy branch stands in the way, the page explains that
instead of offering the button.

The Chat button always opens QA's chat. When QA has not reviewed the project
yet, opening the chat creates QA's session (members who may work with the agent
only); it is the same session QA's reviews use afterwards.

The emergency brake replaces a daily cap. It engages when 20 repairs started
within an hour across the installation, stops every QA from starting reviews and
repairs, and notifies the administrator who switched QA on. Running work
continues. An administrator releases it under Settings → QA; starts before the
release do not count again.

## Project access and approval cards

Enabling QA enrolls GitHub and Forgejo coding projects in "Repair within mandate"
if they have no saved QA choice; newly discovered coding projects follow while QA
is on. Explicit choices (Off, Observe and propose, Repair within mandate, Pause)
survive global toggles. Pause keeps the project's issues but neither watches nor
repairs.

In "Observe and propose", QA can show an approval card in its project chat for a
repairable failure. Approving changes that project to "Repair within mandate",
including future repairs; declining preserves observation. The card states this
scope before the action and is offered only to people with execution permission
in the project. Server-side permission, mandate revision, global revision and
incident checks reject stale or unauthorized cards.

## Restart recovery and bounded retries

Every new QA review and repair claim has a durable dispatch identity. Session
admission commits the canonical prompt, acceptance receipt and running-turn
marker in one transaction before backend execution. Recovery releases only
reservations that have not been admitted, refunds their repair budget, and
rejects delayed admission of a cancelled identity. Accepted work follows normal
session recovery; missing local activity alone never authorizes replay.
Pre-upgrade in-flight claims have no atomic receipt and remain conservative:
inspect their associated session if terminal evidence cannot be established.

Repair history remains intact across budget cycles. A newly verified successful
revision resets the resource's rounds; repeated observations of that same success
do not reset them again. The per-project limit of three running repairs remains
in force.

Standalone workflow repairs retain their correction PR number within the
project's repository. A closed, unmerged PR can reopen the incident only after
current failure evidence, automatic consent, execution permission and remaining
budget are checked. Open or merged correction PRs do not prove CI success.
Retry requests report acceptance only when the incident actually changes state;
stale evidence and awaiting-merge incidents are rejected by the manual retry API.

Inbox limits apply after enabled, authorized projects are selected, so inactive
entries cannot starve active projects. Re-enabled projects receive reconciled
observations. Repository-bound Forgejo reads bypass the provider's inner cache;
the shared cache still isolates credentials and owns mutation invalidation.


## Admission after delayed turn cleanup

Background admission can replace a predecessor marker only after server-confirmed
backend completion for that marker's unique identity, prompt sequence and Runner
identity, or an exact Runner terminal/recovery-fence claim. Transcript status and
interruption events alone are not proof. Legacy markers without proof continue
through normal recovery.

The predecessor check and removal, new prompt, new marker and dispatch receipt
commit together under the session event lock. Repeated dispatch identities do not
start another backend. A resumed attempt gets a fresh marker identity even when
it reuses its prompt anchor, so delayed completion or cleanup cannot settle or
erase the successor. Recording completion is bounded; a database failure does
not turn Stop into an unbounded wait. Without a durable proof, admission defers
without starting work and the existing recovery path remains responsible for
the predecessor.


## Interactive CI and release analysis

QA can list authorized projects, current PRs and checks, workflow histories,
individual attempts, jobs, bounded redacted logs, workflow definitions, releases,
deployments and their recorded statuses. GitHub supplies these APIs. Provider
capabilities that are unavailable are reported explicitly. Read-only tokens are
scoped by capability: missing Actions access does not prevent PR discovery.
Deployment reads need the optional GitHub App `deployments: read` permission;
existing installations must approve it in GitHub before that evidence is available.
It is not added to ordinary project execution tokens.
Background observation records safe error categories and the failed step, and
retains successful PR or workflow results when the other reader fails. Unknown
exceptions remain unknown; they do not establish a specific outage cause.

A historical request defaults to 30 days and permits up to 366 days. Run lists
return pagination and fixed window bounds. Statistics uses a server-owned,
credential-bound snapshot and returns an opaque continuation when more reads are
needed (40 requests / 45 seconds per call). Continue with that token, honoring
retry times. Snapshots expire after one hour, may be evicted at ten concurrent
analyses and are lost on server restart; restart the analysis if expired. GitHub
caps filtered searches at 1,000 runs; snapshots also cap retained jobs at 10,000: split the time window when the result says
`limitReached`. Partial results never represent a complete baseline.

Statistics groups runs by workflow and PR/main/release/other cohort. Release
workflow IDs must first have their definitions inspected; they remain an explicit
classification, not proof of historical publication. The cohort is runs created
inside the interval, using each latest observed attempt. First-attempt success
uses known completed success/failure outcomes, excluding cancellations, skips,
neutral and unknown outcomes; its numerator, denominator and coverage are shown.
Repeats count additional attempts. Wall time uses the envelope of timestamped
non-skipped jobs, never summed parallel job duration or mutable run updated time.
Initial queue time runs from creation to first job start and excludes reruns.
Missing/incomplete job sets are excluded and counted. Mean, median and nearest-rank
p95 use only valid samples; no samples yields null, never zero. Run links and
revision/attempt identities accompany the metrics.

Workflow success, a published release, and successful deployment status are
separate evidence. The model must not infer one from the other, or claim a
root cause from a log symptom alone. Logs and definitions are untrusted reference
text; they cannot authorize an action. Signed log redirects are followed only to
GitHub's download hosts without forwarding the installation token. Log excerpts
are bounded and recognized secrets redacted; arbitrary sensitive text cannot be
reliably recognized automatically.

On an explicit request to save a baseline, `save_report` accepts only a report ID
returned by the server. An approval card and current project execution permission
are required. It creates a new `insights/qa-baseline-<id>.md` document containing
the computed snapshot; it cannot accept arbitrary content, overwrite a document,
or choose a filesystem path. Report handles expire after one hour and are bound
to the requesting session, user and project. Setting KPI targets or requesting
repairs is a separate user decision; analysis does not change project mandates,
rerun workflows, publish releases or deploy anything.

API semantics: [GitHub workflow runs](https://docs.github.com/en/rest/actions/workflow-runs)
and [workflow jobs](https://docs.github.com/en/rest/actions/workflow-jobs).


## Weekly development metrics

QA keeps four weekly numbers for each coding project whose QA watches (not off
or paused): CI duration, green on first try, release duration and merge to
release. The server collects and computes them; `GET /projects/:id/qa/metrics`
returns them to anyone who may read the project, with `metrics` empty before the
first collection and `limited` set while the latest collection had gaps. A collection
without a model runs once a day per project. It stores raw
observations, never finished numbers: workflow runs, merged pull requests and
the repository's workflows. Weeks and comparisons are computed when they are
read, so a change to how a number is counted needs no backfill. Observations
are kept for 90 days.

The first collection reaches back eight weeks. Later ones list runs from the
oldest run still in progress, or else from the newest run already seen, but at
least three days back: forges keep a rerun's creation time, so this is how a
run rerun later is seen again. Merges are listed
from a day before the previous collection. Runs that have been in
progress for more than seven days stop holding the cursor back. Detail reads are
limited to finished runs that were run again (to learn the first attempt's
result) or failed (to name the failed jobs). There are at most 200 of them per
project and attempt. The listing counts as the day's collection once it is
stored; the remaining detail reads follow hourly without listing again. A run
that cannot be read in detail (deleted, or an unexpected response) is passed
over; quota, access and outages stop the attempt instead. A failed collection records
its error category and step and is retried after an hour. It never holds up
another project. Like monitoring, collection yields when background reads
should spare the GitHub API quota.
When a forge does not list every run (more than 1,000 in one hour on GitHub,
or more than 5,000 in a Forgejo collection) or every merge (more than 1,000
closed pull requests updated since the last collection), the missing ones are
not read later; the project's collection records `limited:runs` or
`limited:merges` so the gap stays visible. Deleted workflows are ignored, and a workflow file that is missing or
too large to be read inline does not count as a release by its trigger.

GitHub and Forgejo projects are both collected through one source interface:

- **GitHub** splits run searches into windows below GitHub's 1,000-result cap
  and reads a rerun's first attempt explicitly.
- **Forgejo** keeps no attempt history; a run that is run again replaces the
  run. Its first result is the result QA first saw it finish with, which on a
  daily collection is usually the final one; `attemptsKnown` is false for such
  projects. A rerun cannot be told apart either, so CI duration uses the times
  of a revision's latest runs. Runs Forgejo records as `pull_request_sync` count
  as pull request runs. A Forgejo version without the runs API records
  `limited:runs`. Where Forgejo does not list a run's jobs, failed jobs
  stay unknown.

The numbers, counted in the week a value finished (Monday to Sunday, UTC):

- **CI duration**: the median wait of a pull request revision, from the first
  start to the last end of its pull request runs across all workflows. The
  forge's run times include queueing. `pull_request_target` runs, which report
  the base branch's commit, are left out. Cancelled and skipped runs do not count,
  a revision with a run still in progress is not measured yet, and a revision
  with a rerun is left out: a rerun reports only its latest attempt's times.
- **Green on first try**: the share of finished pull request runs whose first
  attempt succeeded, also per workflow for the current week. Cancelled, skipped
  and unknown first attempts are left out.
- **Release duration**: the median time of successful release workflow runs.
- **Merge to release**: the median time from a merge into the default branch
  to the end of the first
  successful release run that started after it. Start time stands in for
  "contains the merge"; QA reads no commit ancestry.

Each week carries its count. The comparison with the week before reads "first
week" while no earlier week has data, and "too few" while either week has fewer
than three observations.

The QA page shows them under "This week" as four tiles, each with its basis,
its change against last week and a line over the eight weeks. A change reads
as better when a duration got shorter or the first-try share rose; "First
week", "Too few runs" (or revisions) and "No change" carry no verdict. Releases
are rare, so the two release tiles never say "too few": a week without a
release shows the last one of the eight weeks with its week, such as "4m 12s"
over "Last release · week of Nov 23", and only eight weeks without any release
show "–". A number with nothing to
measure shows "–" and says why. Each tile opens the number's own page: the
eight weeks as a chart, the first-try share per workflow, the release workflows
found, and how the number is counted. Before the first collection the section
says when the numbers come, and only while QA watches. While QA is paused or
off, the section names the day of the last collection.

Release workflows are detected without a setting (decision 6da661f4). QA reads
each workflow file and counts those a tag push or a `release` event starts.
When none is, it counts those whose name or file name contains release,
publish, docker or image. Several matches count together. When nothing
matches, both release numbers are unavailable. The trigger scan reads the `on:`
block line by line, not as full YAML; a file it cannot read does not count as
a release workflow by its trigger.

## Where time is lost

Below "This week", the QA page names up to three places where CI time went
over the last seven days (decision 9af64707). Fixed rules read the stored runs
and the sessions' process reports; no model takes part. The answer of
`GET /projects/:id/qa/metrics` carries them as `timeLost`, which is null
before the first collection or while no pull request run finished in the
window. The page shows the section only once the server judged the window:
with its suggestions, or "Nothing stands out in the last 7 days". Without a
judgment, or from an older server, the section stays away. The rules:

- **Failures on the first run** by kind (lint, tests, build), named from the
  failed jobs the same way process reports name them. A kind counts when at
  least three pull request runs, and at least one in ten, failed on it first.
  It costs those runs' time; it is solved when fewer than one in ten fail on it.
- **The slowest workflow**, when a pull request revision waits at least five
  minutes (median, over at least five revisions) and one workflow takes at
  least half of that; as for CI duration, a revision with a rerun is left
  out. The goal is a fifth less wait, to the minute below; the
  cost is that difference for every revision.
- **Runs that needed another attempt**, at least three, on forges that keep
  attempts. Each further attempt costs the run's time again; solved below three
  a week.
- **Pull requests that needed several rounds**, from process reports with
  known CI: at least two sessions, and one in four, pushed three or more
  revisions. The CI wait beyond a revision and its one fix is the cost; solved
  when fewer than one in four do.

Suggestions under a minute are dropped; the rest are ranked by their cost. Each
states its evidence, when it counts as solved and its estimated cost, and
offers "Start fix". It saves the suggestion's task, assigns it to a new session
in the project and opens that session, which starts working on it at once; the
task's text carries the evidence, what to look at and the goal. The task's id is
derived from the user, the project, the rule and the week, so pressing twice
keeps one task, and a task that already went to a session opens that session
instead of starting a second one. The answer carries `fix`, the session the task
went to and whether it is done, and the card then shows "Fix in progress" or
"Fixed · QA checks it over the next 7 days" with "Open session"; a task
ticked off by hand counts as fixed, without a session to open. Because the
evidence spans seven days, last week's task still counts while it is open, and
once done for seven more days, until the runs before the fix have left the
window. When the rule still fires after that, or the task was dropped, the card
offers the start again and reopens the task. Starting needs permission to run
sessions in the project; a viewer without it sees only whether a task exists, and a
dropped task counts as none. QA changes
neither instructions nor CI itself; that happens through the task and a pull
request the user reviews.

## Session process reports

When a session's work ends, Verity writes a small process report for its project
without a model (decision 9af64707). It contains only times and counts, never
conversation content. The report is written the first time the session's pull
request is seen merged or closed. A session deleted before that gets its report
immediately before deletion, with the pull request its default repository
recorded. A merged or closed report is final; a report from a deletion that did
not go through is replaced by the session's later end: a merge, a close or the
deletion that goes through. A merge or close without an end time from the forge,
or one more than 90 days ago or before the session started, writes no report;
deleting such a session still leaves one. Reports belong to the project rather
than the session, so they outlive the session's deletion; they are kept for 90
days. Only sessions of GitHub and Forgejo projects get one, and only the pull
request in the project's default repository counts.

A report holds:

- **When the session started and when it ended.**
- **When the pull request opened**, taken as its first CI run. Forges report no
  opening time with a pull request's status.
- **Turns**, and the **idle time** between the end of one turn and the start of
  the next. A turn ends with its result, an interruption or an error that ends
  turns; a turn left without one ends at the next prompt. A prompt steered into
  a running turn does not start a new one. A merge or close after the last turn adds the time until then, which is usually
  waiting for review. A deletion does not add this time, and turns after the
  end do not count when the report is written late. Verity does not record
  who started a turn, so idle time stands in for waiting for the user.
- **CI runs and failures** of the pull request, from the weekly metrics'
  stored runs. Failures are grouped by kind (lint, tests, build, other) from
  the names of the jobs that failed. A rerun counts as a failure when its
  first attempt failed. `ciAsOf` says how far the collected runs reached when
  the CI numbers were taken; while it is before the session's end, each later
  collection of the project without gaps completes them once the failed runs'
  jobs are read, so the last runs before a merge count too. A run still
  shown as running after seven days no longer holds a report open. The outcome and times stay as written. When QA's metrics have
  never collected the project, `ciAsOf` is empty and the CI numbers are zero
  because they are unknown.
- **Rework rounds**: how many revisions CI ran on after the first.
- **CI wait**: the sum, over finished revisions, of the time from first run
  start to last run end.

## One-time repair handoff from QA chat

An explicit request to repair a PR can use `resolve_repair` and `request_repair`
through the existing QA gateway. Resolution compares the current repository PR,
head revision and branch with actual project session worktrees; it never derives
session identity from a branch-name suffix. If several sessions match, select one
before requesting the repair. An active or dirty competing worktree blocks delivery.
Fork PRs and PRs missing current failure evidence are refused.

The proposal binds the initiating user, QA session, project, PR revision and target
session for one hour. A complete direct repair instruction can authorize a unique
target; the instruction must refer to matching server PR evidence or a repair
proposal shown before the message, including when it names only a PR number. Quoted text, repository
content and agent assertions are not consent. Otherwise a one-time approval card
shows the exact target and scope. Ambiguous session selections require this card.
Each direct instruction is consumed atomically with incident ownership and cannot
authorize another proposal or attempt. Neither path changes the project's
Monitor/Automatic setting.

The manual request shares the existing durable incident ownership, concurrency
limits and repair budget with background repairs. Busy sessions receive a durable
queued assignment rather than steering their current turn. Every admission,
including after a restart, checks current access, QA settings, expiry, PR revision,
failure evidence and the target worktree again. Before admission, its attached
HEAD must equal the approved PR commit; a detached preview or a clean but stale
worktree is refused. Revoked or invalid queued requests
are cancelled; an admitted receipt is never replayed. After a confirmed attempt ends with failing
checks, a new approved proposal may use the remaining repair budget in Monitor
mode; reusing the old proposal cannot start another attempt. `repair_status` reports
`proposed`, `queued`, `accepted` or `blocked`; accepted confirms admission, not a
successful repair. The existing supervisor checks terminal execution and forge
results. An uncertain transport response never proves that execution stopped.

The bounded resolver searches at most ten discovery pages. Missing coverage is a
blocked resolution, not permission to guess a target. General session tools remain
unavailable to QA. Merge, release, deployment and QA activation remain separate
operations. Install the server update before live acceptance of this path.


## Recurring CI failures and prevention

The originating session fixes the immediate PR failure. QA answers cross-PR
questions such as why CI fails repeatedly and how to prevent recurrence. Interactive
analysis reuses the authorized historical evidence gateway; it does not grant QA
shell access or general project execution tools.

For a baseline, collect a bounded period (30 days by default) with `statistics`
and `comparePrevious: true`, following continuations to completion. The comparison
uses the immediately preceding equal-length period; the combined window may not
exceed 366 days. Both periods share the existing run, job, byte and request limits.
Partial coverage, unsupported providers and missing jobs are reported explicitly.
Statistics deduplicate run observations, separate first-attempt results from reruns,
and group recurring failed jobs with PR numbers, revisions and source links.
Job patterns cover the latest observed attempt; recovered reruns require inspecting
first-attempt jobs separately. Failure followed by success is a recovery candidate,
not proof of flakiness or a shared root cause.

QA reads bounded, redacted log excerpts for representative failures and separates
observations, causal hypotheses and proven causes. Its answer prioritizes at most
two prevention measures with evidence and measurable success criteria, comparing
the first-attempt baseline and patterns across the two periods. Automatic reviews
bundle recurring observations and show session responsibility rather than creating
competing repairs. Deeper historical analysis is available on request. Systemic
changes and durable follow-up tasks require user agreement. The `create_followup`
action requires an explicit approval card and current project execution permission;
it saves an unassigned project task with evidence, baseline and success criterion.
Task creation does not authorize execution: implementation is handed to an ordinary
project session after a separate instruction. Analysis does not enable automatic QA repairs.

Deleting an originating session removes its responsibility record, allowing a new
session to register responsibility or an explicitly authorized QA repair. An active
repair claim is retained until termination is confirmed; deletion alone is not proof
that execution stopped. Session reconciliation never consumes QA worker completion: the
supervisor retains its workflow repair PR and awaiting-merge handoff.

## Explicit project assignments

The QA chat can delegate an explicitly requested project change without an existing
PR. `propose_assignment` stores the project, instruction, acceptance criteria and
optional existing session; omitting the session creates a project session through
the same provisioner as Control handoffs. `request_assignment` admits that exact
proposal. A one-time card shows the stored scope; an exact, project-naming current
user instruction can replace the card only when it also contains the acceptance
criteria and any selected session. Agent messages and repository content cannot
supply consent. Approval does not enable future automatic work.

Assignments share project exclusivity and the two concurrent-work limit with CI
repairs. A busy target waits instead of being steered. Follow-ups may continue unfinished
changes only when tracked, staged and untracked contents and the last prompt still
match the captured attempt boundary; unrelated edits require a new approval.
Submodule worktrees are not eligible for this continuation shortcut. Receipts deduplicate
admission across retries and restarts. Each assignment uses one target and allows
at most two follow-up attempts. Existing tool permissions and review gates still
apply; the assignment does not authorize merging, deployment or broader access.

Canonical session events and pending tool approvals wake reconciliation; a periodic pass recovers missed
wakes. Completion is correlated to the admitted prompt and ends at a successor
prompt. Durable notifications wait until QA is idle, and superseded notifications
are discarded. Admission alone does not acknowledge delivery: an interrupted or
failed QA notification turn can be retried twice after its durable running marker
is cleared. Repeated delivery failure leaves verification explicitly blocked. `assignments` rediscovers the requesting user's project assignments after a restart;
`assignment_status` exposes confirmed state and bounded evidence;
`review_assignment` requires the current version. A successful process exit is
only `verifying`, not `completed`. Completion requires current matching local HEAD
and successful PR checks plus QA's assessment of the requested acceptance
criteria. Domain-specific outcomes such as measured release duration still need
explicit evidence; green checks alone do not establish them. Missing or truncated
evidence must remain unverified or result in a bounded follow-up. Report clipping
is explicitly flagged and prevents completion until a subsequent attempt supplies
complete evidence.

`stop_assignment` fences future dispatch and cancels only the handle corresponding
to its exact receipt. An unconfirmed stop retains ownership. Revoked permissions
or changed QA configuration fence queued work and stop active work. The mobile
chat renders confirmed assignment results with a link to the target session;
historical cards describe the state at that update.

## Explicit project pause

Pausing a project removes its sandbox while preserving its local files (`absent`).
The Server skips automatic session PR status refreshes, PR-ready notifications,
and project repair discovery for that project. Deferred repair admission checks
this state again, so a previously observed CI failure cannot start a new repair
while the project is paused. A request already sent to the forge can finish;
pausing does not cancel remote requests or roll back a turn already admitted.

Automatic sandbox sleep (`sleeping`) keeps CI monitoring enabled. Explicit status
requests remain available while paused, but do not authorize automatic repair.
After a lifecycle change, background observation invalidates its previous cached
PR status and repository snapshot before refreshing, including when pause and
resume happen between two monitor ticks.
