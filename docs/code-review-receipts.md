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
