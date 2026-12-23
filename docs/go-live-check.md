# Go-live check

The go-live check lets an agent work through a fixed catalogue of the gaps that
apps built quickly, often with AI tools, most often ship with: data that other
users can read, secret keys in the browser, unprotected admin routes, missing
webhook signatures, and tracking before consent. It ends in a report and, where
the gap is in the repository, a fix.

It is a built-in Skill named `go-live-check`. Ask for it in a session of the
project that holds the app, for example: "Run the go-live check on this app."

## What you are asked for

- **Target URLs.** The agent sends no request to a deployed app until you
  confirm in the chat, for each URL, that you own it or are authorised to test
  it. Say which one is production and which is a preview or staging deployment.
- **Network access.** Requests to the targets go through the project's normal
  network approval.
- **Two test accounts.** Store their credentials as project secrets. The agent
  uses them through the secret broker to test whether one user can reach
  another user's data. It does not ask for passwords in the chat.
- **Platform settings it cannot read**, such as backup configuration or the
  regions of your providers.

Without a deployed target or without test accounts the agent checks what
remains, the code and dependencies, and lists the rest as not checked.

## What is checked

| Area                          | Examples                                                                                    |
| ----------------------------- | ------------------------------------------------------------------------------------------- |
| Data access and authorisation | Row-level security, access to other users' records, admin routes, storage buckets           |
| Secrets and keys              | Secret keys in the frontend, in the Git history or in public environment variables          |
| Authentication and sessions   | Rate limits, reset links, cookie attributes, redirects, logout                              |
| Payments and webhooks         | Signature checks, prices and entitlements decided on the server                             |
| Input, output and AI features | Injection, server-side requests, uploads, public forms, prompt injection, cost limits       |
| Configuration and platform    | CORS, security headers, debug output, exposed files                                         |
| Dependencies and operations   | Known vulnerabilities, logging, backups, certificate expiry, a CI pipeline with checks      |
| Data protection (GDPR)        | Consent before tracking, third-party requests, data regions, export and deletion            |
| Other legal go-live points    | Disclosure of AI features, accessibility of apps through which consumers conclude contracts |

The agent reads the code, runs the secret and vulnerability scanners that the
sandbox already contains, sends single requests to the deployed app, and signs
in with the two test accounts. It installs no additional scanner.

## What you get

A report in the chat with findings ordered by severity, each with its evidence,
its consequence and a fix. Fixes in the repository arrive as commits on the
session branch, one per finding; they are pushed only when you ask. When the
check was handed to the session by another agent, it commits fixes only after
you agree. Changes to a live platform, such as database policies, come as a
migration or as steps for you to apply. A finding that needs a product or
infrastructure choice is put to you as a decision.

The report also lists every item that could not be checked and why, and
separately the single items that cannot apply to the app, for example reset
links for a site without a login. It is not committed to the repository, so that open
gaps are not published there.

## Limits

- The result is "checked against the go-live catalogue". It is not a
  penetration test or an audit, and it does not show that an app is secure.
- The data-protection items are technical checks. They are not legal advice
  and do not confirm compliance.
- Tests that change data run only against preview or staging deployments;
  production is checked read-only. Submitting a form or triggering a mail
  counts as changing data. There is no load or denial-of-service testing.
- The Skill adds no permissions. Secrets, network access and pushes keep their
  usual approvals.
