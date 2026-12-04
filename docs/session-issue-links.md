# Session issue links

A session can be linked to the issue it works on. The session header shows the
issue as a chip such as `#123` next to the branch glyph, and the session row on
Home and the project page shows the same number.

## Where the link comes from

Without any action, a session follows its branch name. A branch named
`<type>/<issue>-<slug>`, for example `fix/123-login-redirect`, links the
session to issue 123 of the project's default repository. Switching to another
branch moves the link along: to that branch's issue, or to none.

The link ends on its own when the code host reports the issue closed. This also
covers a merged pull request that closes the issue: when a session's pull
request merges, the server reads the state of its issue again right away. A
reopened issue shows again for as long as the branch still names it.

The server asks the code host about an issue at most every five minutes while
someone has the session open, and at most every thirty minutes for session
rows. It runs only a few of these reads at a time. When the code host cannot be
reached, the last known state stays in place. An issue whose state was never
read is shown, as before this feature existed.

## Changing the link by hand

Someone who may work in the session (the session's execute permission, as for
renaming it) can change the link from the session header:

- Tapping the chip opens a menu with **Open on GitHub**, **Choose another
  issue** and **Remove issue link**.
- Without a chip, **+ Issue** opens the same issue picker.

The picker lists the open issues of the project's GitHub repositories, with a
search over title, repository and number. Only open GitHub issues of
repositories connected to the project can be linked by hand. Forgejo projects
keep the link read from the branch name.

- **Choosing** an issue links the session to it, also from another of the
  project's repositories. The choice wins over the branch name and survives
  branch switches. When the chosen issue closes, the choice ends for good and
  the branch name applies again; reopening the issue does not bring the choice
  back.
- **Choosing the issue the branch names** hands the link back to the branch, so
  later branch switches move it along again.
- **Removing** the link unlinks the session from the chosen issue and from the
  issue the current branch names. Checking out a branch that names a removed
  issue does not link it again; choosing it in the picker does.

Changes are stored on the server, so they apply on every device and survive
restarts. Issue numbers are kept per repository, so the same number in two
repositories names two different issues.

## Compatibility

The server sends the link as `issue` on `GET /sessions/:id/branches` and on
session rows: an object for a linked issue, `null` for none. An older server
leaves the field out, and the app then reads the issue off the branch name as
before. Changes go through `PUT /sessions/:id/issue-link` with
`{ "action": "choose", "repositoryId": "…", "number": 123 }` or
`{ "action": "remove" }`. The answer is the session's issue after the change.
