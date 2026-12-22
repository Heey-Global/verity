# ADR 0036 — Destination-bound secret placeholders

- Status: accepted
- Date: 2026-12-07
- Implements: step 4 of [ADR 0034](0034-secret-safe-service.md)
- Builds on: [ADR 0002](0002-credential-and-isolation-architecture.md) D4,
  [ADR 0006](0006-runner-in-sandbox-extraction.md) D10,
  [ADR 0035](0035-built-in-safe-storage.md)

## Context

Brokered HTTP keeps a secret inside the Safe: the agent names the secret, a
person approves the request, and the Safe injects the value. Commands run by
the trusted CLI and managed dev servers still receive the plaintext value in
their environment or a file. The process, and through it the agent, can print
the value, write it to disk or send it to any host the project may reach. The
Safe records these releases (ADR 0035), but a record does not prevent a copy.

Most of these tools only send the value to one provider over HTTPS. The
credential-injection egress path of ADR 0002 D4 already serves the agent's own
model accounts that way: the sandbox holds a placeholder and the Safe
substitutes the real credential only on the way to the provider.

## Decision

### Destinations on the secret

Each project secret, built-in or a Doppler reference, can have up to 16
**destinations**: HTTPS host names on port 443. A destination is either an
exact host (`api.stripe.com`) or a wildcard whose first label is `*`
(`*.api.mailchimp.com`), which matches every host below that name but not the
name itself. A wildcard needs at least two labels after `*`, so `*.com` is
refused. IP addresses, ports and paths are not destinations; the last label must start
with a letter, so numeric forms such as `127.1` that URL parsers read as IPv4
are refused too. There is no public-suffix check, so wildcards over zones
where anyone can register a host, such as `*.co.uk` or `*.github.io`, are
accepted and left to the confirming person. Host names are compared in
lowercase without a trailing dot.

Members with Manage add and remove destinations on the secret's detail page.
Known providers are suggested from a small catalog. Each change is recorded as
`secret_changed` with the action `destination_added` or `destination_removed`,
the secret reference and the host, never a value. A destination does not change
the secret's version or invalidate approvals. Removing a destination revokes
the secret's live placeholders at once; each renewal also carries the secret's
current destinations, and the Safe narrows a placeholder to those it was issued
for and never widens it. When none remain, the Safe revokes the placeholder and
refuses the renewal. When the secret has no destination left, the Server
revokes its placeholders instead of renewing them.

Once a secret has destinations, brokered HTTP refuses any other host for it,
before an approval card is shown. A secret without destinations keeps today's
behaviour for brokered HTTP, where each request names its host on the card.

### First confirmation from the approval card

When an approval card asks to use a secret for a host that is not yet one of
its destinations, the card offers "Remember this destination for the secret".
The option is active only for a person with Manage in the secret's project.
For everyone else the approval covers this one call, and the card says why the
option is unavailable. Remembering records the same `secret_changed` event,
attributed to the approving person.

### Placeholders for commands and dev servers

A secret with destinations is delivered to the trusted CLI and to managed dev
servers as a **placeholder** instead of its value:

- Format: `verity-ph-` followed by 43 characters of base64url, 256 random bits
  created by the Safe. The prefix lets the Safe find a placeholder in a request
  without parsing provider-specific formats. Tools that validate a key's own
  format before sending it cannot use a placeholder; they need the plaintext
  exception below.
- Binding: the Safe keeps each placeholder in memory only, bound to the
  project's egress peer (the SHA-256 fingerprint of the project's client
  certificate), the secret source the Server sent with it, the secret's
  destinations and an expiry. A placeholder is never stored or logged by the
  Safe, and it does not survive a Safe restart; running work then fails
  closed and is started again.
- Lifetime: at most 15 minutes. While a command or dev server runs, the Server
  renews the placeholder every 5 minutes, and it revokes the placeholder when
  the command ends, the dev server stops or the sandbox sleeps. A lost Server
  therefore leaves a placeholder valid for at most 15 minutes.
- Operations: `placeholder-issue`, `placeholder-renew` and
  `placeholder-revoke` on the Safe socket, and a `placeholder` capability in
  `status`. The Server checks the capability before it offers placeholder
  delivery; an older Safe gets no fallback to plaintext.

The process receives `HTTPS_PROXY` pointing at the sandbox egress connector and
`NODE_USE_ENV_PROXY=1`, without which Node's own `https` and `fetch` ignore the
proxy. Only HTTPS goes through the connector; loopback stays direct. For trust,
the Sandbox writes a bundle of the system roots and the project's public egress
CA and points `SSL_CERT_FILE`, `NODE_EXTRA_CA_CERTS`, `REQUESTS_CA_BUNDLE` and
`CURL_CA_BUNDLE` at it. `SSL_CERT_FILE` replaces the trust store of OpenSSL-based
tools instead of adding to it, so the bundle has to carry the system roots, and
Python `requests` and some curl builds read their own variable instead.

The Sandbox sets these variables from its own configuration, after the
delivered secrets, and refuses a secret aimed at one of them. It starts such a
run only when its connector reports a protocol that tunnels to the Safe and the
project CA is readable; otherwise the run is refused before it starts. The
Server offers placeholder delivery only to a Sandbox whose runner supervisor
reports `secretPlaceholderVersion`, and that supervisor forwards a placeholder
run only to a spawn broker that reports it can start one, because an older
component would ignore the request for a proxy.

