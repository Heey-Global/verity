# Previews

A preview is something an agent built that you can look at: a page, a website, an app or an API.
It appears as a card in the chat, opens with one tap and can be handed on with a link. This
document describes how that works and why. The transport underneath, its access rules and its
security boundary are described in
[DEV_SERVER_SHARING_CONCEPT.md](DEV_SERVER_SHARING_CONCEPT.md).

## Using previews

- **Open.** Tap the card. The preview fills the screen; the bar above it holds Share, Reload and
  Open in browser. In a browser, apps and folders open in a new tab and pages open inside Verity.
- **Share.** The Share button beside the card or above the preview offers two addresses:
  - **Local network:** anyone on your network can open it without a PIN. Tap to copy it.
  - **Internet:** Create link makes an address that works from anywhere with a PIN until it
    expires. It needs Verity Premium. Nothing reaches the internet without that tap.
- **Find it again.** The Preview button in the session header opens the session's preview, or a
  list when there are several. Previews belong to the session that made them.
- **When it does not work,** the preview says so and offers to ask the agent to fix it.

The first time an app starts, Verity asks whether its command may run. Allow for this session
covers later starts until the session ends or the command changes; Allow once covers five
minutes.

## What an agent shows

Agents report a result with the `verity_preview_show` tool and choose the simplest source that
works. What the user sees is the same for all of them.

| Result                            | Reported as                                 | First opening                            |
| --------------------------------- | ------------------------------------------- | ---------------------------------------- |
| One self-contained HTML page      | the file                                    | Opens at once inside Verity, no server   |
| A finished website with its files | the folder                                  | Opens on the local network               |
| A website or app                  | a managed server and its start page         | Asks to allow the command, then starts   |
| An API                            | a managed server and a page to try it       | As an app; the page sends the requests   |
| A website with an API behind it   | the website; the API once as a helper       | As an app; the website forwards requests |
| A database or background worker   | nothing                                     | No card                                  |

Verity checks the report and answers the agent: a missing file, a page that would load other
files, a folder without `index.html` or a start page that answers with an error is refused with the
reason.

Verity does not turn detected servers into cards by itself. It cannot tell a website from the API
behind it, and a card nobody can place is worse than none. Instead, when a turn ends with a web
server running in the session that no preview names, Verity reminds the agent once per server. The
reminder is a short turn of its own. It waits while the agent plans, after a cancelled or failed
turn, and while the agent has asked the user a question.

## When something runs

Nobody switches previews on or off.

- Opening a preview starts its server. It stays on while it is used, while its session works, and
  while a link to it is live.
- 30 minutes after the last request and the last open WebSocket it pauses. The servers of one
  session pause together, so an API stays up while the website in front of it is used. For a
  folder, its local address closes instead.
- The next visit starts a paused or crashed server again: on its local address, and through its
  link after the PIN. The visitor sees "Starting…", and the page opens by itself.
- A visit starts only the command that ran before, unchanged and still covered by an approval, at
  most three times in ten minutes. Otherwise the visitor sees "Currently offline". An approval
  that ended, including one signed with Face ID, needs its owner again.
- A server stopped on request, by the agent or an older app, stays off for visitors.
- A server runs as the person who started it last. Once they lose access to the project, no visit
  starts it; someone else has to open it.
- The paused servers of a session start together. Each gets the addresses of the others, whichever
  is visited.
- A server whose command nobody approved is never on the network and does not pause, because no
  visit could start it again.

The pause is stored with the server, and the last use survives a Server restart.

## A single page

A page runs its own inline script and shows embedded data, and nothing else. Its policy is set
before any of its content, in the app, in the browser and behind a link alike: no network, no
frames, no forms. It has an origin of its own, so it reaches neither the login nor the storage of
the app. In the web app the frame loads a single-use address, because a page embedded as text would
inherit the web app's own policy. In the native app the page gets no message channel, and a
navigation away from it is refused.

Sharing a page serves that file alone. Files beside it answer as missing. The connector receives
the name of the file, so a connector from before this feature refuses it instead of serving the
folder.

What needs the network, browser storage or other files is a folder or an app.

## Local network

Apps and folders are open on the local network without a PIN while they run. That keeps other
devices, API clients and Expo working, and it is what the start question says. Use Verity on a
network you trust. A page has no address until someone copies one or opens it in the browser.

## Mixed versions

- A newer app with an older Server lists the servers and folders that Server reports and opens and
  shares them the same way. Pausing and starting on a visit need the newer Server.
- An older app with a newer Server keeps its switches. Turning off the last access stops the server
  as before, and visitors cannot start it. Unused servers pause there too.
- Existing links, PINs and local addresses stay valid. A live link to something no agent has shown
  is listed, so it can be stopped.

## Later steps

1. **Versions:** keep earlier states of a preview and share a fixed one while work continues.
2. **Session services:** let a page reach chosen services of its session through a controlled
   bridge, first for an API console. This needs its own security review.
3. **Comments:** mark a place in a preview and send a note to the agent.

Webhooks and API clients over the internet are separate: a link signs in browsers with its PIN,
which other programs cannot do.

## Implementation

- `packages/server/src/preview-tool.ts` checks and records a report;
  `packages/store/src/session-previews.ts` keeps it.
- `packages/server/src/preview-lifecycle.ts` pauses unused servers, answers on the address of a
  paused one and takes visits from offline links. The connector reports a visit to a listener on
  the connector network with its own credential.
- `packages/server/src/preview-reminder.ts` reminds an agent of a server it did not show.
- `packages/server/src/preview-routes.ts` lists previews and serves pages;
  `packages/preview-tunnel/src/page-policy.ts` holds the policy of a page.
- `apps/mobile/components/preview` holds the card, the viewer, the list and the Share sheet.
