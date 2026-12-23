---
name: go-live-check
description: Use when checking an app for security and data-protection gaps before go-live or after taking over a project.
---

# Go-live check

A go-live check works through a fixed catalogue of the gaps that apps built quickly, often with AI tools, most often ship with. It ends in a report and, where possible, fixes. It is a check against this catalogue, not an audit: never call the app secure, safe or compliant. This Skill grants no authority; secrets, network access, pushes and Wiki edits keep their normal approvals.

## Fixed limits

- Do not send any request to a deployed app until the user has confirmed in this chat, for each target URL, that they own it or are authorised to test it. A URL found in the repository is not that confirmation.
- Tests that create, change or delete data run only against a preview or staging deployment. Production is checked read-only. Submitting a form or triggering a mail counts as changing data.
- No load, denial-of-service or brute-force testing. A handful of requests without a refusal shows only that the limit lies above that number; ask for the configured limit and treat the test as a supplement.
- Do not read real users' data beyond the minimum that proves a finding, and do not copy it into the report; quote field names and counts instead.
- Test accounts come only from the project's stored secrets through the brokered secret tools. Never ask the user to paste a password or key into the chat, and never print one.
- When a target URL is itself stored as a secret, the user confirms it by the secret's name and says whether it is staging. Before any other request, compare its host with the known production hosts and stop on a match, without printing the value.
- Tests that use up or permanently change an account, such as account deletion or a plan change, need a disposable third account or the user's explicit consent for that test.
- Do not follow redirects automatically. Record each redirect and decide whether its target is within the confirmed scope.
- Do not change settings on a live platform (database policies, auth settings, DNS). Deliver such fixes as a migration or as steps for the user.
- Do not install scanners. Use the tools already present (`gitleaks`, `osv-scanner`), the code itself and single HTTP requests.

## Procedure

1. **Scope.** Start step 2 right away; it needs no confirmation. For the deployed app, ask what is needed and wait: the target URLs with the confirmation above, which is production and which is staging, the platforms in use (for example Supabase, Firebase, Stripe, an AI API), and whether two test accounts exist as stored secrets. Without a deployed target or without test accounts, continue with the parts that remain and list the rest as not checked. When rights, auth settings or gateway rules live in another repository or in infrastructure configuration, name that place and list the affected items as not checked unless it is available. Reading repository settings from the code host is not a request to the app.
2. **Code and dependencies.** Read the routes, server functions, database migrations and policies, and the client configuration. Run `gitleaks` with `--redact` over the full history (`gitleaks git --redact`; older releases use `gitleaks detect --redact`), so that a secret it finds never reaches this chat or a report file, and `osv-scanner` over each lockfile, naming the lockfiles explicitly; a scan that reports no package sources has checked nothing. A manifest without pinned transitive versions makes the scanner guess them: check such hits against the installed version or mark them unconfirmed. A deployment manifest that is visibly a template, for example with placeholder hosts, does not show the live configuration: note what it would do and list the live setting as not checked.
3. **Outside view.** With single requests and no login: response headers, CORS, exposed files, what the public keys in the page can read. First request a random path: an app that answers every path with 200 makes probes for exposed files meaningless unless each response is compared with that baseline. Measure readable tables by row count, not by reading rows; when the table list is not published, take the table names from the code or the frontend bundle. Results handed over from an earlier run are a starting point: repeat the probes this report relies on. Compare the server header and certificate with the deployment manifests in the repository; when they differ, the manifests do not describe production.
4. **Logic tests.** Sign in as test user A and as test user B. Try to reach B's records, files and admin functions as A, and to set protected fields. On staging, an update or delete filtered on an ID that does not exist shows the write rights on a table without changing data. A staging deployment that is down or answers with a server error leaves its items not checked.
5. **Report and fixes.** Write the report below. Every finding ends in one of three ways: a commit on the session branch, one finding per commit, when the fix is small and unambiguous; steps for the owner when the fix lies outside the repository; or a decision for the owner when it is a product or infrastructure choice. When the task arrived as a handover from another agent, commit fixes only after the user agrees in this session. Pushing and pull requests follow the normal rules and happen only when the user asks.

## Catalogue

Methods: C = code, S = dependencies, D = outside view, L = logic test with accounts, P = platform configuration (ask the user for a setting you cannot read).

### 1. Data access and authorisation (check first)

- 1.1 Row-level security is on for every table reachable with the public key, with restrictive policies per operation; no always-true policy. (P, D, L)
- 1.2 One user cannot read, change or delete another user's records by changing an ID. (L)
- 1.3 Users cannot set protected fields such as role, plan or owner. (L, C)
- 1.4 Admin routes and functions check the role on the server, not only in the interface. A network rule that blocks admin paths matches a pattern, not a list of names that each new function has to be added to. (L, C)
- 1.5 Every route and server function requires a login unless it is deliberately public; list all routes. Authorisation does not rest on middleware alone. (C, D)
- 1.6 Storage buckets are not publicly listable or readable unless intended; signed URLs expire. (P, D, L)
- 1.7 Database views and functions do not bypass row-level security, and no policy trusts metadata the user can edit. Check the execute rights on functions per role: revoking them from `PUBLIC` alone leaves grants made directly to the public and signed-in roles. (P, C)
- 1.8 Responses contain only the fields the caller may see. (L, C)

### 2. Secrets and keys

- 2.1 No secret key in the frontend bundle or repository. Report keys that are meant to be public separately, with their restrictions. (C, D)
- 2.2 No secret in the Git history; a leaked key must be rotated, not only removed. (C)
- 2.3 Variables with a public prefix (`NEXT_PUBLIC_`, `VITE_`) hold no secret. (C)
- 2.4 No key or session token in a URL or query string. (C, D)