A tool that ignores the proxy anyway sends the placeholder directly to
the provider, where it fails; such a tool needs the plaintext exception below. The connector forwards `CONNECT` for hosts that match a destination of a
live placeholder to the Safe over the project's mutually authenticated
channel. Every other host goes direct, still under the project's normal egress
admission.

The Safe accepts `CONNECT` only for such hosts, terminates TLS with a
certificate issued by the project CA for that host and opens its own TLS
connection upstream, verified against the system roots. It replaces a
placeholder only when the peer, the placeholder's binding, its expiry and the
request's host all match:

- in request header values, including inside `Authorization: Basic` after
  base64 decoding;
- in query parameter values.

It never replaces inside a request body, the path or the `Cookie` header. A
request that mentions the placeholder prefix anywhere the Safe does not replace
it, or carries a placeholder it cannot use, is refused rather than forwarded
with the placeholder. The Safe removes `Accept-Encoding` from
the request, refuses a response in an encoding it cannot read, and redacts the
value from response headers and bodies in its plain, base64 and JSON-escaped
forms. It does not follow redirects. Issuing a placeholder is
recorded in the project audit chain as `secret_used` with the CLI or dev server
delivery, naming each reference delivered as a placeholder with the
destinations it is bound to; single requests through it are not, so a busy dev
server does not flood the chain.

### Plaintext only by its own approval

A secret without destinations, or a tool that cannot use a proxy, receives the
value only through a separate plaintext approval. Its card states that the
process can read, copy and save the value. Plaintext is never delivered
silently, and a failed placeholder path never falls back to plaintext. The Safe
keeps recording plaintext releases of built-in secrets on its volume (ADR
0035). A reference of a CLI or dev server `secret_used` event that is not listed
among its placeholders was delivered in plaintext.

- The card shows how each secret reaches the program: the Server writes
  `secretDelivery` into it, one entry per secret, either `placeholder` with its
  destinations or `plaintext` with a reason (`no_destinations`, or `requested`
  when the agent set `plaintext: true` on a `verity_secret_run` secret for a tool
  that checks the key format or cannot use the proxy). Dev servers have no such
  request; their secrets with destinations are always placeholders.
- The approval is bound to the plaintext set. The authorization snapshot of a
  command lists the references it receives in plaintext, and only when there
  are any, so approvals of calls without plaintext keep their form. Reusable
  grants and the legacy snapshot form of earlier releases never cover a call
  with plaintext.
- Plaintext is allowed once. The decision route refuses another scope for such a
  card, and allows it only with `plaintextAcknowledged: true` from an app that
  showed the warning; an older app is told to update, and nothing runs. Saved
  approvals answered later are checked the same way.
- At execution the trusted CLI releases a value only for a reference the
  approval named as plaintext. A secret that lost its destinations since the
  approval refuses the run; one that gained a destination goes out as a
  placeholder.
- A dev server whose secrets include plaintext gets the authority prefix
  `managed-doppler-v2:`, whose hash covers the plaintext set; its approval also
  requires the acknowledgement. Servers with placeholders only keep their
  `managed-doppler-v1:` authority and their approval. A change of the plaintext
  set changes the authority, so the server is not started until it is approved
  again.

## Security boundary

- The value no longer reaches the sandbox, the agent's context, the process
  environment, its files or its logs when the placeholder path is used. A
  copied placeholder is useless outside the project's egress channel, for
  other hosts and after its expiry.
- A process holding a live placeholder can still make any request to a bound
  destination, including harmful ones, and can read the responses. Destinations
  limit where a secret goes, not what is done there.
- Redaction catches the forms of the value listed above. A destination that
  reflects the value in another form, for example an error message that
  quotes part of it or a transformation of it, can still return it to the
  process.
- The Server still issues placeholders and decides destinations. A compromised
  Server can issue a placeholder for any secret and host, or add a
  destination, and so use a value without the person's approval. Placeholders
  protect against a compromised agent or tool, not against a compromised
  Server; that needs device-signed approvals checked by the Safe (ADR 0034
  step 5, [ADR 0038](0038-device-signed-approvals.md)).
- The project CA can impersonate any host to processes in that project's
  sandbox. Its private key stays with the Server and the Safe, as for the
  model-account egress of ADR 0006 D10.
- A wildcard destination trusts every host below it, including hosts an
  attacker may control on shared platforms. Exact hosts are preferred, and the
  catalog suggests wildcards only where a provider requires them.

## Amendment 1 (2026-12-22) — plaintext for the session

A plaintext approval is no longer limited to one use. The card offers the same
three answers as every access request: Deny, Allow once and Allow for this
session. The session answer covers later calls of the same person in the same
session only when they name exactly the same secrets for plaintext: the grant
stores the sorted plaintext references, and a grant without them never covers
a call that reads a value. The warning and the app's acknowledgement stay
required for both answers, and a project-wide or permanent scope is refused.
Values the program read may remain after the session ends; the card says so
before the decision. Protected secrets (ADR 0038) are unchanged by this
amendment.

## Rollout

Delivered in separate pull requests: this ADR and the contracts; destinations
in the Server and the app with "Remember this destination"; the Safe gateway
and the sandbox connector; placeholder delivery for the trusted CLI; managed
dev servers and the separate plaintext approval.

## References

- [ADR 0002 — Credential and isolation architecture](0002-credential-and-isolation-architecture.md)
- [ADR 0006 — Runner-in-sandbox extraction](0006-runner-in-sandbox-extraction.md)
- [ADR 0034 — Secret Safe service](0034-secret-safe-service.md)
- [ADR 0035 — Built-in Safe storage](0035-built-in-safe-storage.md)
