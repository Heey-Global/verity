# Session progress bar

A session that changes code shows its progress in one bar above the composer.
It replaces the separate pull request and mockup bars. The plan approval card,
the local "Save to project" bar and change submissions for members without Code
stay separate elements.

## The lane

The lane has six phases in a fixed order:

| Phase   | Belongs to   | Done when                                                  |
| ------- | ------------ | ---------------------------------------------------------- |
| Plan    | task         | the plan was implemented or its mockups approved           |
| Code    | task         | a pull request exists and the agent is not working on it  |
| Review  | task         | the Server's review of the branch passed, or a person passed it; with an older server, the pushed head passed the pre-push review gate |
| CI      | pull request | every check of the pull request passed                     |
| Merge   | pull request | the pull request was merged                                |
| Release | pull request | the GitHub Actions of the merge commit passed              |

A thin divider separates the task phases from the pull request phases. A phase
that does not apply — no plan for a small fix, no Actions after a merge — stays
in place and is drawn faint, so the lane keeps its shape in every session.
Mockups are part of Plan.

The lane follows the color roles of docs/design-system.md and uses few of them so
the running phase stands out: `signature` (magenta) for the phase in progress,
like the mark of a working session; `success` (green) for finished phases;
`attention` for a failure; and one neutral gray for every phase still to come —
a merge that is ready included, which only its bold label sets apart. `action`
(cyan) stays with what can be tapped, such as the link of an unfolded step. The
status line keeps its icon neutral unless something failed.

At most one phase is in progress at a time: the one the status line names. When
another runs beside it, such as CI on a head that a new review is about to replace,
its segment is a faint magenta and the status line adds it ("Reviewing · round 1 of 3 ·
#3583 CI running"). A running phase is never gray.

The lane follows one branch: the one under review while a review runs, waits or
failed, else the one checked out in the session's worktree. It shows the pull request
of that branch. Without one, an open task list, commits on the branch or its review
mean the agent works on something new, and the lane shows no pull request; the
earlier ones stay in the list. Only a branch without work of its own keeps the newest
open pull request of the project's own repository, else the most recently finished
one, so a merge stays visible through its release. When a merged pull request's branch
opens the next one, the lane shows the new one, even before the list is read again. Starting or ending a turn does not change which pull request
the lane shows. While the agent works through a task list on the pull request of
its branch again, for example after CI failed, the lane returns to Code, keeps the
previous round's CI result faint, and withholds that pull request's Merge and Fix;
when the turn ends, both are offered again. The same holds without a task list while
the newest review is of a commit that will replace the pull request's head: a failed CI
of the old head is drawn faint, not red beside the running review.

The status line above the lane names the current step ("Adding filters ·
Task 2 of 3", "CI running · #3583 · 26/41", "Merge conflict · #3584 · main").
The task count comes from the agent's latest open task list. A branch with commits
no other pushed branch has shows the bar from the first commit on, with "No pull
request yet" until there is one. A session without a pull request, plan, mockups,
open task list or such commits shows no bar.

The lane carries no action. Its phases are tabs: tapping one unfolds the bar
upwards to that phase's details, and tapping another switches to it, so only one
phase is unfolded at a time. The chevron in the status line unfolds the bar at
the current phase — the first one running, failed, ready or waiting for the
person, else the last one finished — and folds it again. The selected phase sits
on a quiet fill and keeps its lane color.

Each phase shows a short status in the lane's color and only what the app
already knows:

| Phase   | Details                                                                  |
| ------- | ------------------------------------------------------------------------ |
| Plan    | the plan's title and the number and review state of its mockups          |
| Code    | the agent's open task list with each task's state, the branch, the pull request or "None yet" |
| Review  | the Server review's round, findings and blocking count, or that the pushed head passed the pre-push gate |
| CI      | passed, failed and running checks of the pull request's head and its commit; a result kept from the previous round says so |
| Merge   | ready, merged, conflict or why the merge waits or is blocked, and the base branch |
| Release | the counts of the Actions that ran on the merge commit                   |

The pull request phases link to the pull request on the code host. The CI phase
never shows the counts of a merged pull request: those describe the merge
commit's Actions and belong to Release.

While the bar is unfolded and the session has pull requests, a row above the
lane opens all of them, grouped by who has to act: **For you**, **Needs
fixing**, **Running** and **Done**. Each pull request shows its own CI · Merge ·
Release lane and opens on the code host; merged and closed ones can be hidden
from the session.

## For you

Above the lane, one line appears only when the person has to act or should
know something. It shows the most urgent item with its action and counts the
rest ("+2"), which open as a list:

1. **Release failed** — the Actions of a merged pull request failed; the change
   is already in the default branch. *View* opens it on the code host.
2. **Mockups** — presented screens wait for review. *Review* opens them. The
   line stays after every screen is marked, until the person tells the agent in
   the chat what to do.
3. **Merge** — every Merge button lives here, including the one for the pull
   request the lane shows. A pull request that only a maintainer may merge,
   that the code host blocks, or whose status cannot be read shows "No merge
   access", "Blocked" or "Refresh" in the same place, and the line names that
   state instead of "Ready to merge". While the session is open, a status that
   could not be read is tried again within about half a minute. A refused merge stays
   visible until the pull request changes, on a line of its own under the
   title.
4. **Review missing** — the code host would merge the pull request, but its
   newest commit has no Verity review, so Verity will not
   (docs/code-review-receipts.md). The lane reads *Review missing* with the
   commit, and the Review phase is open, not green. *Request review* sends the
   agent a fixed message to review that commit; someone who may only read the
   session does not get it. While the Server reviews, the lane says
   *Reviewing* and the line asks nothing. A conflict or failed CI comes first:
   those are the agent's to fix.
5. **Merge conflict / CI failed** on a pull request the agent is not working
   on. *Fix* sends the agent a message naming the pull request and the problem;
   someone who may only read the session does not get it.

## Limits

- The Review phase follows the Server's newest review of the session's branch
  (docs/code-review-receipts.md) until its pull request is merged or closed:
  *Reviewing* with the round, *Review found issues* while the agent is idle, the
  agent's next round while it works on them, *Review dispute* waiting for the
  person, *Review limit reached* in red and also waiting for a decision, and a
  found secret or a failed review in red.
  A review that has not cleared — running, waiting for the person, or failed —
  keeps the bar even with nothing else to show. A review waiting for the person
  is decided on the pinned review card above the composer, shown to people with
  Code. Without a Server review, a pushed head counts as reviewed, because
  every push passes the pre-push review gate.
- CI and Release show counts only. Individual check and workflow names, their
  durations and failed steps are not yet reported to the app.
- Blocked pull requests are not yet handed to the agent automatically; *Fix*
  is the manual way until they are.
