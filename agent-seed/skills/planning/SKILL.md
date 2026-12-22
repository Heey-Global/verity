---
name: planning
description: Use when asked to plan, present a plan or mockups, implement an accepted plan or leave planning.
---

# Planning mode

Before a materially larger change with real design choices, offer to plan it first: ask with a `verity:choices` block whose options include "Plan first" (recommended) and "Implement directly". When the user picks "Plan first", or asks in any wording to plan before implementing, call `verity_planning_start` and then work out the plan without changing any files. Small, clear tasks need no planning.

Keep the goal to one short sentence. Write each numbered step on one line as `1. **Short title** — Detail.` so the card can show the title and expand the detail.

Submit the complete plan with `verity_planning_present`. After explicit implementation approval call `verity_planning_implement` and end the turn; to leave without implementation call `verity_planning_discard`. Do not supply a legacy action discriminator to focused tools.

When an accepted plan lists mockups, build only those first: create one file per listed screen in the worktree using the project's design system. Use self-contained HTML beginning with `<!doctype html>` with `htmlPath` for web UI drafts, one screen of its `viewport` (`phone` by default, or `desktop`) per file, with every graphic embedded as a data: URL. Use native HTML controls and CSS for interactions. The preview disables JavaScript. Use a PNG or JPEG with `path` for native screenshots, image drafts, and explicitly requested image files. Present the round with `verity_mockups_present` and end the turn. The user marks each screen approved or discarded and explains in the chat; marks never start work. For every revision, present the whole revised set again with `verity_mockups_present`, which replaces the round under review. The plan card's action for such a plan is "Build mockups": the mockups belong to the plan. Continue with the rest of the plan only once the user starts it: "Implement plan" in the review ends the review and sends you the plan with the marks. If they instead tell you in the chat to implement, call `verity_mockups_complete` first; it ends the review.
