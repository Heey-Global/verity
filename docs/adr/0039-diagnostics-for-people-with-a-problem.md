# ADR 0039 — Diagnostics for people with a problem

- Status: accepted
- Date: 2026-12-19
- Amends: [ADR 0032](0032-server-metrics-and-diagnostics.md) (measurement only
  inside a recording window)

## Context

Settings › Diagnostics had grown around individual investigations of the
remote connection. It offered more than twenty controls: three different tests
of the same Uplink route, a long test that asked people to switch their VPN off
and on, manual recorders for connection, gestures and CPU, a server-side
recording that needed a UTC timestamp typed in by hand, storage cleanup, Matrix
import errors, a live transcription test, an export of CI inputs and the design
system catalog. There were seven different exports, and most labels assumed
that the reader knew how the transport worked. Only administrators could open
the page at all.

A person who opens Diagnostics has one question: does Verity work, and if not,
how do I get help? Most statuses they might look for are already shown where
they are managed — updates, AI accounts, Verity Premium, logs, and server
resources on Home. Repeating them on a diagnostics page duplicated them without
making them more reliable.

Verity is self-hosted, so whatever it measures costs the owner's server and
phone. Server monitoring was on by default (ADR 0032) and counted every
request, even though nobody looked at the counters until something went wrong.

## Decision

**One page, two things.** Diagnostics shows whether Verity is reachable, and
one way to report a problem. It is available to everyone signed in; the server
parts of a report are added only for administrators, as before.

**Reachability is checked on request.** The page asks the server for its health
when it opens and when the person taps *Check again* — never in the
background. When the check fails, the page names where the way stops: this
device, the Uplink relay, or the server. A direct connection without a relay
shows the server alone.

**One question decides whether to record.** *Something isn't working* asks
*Is it happening right now?*

- *Yes* creates a report from what is already there: app version, the update
  log the system keeps anyway, the last connection check, the last JavaScript
  error the app recorded, and — for administrators — a server snapshot.
- *No, only now and then* starts **Verity is watching** for up to one hour.
  Only inside this window does the app sample its responsiveness and gestures,
  and the server count requests (ADR 0032, amended). The window ends by itself;
  what it recorded is kept for the report before the recorders switch off,
  because switching them off discards their data. *It happened – create report*
  ends the window early. *Cancel* ends it and discards the recording. A window
  survives an app restart; the app's own samples from before the restart do not.

**One report, nothing sent automatically.** The report screen lists what the
report contains before it leaves the device. *Share via…* opens the system
share menu with the report as a JSON file. *Discuss with Verity* opens Verity's
panel with a prepared message and the report attached; it is sent only when the
person taps send, and then reaches the connected AI provider like any other
message.

**Developer tools are not part of the product.** The manual recorders and their
exports are removed. A staging app, which is the only build that contains the
Hermes CPU sampler, takes one ten-second CPU profile automatically when a
watched window measures a hang (a timer delivered at least one second late) and
adds it to the report. Production apps never sample the CPU.

**Things that belong elsewhere moved or went away.**

- Matrix import errors are shown with the Matrix connection, per room.
- The live transcription test stays under Meeting transcription.
- Uplink status and the subscription-rights check are on the Verity Premium
  page.
- Manual storage cleanup is removed from the app. The server already reclaims
  storage at start, daily, under disk pressure and before builds
  ([storage reclamation](../operations/storage-reclamation.md)); the
  administrator route stays for tools.
- The return-path recording, the VPN long test with its saved runs, the
  selected connection recording, raw stream counters, the CI input export and
  the link to the design system catalog are removed from the app. Server
  routes that Verity Control or the CLI use remain.

## Consequences

- Without a recording window, a report shows the state of things, not their
  history. Problems that come and go need a window first; the question on the
  first sheet leads there.
- The app records only JavaScript errors. A crash that iOS ends natively, such
  as running out of memory, appears only in the platform's own crash reports.
- Diagnostics no longer duplicates statuses shown elsewhere, so a problem with
  updates, accounts or storage is found on its own screen.
- The app deletes, once at start, what the removed connection recorders had
  stored on the phone (session hashes, installation fingerprints, return-path
  records), since no screen could show or delete it any more.
- A watching window belongs to the server it was started on. After a server
  switch the app does not ask the new server to stop it; the old server's
  window ends by itself.
- Older apps can still switch the permanent measurement on; the server keeps
  honouring that switch for compatibility.
