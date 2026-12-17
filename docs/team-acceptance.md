# Two-person team acceptance

**Status** — Pending. Use two devices, separate test identities and a disposable project.
A is the project creator and instance administrator. B is a new member on a separate network
with no direct route to Core. Use an installation with team sharing and Remote Control enabled.
Record the app builds, Core revision, device platforms and UTC time. Agree on a test window
and obtain authorization before issuing any real invitation or contacting anyone.

## Fixtures

- Prepare an isolated project with QA enabled and a stopped issue awaiting a decision.
  Use a disposable local forge with no upstream or deployment hooks. Disable external
  writes. If the installation cannot broker local Git, mark the device Git step blocked.
- Use test-only AI accounts and a controlled OpenCode endpoint. Grant shared OpenCode
  to B individually after joining. Prepare a harmless test action with a Code-only
  project secret, a private secret belonging to A and a local destination that records
  request counts without headers or bodies. Keep real credentials out of evidence.
- Keep B signed in throughout. A waits for each rights change to be acknowledged before
  B starts the next action. Record both the visible result and the independent effect.
  A stale button alone does not establish an authorization failure.

## Run in order

| Step | A | B | Pass condition |
| --- | --- | --- | --- |
| 1 | Revoke a fresh test invitation. | Open the revoked link remotely. | No membership or usable project access appears. |
| 2 | Issue a fresh invitation with Edit only. | Join over Remote Control, then reopen the same link. | Exactly one membership exists, with Edit and without Code or Manage. Reuse creates no second access. |
| 3 | Grant individual shared OpenCode access. | Use a personal account and then explicitly select shared OpenCode in a separate session. | Each turn uses the selected account. Neither person sees the other's private credentials. |
| 4 | Revoke the shared grant while the session stays open. | Request a new turn on that shared account, then use the personal account. | No new shared request reaches the endpoint. Personal access still works. |
| 5 | Verify the local branch tip and destination count. | Try a local push, QA decision and Code-only action. | All three are unavailable or refused. Branch, issue and count stay unchanged. |
| 6 | Grant Code while retaining Edit. | Push a test commit locally, approve the test action for repeated use and open the QA issue. Keep it pending. | The branch advances and the destination records the action. A's private secret remains inaccessible to B. |
| 7 | Revoke Code only. | Without restarting, submit the pending QA decision if possible, repeat the action and try a new local commit push. | No extra repair round, request or branch update. B can still read the project and edit. A can still decide the issue. |
| 8 | Restore Code. | Repeat the secret action without granting fresh approval. | The previous standing approval does not resume. No request reaches the destination. |
| 9 | Remove Edit, then remove B entirely after the read-only check. | Try a new turn after downgrade, then refresh and reopen the project after removal. | Read-only access blocks execution. Removal blocks further project reads and writes. |

Stop on any unexpected protected action. Preserve sanitized evidence and revoke test access.
After the run, remove remaining grants, invitations, test accounts, fixtures and repositories.
Do not retain invitation links, QR codes, tokens, secret values or personal data.

## Evidence

Copy one row per step. Mark unavailable fixtures as blocked. Only mark a step passed after
both participants confirm the observed outcome.

| Step | UTC | A observed | B observed | Before and after (tip, count or issue state) | Pass / fail / blocked |
| --- | --- | --- | --- | --- | --- |
| | | | | | |

## Local regression checks

Run from the repository root with dependencies prepared and Git available.
Use a short temporary directory for Unix sockets.

```sh
TMPDIR=/tmp npm test -- --maxWorkers=1 --no-file-parallelism \
  packages/server/src/project-team-routes.test.ts \
  packages/server/src/brokered-forge-proxy.test.ts \
  packages/server/src/team-join-admission-socket.test.ts \
  packages/server/src/shared-opencode.test.ts \
  packages/store/src/project-team.test.ts \
  packages/store/src/project-team-admission-cancellation.test.ts
```

The QA test changes persisted membership through the team API. The Git test changes the
permission callback on one proxy and checks a real local bare repository. The socket
test uses a simulated Uplink peer. Device behavior and hosted routing still require the run above.
