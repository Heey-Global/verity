# Releases

See [Staging and production releases](staging-releases.md) for the candidate
channels, production promotion PRs, separate mobile app, and channel switching.

Verity has three products and four delivery paths: Server, website, native
mobile, and mobile OTA. Changes accumulate in an open approval pull request;
merging that pull request approves a specific release candidate. Ordinary source
merges do not approve a release.

| Product | Approval | Delivered artifact |
| --- | --- | --- |
| Server | Release Please PR, then production promotion PR | Verified images, signed staging and stable update channels |
| Website | Release Please PR | Versioned, smoke-tested website image |
| Mobile native | Release Please PR, then production promotion PR | Separate Staging and production TestFlight binaries; approved production build verified for internal TestFlight testing |
| Mobile OTA | Staging Release Please PR, then rolling production promotion PR per runtime | Separate Staging OTA and a specific approved production EAS update group |

## Update helper container retention

Successful runtime and project-network signature verification containers are
removed before subsequent preparation starts. Installation containers remain
available until completion is verified so interrupted host work can be resumed.
After committed cutover and successful companion reconciliation, the Updater
also removes successful helpers belonging to that exact update, and stopped or
never-started Compose bootstrap containers for its deployment. Reconciliation leaves failed or
ambiguous host helpers and helpers from other update attempts intact.
Cleanup uses non-forcing removal for reconciliation and preserves volumes.

This change ships in the Server release, including its bundled Updater. Prompt
verification cleanup applies when the installed Updater contains the fix;
changing the target image alone does not alter predecessor behavior. The
successor's companion reconciliation can clean its committed update's successful
leftovers. No sandbox toolkit release is required for this change.

## Runtime renewal recovery compatibility

The runtime renewal fix explicitly authorizes Docker's `label=disable` security
option for the bounded host-PID install helper. Other security options still
require an exact match. An owned helper that has never started can be replaced;
started helpers remain available for recovery after a disconnected Updater.

Renewal executes in the **already-installed** release, so updating the target
image cannot repair the installed Updater's authorization check. Hosts running
an affected release (including 4.74.0 and 4.75.0) need one run of the official
installer in Repair mode to refresh host runtime support before retrying the
update. Subsequent updates from a corrected installed release can renew it
automatically. This fix does not alter already-installed images.

Failures before the install job starts report that the host is unchanged.
Failures after a possible start remain recovery-required unless restoration is
verified. After an external Repair, update status rechecks the target's declared
service capabilities and exact Docker runtime registrations before offering a
fresh attempt. The journal's failure record remains intact.

Project network protection provisioning uses a separate host service. Its bounded
helper exposes the direct systemd manager socket, not the system D-Bus socket.
`systemd-run --wait` requires the latter even as root, so the helper submits the
service without that option and observes its state and an atomic result instead.
Each launch has a persisted identity; resumed helpers observe running host work
without restarting it, and completion must match that launch. A missing result,
failed service or expired wait never establishes successful restoration. A
successful invocation that reports an unsupported native profile remains distinct
from available network protection and is not cached as ready.

The provisioning payload is bundled in the target image. Hosts affected by the
system-bus mismatch need a newly approved signed target containing the correction;
changing source code does not alter an already published target. Improved
Updater error classification takes effect once the installed Updater contains
that change. Provisioning errors then identify the job, stage and exit status and,
when a matching helper diagnostic is available, an allowlisted phase and code.
Raw helper errors and private configuration are not included in those diagnostics.
Local fixture tests do not establish a successful live update: verify the actual
server version and host network-protection readiness after an authorized retry.

Startup recovery refuses to create a bootstrap Server beside an existing managed
generation. If the Gateway has lost its persisted selection, a promoted or
rolled-back journal can restore its confirmed Server identity after validating
it against the sealed deployment; ambiguous state remains an explicit error.
The Gateway already restores its persisted backend before opening its listener.

## Staging Network protection assessment repair

Automatic Staging assessment now accepts installer-generated managed deployment
identifiers and Docker 29.8.0 alongside 29.9.2 without upgrading or restarting
Docker. Exact runtime, artifact and host identity checks remain required; this is
not production profile acceptance. The provisioner prepares the reviewed relay
runtime after admission.

