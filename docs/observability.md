# Server monitoring and the diagnostic report

Verity counts its own requests, traffic and resource use in memory so that an
administrator can see what loads the server and which client causes which
traffic. It counts only inside a recording window; outside one, only the normal
logs run. The design is recorded in
[ADR 0032](adr/0032-server-metrics-and-diagnostics.md), amended by
[ADR 0039](adr/0039-diagnostics-for-people-with-a-problem.md).

## In the app

The app has no separate server monitoring controls. Settings › Diagnostics ›
*Something isn't working* covers both cases:

- *No, only now and then* starts **Verity is watching**. For an administrator
  this also opens a one-hour server recording window (detail mode), which ends
  on its own. *It happened – create report* ends it early; *Cancel* ends it and
  discards the app's recording.
- The support report then includes this server report under `server` for
  administrators, whether or not a window was recorded. It is shown before it
  leaves the device and is sent only through *Share via…* or *Discuss with
  Verity*. Nothing leaves the server otherwise.

## What the report contains

| Section        | Content                                                                                                          |
| -------------- | ---------------------------------------------------------------------------------------------------------------- |
| `server`       | Version, start time, uptime, Node.js version                                                                     |
| `dataQuality` | Sessions outside a project, checked once at startup (`null` until then). In advanced mode they are moved to the Verity Control project, counted in `sessionsAdoptedIntoControl`; `sessionsWithoutProject` counts those left, other than the Verity Control session outside advanced mode. Nothing is deleted |
| `monitoring`   | Measurement and detail-mode state, the period the counters cover, and whether the counters are `recording`, `kept` from an ended window, or `none` |
| `availability` | Requests, 4xx and 5xx counts, latency p50/p95/p99/max, the slowest routes                                        |
| `traffic`      | Bytes per client, top routes by bytes per client, top sessions by bytes (hashed), live WebSocket use per client  |
| `resources`    | Process memory and heap limit, CPU time, event-loop delay                                                        |
| `externalCalls` | Outbound calls per target with failures, duplicates, not-modified answers (304: revalidations GitHub does not count against its rate limit), p95 and the last rate limit seen; the top causes; and `githubEndpoints`, GitHub calls per cause and endpoint kind (pull request list, pull request, check runs, commit status, Actions runs, repository, …) with what each spends of the rate limit (`charged = calls - notModified`). Endpoint kinds come from a closed set and name no owner, repository, number or commit |
| `detail`       | The last detail period, kept until the next one starts: the slowest requests with request ID, route, status, duration, size and their outbound calls |
| `notYetMeasured` | Areas a later server version adds: database, error groups, cost, sandbox lifecycle |

Bytes are response bodies as written to the network, after compression,
without HTTP headers. Every response carries an `x-request-id` header that
matches the server log and the detail-mode entries.

Never included: messages, transcripts, file contents, secrets and tokens,
request bodies, query strings and full URLs, project and session names.

## Outbound calls

Every request the server process makes with `fetch` or `node:http` is counted
through Node's diagnostics channels, so no call site has to count itself.
Calls are labelled by target — `github`, `google`, `anthropic`, `openai`,
`doppler`, `apple`, `expo`, `registry`, `verity`, `internal` or `other` — and
by cause: the route template of the request that made them, a named GitHub
reader such as `github:session-status`, or `background`. Unknown public hosts
are reported as `other`, never by name.

A duplicate is the same read (GET or HEAD of the same URL) repeated within two
seconds. Rate limits are the last `x-ratelimit-*`, `anthropic-ratelimit-*` or
OpenAI limit headers a target returned. Failed calls are network errors, 429
and 5xx answers.

Not counted: calls of child processes (git, gh and docker command-line tools),
calls agents make from their sandboxes, and connections that fail before a
request is sent.

## Clients

The app sends `x-verity-client: <kind>/<release>` (`ios`, `android`, `watch`)
on its HTTP requests. Other clients are classified by user agent as `web`,
`cli`, `agent` or `other`. Unknown kinds and malformed versions are not
accepted as labels.

## Verity Control

`verity_diagnostics` returns the same report under `monitoring`, with session
IDs unhashed so that a finding can be handed to the affected project session.

## API

Administrator only:

- `GET /diagnostics/monitoring` — current state.
- `PATCH /diagnostics/monitoring` — one change per request:
  `{ "measurementEnabled": false }`, `{ "detailMode": { "minutes": 60 } }`
  (15, 60 or 240) or `{ "detailMode": null }`. A detail-mode window is the
  recording window. `measurementEnabled` is the earlier always-on switch, off by
  default and kept for older apps.
- `GET /diagnostics/report` — the report, `verity.diagnostic-report/1`.

## Overhead

`node --expose-gc scripts/monitoring-overhead.mjs` (after
`npx tsc -b packages/server`) compares request latency with measurement off, on
and in detail mode over a real socket, and the heap of fully populated
counters. The budget is 20 MB and 1 % latency.