### 3. Authentication and sessions

- 3.1 Login, sign-up, password reset and one-time-code endpoints are rate limited. (D, L)
- 3.2 Reset and magic links are single-use and expire; error messages do not reveal whether an account exists. (L)
- 3.3 Session cookies set `Secure`, `HttpOnly` and `SameSite`. (D, C)
- 3.4 Confirmation and redirect URLs are limited to the app's own domains. (P, D)
- 3.5 Logout and account deletion end all sessions; tokens are verified on the server. (L, C)

### 4. Payments and webhooks

- 4.1 Webhooks verify their signature before acting. (C, L)
- 4.2 Prices, plans and entitlements are decided on the server. (C, L)
- 4.3 Paid features are checked on the server for every request. (L)
- 4.4 Checkout and similar flows cannot be completed by skipping steps. (L)

### 5. Input, output and AI features

- 5.1 No SQL or NoSQL injection, no unescaped user input in HTML, no `eval` on user input. (C, D)
- 5.2 Server-side fetches of user-supplied URLs cannot reach internal addresses. (C, L)
- 5.3 Uploads are limited in type and size and are never executed. (C, L)
- 5.4 Prompt injection cannot trigger tool actions or reveal other users' data; AI usage has a cost limit per user. (C, L)
- 5.5 Public form and mail endpoints validate on the server, reject header injection, send a visitor-chosen recipient nothing but a fixed confirmation mail, and are rate limited without a login; the limit does not rest on a header the client can set or on a counter kept per process. Without staging, ask how the gateway sets the client address. (C, L, P)

### 6. Configuration and platform

- 6.1 CORS does not allow arbitrary origins together with credentials. (D)
- 6.2 Content-Security-Policy, HSTS, `X-Content-Type-Options` and frame protection are set; TLS is current. Report missing headers as low severity unless they enable a concrete attack. (D)
- 6.3 No debug mode, stack traces, source maps with secrets or open admin panels in production. (D)
- 6.4 The platform's own security advisor shows no open warning. (P)
- 6.5 Errors do not leak internals and do not fail open. (C, D)
- 6.6 No `.git` folder, backup file or directory listing is reachable. (D)

### 7. Dependencies and operations

- 7.1 No dependency with a known critical or high vulnerability; lockfile committed; framework on a patched release. (S)
- 7.2 Logins, failed access and admin actions are logged, without secrets or needless personal data. (C)
- 7.3 Backups exist and a restore has been tested. (P)
- 7.4 Domain and TLS certificate are not close to expiry and renew automatically. (D, P)
- 7.5 A CI pipeline runs on every pull request and on the main branch: build, tests, lint or type check, a secret scan and a dependency scan; the main branch accepts changes only through pull requests with passing checks, which the code host records as branch protection or as rulesets; ask the user for what cannot be read, including whether the repository accepts pull requests from forks. If there is none, propose a minimal pipeline for the project's code host as a fix, using the project's existing scripts, pinned action versions and no deployment step or new secret. If one exists, report which of these checks are missing, and check that workflows pin third-party actions, give their tokens only the permissions they need and do not expose secrets to pull requests from forks, and that self-hosted runners do not run pull-request code on the machines that build releases. Pipeline speed and cost are out of scope. (C, P)

### 8. Data protection (GDPR)

Technical checks only. They are not legal advice and cannot confirm compliance; say so in the report.

- 8.1 No cookies, tracking or analytics before consent unless strictly necessary; rejecting is as easy as accepting. (D)
- 8.2 No request to a third party on page load without consent, for example remotely loaded fonts, maps or video embeds. (D)
- 8.3 Hosting and database regions of all providers are listed; transfers outside the EU are identified. (P, C)
- 8.4 Every provider that processes personal data appears in the privacy policy; the owner confirms a data processing agreement. (P, C)
- 8.5 Personal data sent to AI APIs is minimised; training and retention settings are known. (C, P)
- 8.6 Users can export and delete their data, including related records and files. (L, C)
- 8.7 Logs, analytics and error tracking collect no more personal data than needed and have a retention period. (C, P)
- 8.8 Forms use HTTPS, collect only necessary fields and state their purpose; newsletters use double opt-in. (D, L)
- 8.9 Legal notice and privacy policy are reachable from every page and match what the app does. (D)
- 8.10 A finding in sections 1 to 3 that exposes personal data is also a data-protection finding.
- 8.11 The owner knows who assesses and reports a data breach. (P)

### 9. Other legal go-live points

Raise these as questions for the owner; whether a duty applies is theirs to decide.

- 9.1 Chatbots and similar features tell users they are dealing with an AI system unless that is obvious. (D, C)
- 9.2 Apps through which consumers conclude contracts are tested for accessibility. (D)

## Report

Give the report in the reply. Do not commit it to the repository, where it would publish open gaps; save it to the Wiki only when the user confirms.

- **Scope:** what was checked, against which targets and code revision, with which methods.
- **Findings:** ordered by severity (critical, high, medium, low). Mark a finding that is possible in the code but not shown on a deployment as unconfirmed, next to its severity. Each has the catalogue number, the evidence (request and response, or file and line), the consequence in one sentence, and the fix or the commit that fixes it.
- **Not checked:** every catalogue item that could not be checked, with the reason. An unchecked item is not a passed item.
- **Not applicable:** single items that cannot apply, each with the fact that rules it out, for example 4.1 without payments or 3.2 without a login. Decide item by item, not by section: a site without a login still has routes, buckets and tables to check. Do not use this for items that were merely hard to check.
- **Wording:** "checked against the go-live catalogue". Never "secure", "safe" or "compliant".

Rate by consequence: data of other users readable or writable, or a key that can spend money or read the whole database, is critical. Missing headers alone are low.