Failed assessments expose fixed precondition diagnostics and fail the host job
instead of recording successful completion. Installed-state reconciliation retries
legacy completion markers using a new operation identity. Deliver the repair
through a normal signed server update; actual readiness and allowed/blocked
traffic must still be verified on the updated Staging host.

## Network protection retrofit readiness

The managed Network protection retrofit prepares a host controller, persistent
recovery, exact native prerequisites and authenticated destination inventory.
Production requires an accepted native profile and fresh host health. The
accepted profile list is currently empty. The regular signed Staging update can
separately authorize an explicitly unaccepted assessment on supported native
hosts, with exact identity checks and startup revalidation. This does not supply
production acceptance. Assessment attempts conservatively block changing to
Stable; automated deactivation and marker clearance are not yet implemented.

Installed updater admission still controls target provisioning. Older releases
need the automatic compatibility sequence; already-installed caller timeouts
must be included in native repair/retry acceptance. Updating preserves the default-off
switch and existing projects. Once the host is healthy and admitted for its
production profile or explicit Staging assessment, enabling the
switch affects the next project container start. See
[managed installation and recovery](project-egress-managed-install.md) and
[native profile evidence](project-egress-native-profiles.md).

## Release ownership

Backend, native mobile, and website retain separate Release Please configurations
and version manifests. Their generated files are disjoint, so one product's
version change does not create a conflict in another product's release PR.

Release membership comes from changed paths; the Conventional Commit squash title
controls the version bump and changelog. `feat` produces a minor release and
`fix`/`perf` a patch; `!` marks a breaking change. Use release-neutral types such
as `test`, `docs`, `ci`, and `chore` when no product behavior changes. CI validates
the PR title for every author, including automation. No intent file is required.

The Server package is rooted at `.` and excludes `.github`, historical `.release`
metadata, `apps/mobile`, `packages/mobile`, and `docs`. Mobile and website keep
their own configurations and path ownership. A mixed PR can affect several
products. Co-located tests and root documentation must use the appropriate
release-neutral title; Release Please exclusions are directory prefixes, not
file globs.

The shared root lockfile remains a Server build input. A `fix(deps)` changing it
can therefore produce a Server patch even when the dependency is mobile-only.
This conservative policy avoids suppressing dependency-only Server security
fixes; it does not claim dependency-level release isolation.

Squash-only merging preserves one authoritative title per product change.
Migration from the former `.release/backend` package keeps the same manifest
version, `server` release branch, `v` tags, root changelog and version file.
Historical release boundaries remain readable; migration never bootstraps a new
history or publishes a release by itself.

## Changes that require operator action

Some changes cannot be made safe by the Server alone: a Sandbox boundary binary
rolls on its own lifecycle (ADR 0006 D9), so a change spanning both sides may
need project containers recreated, and in a particular order. A runbook is not
the delivery vehicle for that — it is reachable only by an operator who has
already hit the failure it describes.

Such a change ships as a breaking one: a `!` on the squash title and a
`BREAKING CHANGE:` footer in its body naming the action and the ordering. Release
Please renders that footer in `CHANGELOG.md`, which is the release notes, so the
requirement arrives with the version that needs it rather than after it. The `!`
is about the operator's deployment, not about a source API — a release nobody can
install correctly without a step they were never told about is the breakage.

The test is what the step preserves, not that a step exists. If the release makes
something that worked before stop working until the operator acts, that is the
breakage and the `!` announces it. If the step only unlocks a NEW capability —
nothing that ran yesterday changes, and an operator who does not want the
capability does nothing — it is a `feat:`, and the step belongs in that feature's
release note and runbook. Both shapes need documenting; only the first needs a
version number that makes people read it.

Two consecutive OpenCode changes both shipped as `!`, and only one of them should
have; that pair is why this paragraph exists. They are about different turns, so
keep the classes apart when reading them. Admitting OpenCode to the brokered secret tools (#527) changed
**project-Sandbox turns**: a container provisioned before it had been running
those turns tool-less, and afterwards the boundary refuses them until it is
recreated, so the operator acts to keep what they already had. Running OpenCode's
**control-plane turns** on the dedicated Runner (#532) never touched that class —
control-plane turns were refused by the Server itself, before and independently of
#527, so nothing regressed, Claude and Codex were untouched, and an operator with
no OpenCode control-plane session had nothing to do. That one should have been a
`feat:`; the entry stands in the 1.0.0 notes as cut, since neither history nor a
published changelog is rewritten for it. Past 1.0.0 the same mistake costs a major
version, so it is cheaper to make the distinction here than in review.

Write the footer as an instruction, not a description: what to do, in which
order, and what fails if that order is reversed. The runbook then carries the
recovery for whoever finds out the hard way, and is linked from it.

## Planning and publication are separate

The release lifecycle makes a decision before invoking Release Please:

1. An ordinary eligible source push updates the product's release PR in
   **planning-only** mode. It cannot create a GitHub release.
2. A merged release PR is processed in **release-only** mode. It cannot create a
   second release PR while the first version is still being published.
3. A draft or unresolved publication blocks further planning for that product.
   Recover that release instead of creating another version to hide the failure.
4. Planning requires a known, published release boundary matching the product's
   version manifest and Git history. Missing history is an error, not permission
   to gather every historical commit into a new changelog.
5. A completed Server publication dispatches one planning run of its own. The
   push that published a version could not also plan the next one, and nothing
   else reconciles that: source commits merged before the release would sit on
   main without a release PR until an unrelated later push happened to plan
   one — silently, with no failed run to notice. That run can only plan. It
   refuses every recovery input and stops unless the lifecycle reaches planning
   mode, so it opens a release PR when one is due and does nothing when it is
   not. The Mobile train is deliberately excluded from that planning run: its
   OTA-versus-native decision is derived from the push diff, which a dispatched
   run does not have. Publishing an already merged mobile release PR needs no
   such decision, so item 6 applies to the Mobile train as well.
6. Every run at the main head also owns each train whose merged release PR is
   still unpublished, not only the train its own diff selected. A release
   merge whose run is overtaken by a later push hands its publication to that
   push; if the selection stayed diff-based, a later push that is itself
   another train's release merge would publish only its own train and leave
   the first one stranded with every run green. Ownership is safe because the
   lifecycle refuses a run whose event commit is no longer the main head and
   requires the pending merge commit to be an ancestor of it.

Pending merged release PRs are read from the paginated pull-request REST API,
not GitHub's search index. A merged PR can be absent from search while its
manifest is already on main. Both lifecycle reconciliation and delayed-tag
validation use the same lookup, retaining the pending label, release branch,
bot author, ancestor commit, and manifest-version checks. If publication was
stranded by a missing search result, merge the lookup fix and let the next
eligible push reconcile the original release commit. If workflow files changed
since that commit, the delayed-tag gate prints the exact validated tag and SHA
that an authorized checkout must push before retrying the latest release run.
Do not move the version to newer source or remove the pending label to bypass
the gate.

The first release of a product needs an explicit bootstrap decision rather than
an implicit fallback from an unknown boundary. A delayed trigger must not
replace a newer plan with an older source snapshot.

## Reconciliation sweep

GitHub delivers a push event at most once, not exactly once. A merge whose
push never produced a run leaves a merged release PR, or an approved OTA
candidate, with nothing scheduled to publish it and nothing failing.
`release-reconcile.yml` runs every five minutes as the backstop for that
case. It publishes nothing itself: for a train whose merged release PR is still
pending and whose version has no release yet, it dispatches
`release-dispatch.yml` with `reconcile=true`, which replays the push lifecycle
at the main head under the same locks and gates; for an OTA candidate whose tag
is unpublished and whose approval was followed by no promotion run, it
dispatches `mobile-ota-promote.yml`. A reconcile run accepts no recovery or
re-plan input, and a re-plan accepts no reconcile flag.

It also recovers missing website planning from releasable commits since the
published website boundary, using `website-replan=true`. Website exclusions
from the Release Please configuration still apply, and an unsuccessful planning
run is reported rather than dispatched indefinitely.

It also recovers the later stages the same way:

- an approved Server, native or OTA production promotion whose tag is still
  unpublished and whose approval no promotion run followed dispatches
  `server-production-promote.yml`, `mobile-production-promote.yml` or
  `mobile-ota-promote.yml`;
- a merged Staging OTA release whose `mobile-vX.Y.Z` tag does not exist yet
  dispatches `mobile-ota.yml` at the main head, which stages it exactly like
  its merge push would have;
- a published Staging OTA candidate without its matching open Production proposal
  dispatches `mobile-ota.yml` to recover that proposal from the immutable artifact.
  Ordinary planning pushes do not consume the two recovery attempts. An active
  run or an approved candidate awaiting delivery holds recovery until it finishes.

Ordering is waiting, not failure: an OTA promotion whose native runtime is not
yet production, and a Staging OTA whose native runtime has not reached Staging,
are left alone, and only attempts after that runtime arrived count.

Production recovery allows at most two genuine attempts per approved manifest and
promotion pipeline version: an initial attempt and one retry. The pipeline
fingerprint hashes the immutable Git tree entries for the relevant workflow,
publisher and helper scripts, dependency manifests and mobile configuration;
`scripts/promotion-recovery.mjs` maintains the per-stage input list. Only OTA
includes npm lock/config files and workspace lifecycle manifests, since Server
and native promotion do not install npm dependencies. An ordinary
product merge does not reset this budget. A relevant pipeline fix permits two
new attempts for the same approved candidate, without granting a new approval.

Promotion workflows persist candidate, pipeline and delivery outcome in a
`recovery-v1` job step name. Explicit deferrals and stale-checkout skips consume
no attempt. Reruns under the same GitHub run ID are counted separately through
their attempt-specific job receipts. Historical runs without receipts are
associated through the manifest
and pipeline contents at their run commit; inaccessible or ambiguous evidence
stops automatic recovery. A green historical run is not assumed to have waited:
only evidence preceding the exact runtime's successful native promotion can
exclude it as an old wait. Unexplained green runs without publication require
human inspection. Failed attempts remain counted even after another native run.

The sweep refreshes the candidate release before dispatch and before reporting
completed-run stalls, and checks the exact OTA runtime's production release.
Native completion evidence is matched by runtime, including runs begun before
OTA approval; unrelated runtime publications cannot move the readiness boundary.
For rerun native promotions, attempt-specific delivery timestamps establish the
original transition; the run's latest update time cannot move it forward.
Historical native reruns without that timing evidence require human inspection.
API failures report an unverifiable state rather than assuming publication or
closing a stall. Reads occur at decision points, without continuous polling.
Before dispatch, Main must still match the inspected checkout; the workflow
then verifies the expected candidate and pipeline before any publication effect.
Queued and running workflows still prevent duplicate dispatches. All existing
artifact, review, CI and production approval gates remain mandatory.

Every recovered stage remains idempotent: moving an EAS channel, copying signed
Server image tags, staging an OTA, or reusing a native build Apple already holds.
Staging and planning retain their existing retry rules. Recovery paths remain
the draft recovery inputs on `release-dispatch.yml` and a manual promotion run.

A red cron run notifies nobody, so the sweep's `alarm` job turns its verdict
into one issue labelled `release-stall` (`scripts/release-alarm.mjs`). The issue
mentions the owner when it opens and again only when a new problem appears;
an unchanged state stays quiet. The first clean sweep closes it, so the closed
issues are the record of what was stuck and for how long. A sweep that crashes
before reporting says nothing about the releases: it never closes the issue,
and it raises one only after three failed sweeps in a row, when nothing is
watching releases anymore.

Server changes are collected from its configured root package. Website
changes are collected from `docs/website`; its `concept.md` and `landing-copy.md`
are excluded. Shared deployment or test scripts are not automatically new
website product changes.

## Candidate identity and retry

Source identity and public availability are different facts. Git references
bind a candidate to its source commit; a GitHub draft release is not evidence
that customers can install it. Image digests, signed evidence, EAS update IDs,
and Apple build validation establish what was built and checked.

Retries must retain the candidate's source. Native recovery must not force-move
a tag to current `main`. A source fix requires a new candidate/release decision.
A failed comparison, an unexpected owner, a missing record, or a conflicting
artifact identity stops the workflow rather than guessing.

Remote writes are not atomic across GitHub, registries, Apple, and EAS. Recovery
therefore checks completed effects and performs the remaining ones. In
particular, an EAS channel change may succeed before GitHub release recording;
retry verifies the approved group and channel before finishing the record.

## Server delivery

The Server release includes the toolkit, sandbox, relay, Server, and required
preview images. Existing installation, self-update/rollback, architecture,
provenance, signing, and digest checks remain part of release acceptance.

Generate and upload signed channel evidence before updating the mutable staging
channel. Open a production promotion PR only after the required images and evidence
are complete. Merging that PR advances stable and finalizes the public GitHub release. A partial promotion remains recoverable and
must not be reported as a completed publication.

Keep signing jobs in `.github/workflows/release.yml`: installed Servers trust
that workflow's Fulcio certificate identity. Moving it requires a separate trust
migration, not just a workflow rename.

## Release titles and "Latest"

Every GitHub release is titled exactly like its tag, for example
`mobile-v1.103.0`. Release Please names component releases `mobile: v1.103.0`,
so the publishing step sets the title.

Only a Server release approved for production is marked "Latest". The last step
of the Server promotion sets the badge together with the stable status, after
the promotion has refused versions older than the current stable channel. Every
other publication passes `--latest=false`: without it, GitHub would move the
badge to any new stable mobile or website release.

## Website delivery

A website release publishes `verity-website:vX.Y.Z` after its smoke test. Deployment
pins that version; there is no `latest` tag. The ordinary source workflow also
produces `sha-<commit>` images, but those are not release approvals.

The explicit website recovery inputs on `release-dispatch.yml` resume the
recorded release source. Do not replace the bytes of a published version to fix
a product defect: release a new version. Artifact/tag conflicts must stop
recovery instead of silently moving an existing version.

## Mobile: OTA by default

A published native `mobile-vX.Y.0` establishes runtime `X.Y.0`. Compatible changes
accumulate as OTA patches of that runtime. Feature count and number of merges do
not require a native build.

All release paths use the same native compatibility assessment. For dependency
or configuration changes, compare iOS native fingerprints from independently
installed source trees with the same tool and environment, matching the current
TestFlight delivery target. Pure JavaScript
dependency changes alone must not force a new binary. Marketing version and the
explicit runtime string are excluded from that comparison; native modules,
plugins, native assets, and custom native preparation still matter. Failure to
establish compatibility blocks OTA.

To request a new TestFlight binary without native changes, dispatch
`release-dispatch.yml` on `main` with `mobile-replan=true`. This only opens or
updates the next native release PR (for example, 1.52.0 to 1.53.0); merging
that PR approves the build. Recovery and reconciliation inputs cannot be combined
with this request. Release Please needs releasable mobile commits since the last
native release; with no such commits, no new PR is created. This request does not
force an empty release. Pending publication must be resolved before another release
can be planned. Production still requires its separate promotion PR.

Once `main` needs a different native runtime, its changes accumulate in the
native release PR. Do not publish that source to the old runtime. Supporting
parallel OTA fixes for an older runtime would need an explicit maintenance
branch; the mainline workflow does not cherry-pick a subset automatically.
Native releases become public only after the TestFlight build passes Apple
processing. Compatible source merges then resume OTA delivery for the new line.

## Rolling OTA approval

There is one open OTA promotion PR per TestFlight runtime, not one PR per source
merge. The PR contains the cumulative changelog since the latest **published**
mobile release and points at the newest successfully prepared candidate.

Compatible merges accumulate in a Staging OTA Release Please PR. Merging it
publishes its fixed patch version to Staging and creates a GitHub prerelease.
Each merged Staging release advances the patch, even if production has not yet
promoted the previous one. For example, Staging can publish 1.52.1 and 1.52.2;
the rolling production PR then promotes 1.52.2 and skips 1.52.1.

The native runtime remains X.Y.0. OTA versions live separately in
`apps/mobile/ota/version.txt`; the release PR updates that marker and its changelog.
Candidate references and EAS branches include the source identity. Retries reuse
the recorded groups, and production promotion keeps the same version, source,
and prepared production group without exporting another bundle. Staging and
production have distinct native identities, so preparation exports one group for
each identity before offering production approval.

A promotion manifest binds the runtime, source commit, planned version, EAS
branch, exact update group, and release notes. The staging workflow updates the
rolling PR only after preparing the candidate; the app-authored commit triggers
verification of the new head. Its signed metadata commit is prepared on a temporary
workflow-owned branch, verified, then published directly to the rolling branch
with an expected-head lease. The rolling branch is never reset to bare `main`,
which would let GitHub close its PR as empty. Completion requires one open,
workflow-owned PR at the verified candidate head. Dispatch `mobile-ota.yml` on
`main` to repair a missing proposal for the latest published Staging version;
recovery reuses its recorded EAS groups and retained source maps.

Staging dismisses approvals of older heads right
after writing the candidate and stops if dismissal fails. Promotion independently
rejects any remaining stale approval. Configure required checks on the protected
branch as well.

Merging freezes the manifest used by promotion. Promotion validates that source,
runtime, candidate reference, and EAS group agree, changes the candidate
channel (`production` for new candidates), reads it back, and records the same cumulative notes on the GitHub
release. A later merge to `main` cannot change the already-approved candidate.

## Scheduling, permissions, and migration

`release-dispatch.yml` owns independent Server, native mobile, and website
lifecycle locks. OTA promotion shares the native mobile publication lock so
runtime transitions and OTA activation cannot race. OTA preparation can run
separately because promotion revalidates compatibility and identity.

Each lifecycle queue uses `queue: max` and does not cancel active publication.
Arrival order is not commit order, so source and release-boundary checks remain
necessary. Keep manual maintenance/rollback actions explicit.

Release Please, the Staging OTA proposal and the production proposers write
their branches, pull requests and labels with a short-lived installation token
of the repository's release GitHub App (`actions/create-github-app-token` with
the `RELEASE_APP_ID` variable and the `RELEASE_APP_PRIVATE_KEY` secret). Pull
requests created with the workflow `GITHUB_TOKEN` never emit `pull_request`
events, so earlier automation dispatched CI and Gitleaks against every generated
branch by hand; app-authored pull requests trigger those workflows like any other
PR, and CI classifies them by author and head branch into the owning release
train. The app's `<slug>[bot]` login and `github-actions[bot]`, which authored
the merged history, are the only trusted release authors; workflows pass the slug
to the scripts as `RELEASE_BOT_LOGINS`. Everything else in the release workflows
keeps the `GITHUB_TOKEN`. Do not weaken CI or add a personal token.

Before deploying changed release automation, let old publication jobs finish:
running jobs retain the workflow code and locks from their original commit.
Review existing generated release PRs against the last published release;
close a stale historical replay instead of merging it. The new lifecycle must
not manufacture a release boundary from a misleading PR description.

Old OTA candidates already have versioned tags and branches. Preserve those
references; never repoint them for the rolling scheme. Supersede an old
workflow-owned approval only after the replacement is prepared, or complete its
existing promotion first. Validate the migration against open PRs before merge.

For recovery, dispatch `release-dispatch.yml` with the existing native tag,
backend maintenance inputs, or website version/ref. OTA promotion can be retried
through its own workflow. Always inspect the recorded source and artifact
identity; a successful retry should complete the original operation, not create
a new one under the same name.

## Tag registration and workflow merge ordering

The dispatcher's `register-release-tags` job reserves approved release commits
before entering any product's build queue. A tag records the source commit; it
does not publish a GitHub release, move a channel, or approve production. Release
Please still creates the draft, and the existing train lock still owns planning
and publication. Existing tags must identify the validated source and are never
moved. Registration requires only the standard `GITHUB_TOKEN` permissions.

GitHub can reject tagging an older commit after its workflow contents have been
removed from the current branch. Early registration alone does not close that
race. CI's `release-tag-barrier` checks the base's release tags before a PR changes
anything under `.github/workflows`, including deletions and rename sources.
Ordinary source-only PRs pass without waiting for tags or builds. If the barrier
fails because registration is still running, rerun CI once registration succeeds.
A failed registration needs recovery; merging the workflow change is not a
recovery mechanism.

### Required repository configuration

A repository administrator must enable these settings on `main` after deploying
the workflow. The code alone does **not** enforce merge ordering:

1. Require the GitHub Actions status check `release-tag-barrier`.
2. Enable **Require branches to be up to date before merging** (strict required
   status checks). This invalidates a passing check when another release merges.
3. Apply the rule to administrators and automation; do not grant bypasses that
   can merge workflow changes without the check. Preserve all existing required
   checks and other protections when editing the rule.

Do not substitute a non-strict status rule: two PRs could pass against the same
base, then the workflow PR could overtake the release PR. This setup uses strict
branch protection, not a merge queue; a merge queue would need its own
`merge_group` check coverage before being enabled.

Verify configuration with a workflow-changing PR based on a main commit whose
release tag is absent: the barrier must fail and merging must be blocked. Once
the exact tag is registered, rerun CI and confirm the barrier passes. Then advance
main and confirm GitHub requires the PR to update before merging. Activation is
incomplete until both the required check and strict base freshness are enforced.
