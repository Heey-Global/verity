# Verity Agent Seed

Runtime-neutral helper files for Verity agent containers.

The shared dev-base image should install this directory at `/opt/agent-seed` and
configure Git to use:

```sh
git config --global core.hooksPath /opt/agent-seed/hooks
```

Project containers mount `/opt/agent-seed` read-only and prepend
`/opt/agent-seed/bin` to `PATH`.

- `bin/gh` runs the pinned GitHub CLI through the Verity forge proxy. It hands
  the child `gh` process only a placeholder derived from the capability mounted
  at `/run/verity/gh-token-capability` (via `verity-gh-token`); the proxy swaps
  it for the real repository-scoped credential on the server side. No reusable
  GitHub credential is mounted in the sandbox or exported to the ambient shell.
- `bin/verity-repo` opens and readies pull requests and reads and comments on
  issues for code hosts without a CLI in the sandbox (Forgejo today). Each
  command goes to `POST /internal/project/repo` with the same capability; the
  server resolves the project, its repository and its code host and executes
  the action with server-held credentials, so the command never names a
  repository and never sees a token. Failures are reported on stderr with a
  non-zero exit code.
- `bin/git` is a thin wrapper that refuses `git worktree remove` on a Verity
  session worktree (`.verity-sessions/agent-<id>`) — self-removal would delete
  the tree the session runs in and permanently break it ("workspace no longer
  exists"). It also refuses `git push --no-verify` (abbreviations included)
  and a push that overrides `core.hooksPath` through `-c`, `--config-env` or
  the equivalent `GIT_CONFIG_PARAMETERS` / `GIT_CONFIG_KEY_n` variables. That
  is a guard against the shortcut an agent reaches for, not an enumeration of
  every way git can be pointed at other configuration; the enforced boundary
  is branch protection on the code host. Every other git invocation execs the
  real git verbatim.
  Set `VERITY_GIT_GUARD_DISABLE=1` for operator-directed removals and pushes.
- `code-review-prompt.md` is the reviewer prompt used by
  `verity-code-review run`. Keep the full prompt out of the main chat
  transcript; the parent should only receive concise findings.
- `bin/verity-code-review` runs the gate: `run` hands the branch diff to an
  isolated reviewer and prints only its findings, `mark` then records the
  reviewed HEAD in `.agents/.last-code-review-sha`. A completed `run` notes the
  HEAD it reviewed in `.agents/.last-code-review-run`, and `mark` refuses any
  other HEAD, so a commit made after the review needs another run. The reviewer starts a fresh
  context on the current session backend (Claude Opus or the prioritized Codex
  default). Codex may inspect the repository through its read-only sandbox;
  Claude receives the fenced diff without filesystem tools. Agents must not improvise
  a backend-specific sub-agent for this — no backend registers a `code_review`
  agent, so improvising hangs the turn on a tool call that never returns.
- `hooks/pre-push` gates every ref being pushed, on every branch: the secret
  scan first, then the repository's `lint` and `format` scripts where it
  declares them, then the review marker — the push is blocked until the pushed
  tip is covered by that marker or each pending commit is explicitly tagged
  `[skip review]`. When the repository declares lint or format checks but
  compatible dependencies are missing, the hook automatically prepares them with
  `verity-dependencies install`, then runs the checks. A missing helper is a
  provisioning error and blocks the push; the hook never falls back to a private
  npm installation. Installation errors block the push; no additional confirmation
  is required.
- `bin/verity-dependencies` prepares npm dependencies in central staging under the
  repository's common Git directory, keyed by dependency inputs, configuration,
  local package sources and runtime. One preparation runs per project at a time;
  equal identities wait for the same preparation. Only a complete, policy-verified
  inventory is published atomically and made read-only. A receiving session gets
  its own directories, with package files as hard links to that read-only
  inventory (a copy where the filesystem refuses links) and workspace links
  restored to its own sources; `install --private` replaces the links with
  writable copies. Existing local patches and incomplete files are preserved
  before replacement; writable files are never shared. A newly published
  inventory links each sealed file that is byte-identical, with the same mode, to
  the file at the same path of another sealed inventory, so a new dependency
  version stores only the packages that changed. Declared workspace executables target the receiving
  sources; like npm, activation restores executable bits and normalizes CRLF
  shebangs. Non-regular or external executable targets are rejected; CRLF
  normalization is bounded to 1 MiB.
  New central preparations require an npm lockfile with a `packages` map,
  project-local workspace links and declared workspace dependency paths. Workspace-local
  `node_modules` trees are activated the same way in each receiving worktree, alongside
  the root tree; previous local trees are preserved before activation.
  Unsupported layouts fail explicitly rather than installing privately. Compatible
  existing installations remain reusable. The two ready inventory slots are
  bounded; preparation and activation locks protect active inventories during
  cleanup. A full inventory blocks publication when no slot can be reclaimed.
  Deployment must ship both identical helper copies and refresh existing sandbox
  tooling. Large npm metadata also requires the Core metadata-parser fix in the
  running server; updating a checkout alone does not update that server. Source
  checks do not establish that either component has been deployed.
- `bin/verity-local-checks` records an explicit skip: `skip` writes
  `.agents/.local-checks-skip` with a fingerprint of `package.json` and the
  lockfile, `reset` forgets it, `status` reports whether it still applies.
  Changed dependency inputs invalidate the skip and trigger automatic preparation.
  Secret scan and code review are never skipped.

  The gate is a local early warning, not the enforced boundary. It runs inside
  the sandbox, and an operator can disable the wrapper. What enforces the rules
  is the code host: branch protection with required status checks on the
  protected branches, and the organisation's gitleaks ruleset in CI. Keep those
  in place; the hook only saves the round trip.

- `bin/verity-review-base.sh` resolves the common ancestor used by review and
  push checks. If it is missing in a shallow clone, it fetches only the configured
  base branch and a remote-tracking ancestor of the pushed tip, in up to three
  requests of 128 additional commits each. Each request has a ten-second timeout
  plus one second to terminate. Recovery requires `timeout`; it never changes local commits or
  loads the entire history. Lint and formatting fall back to full checks when
  recovery fails, and shared configuration changes still require full checks.
  Review requires a usable boundary and reports how to restore one when missing.
- `hooks/pre-commit` refuses a commit whose staged diff contains a secret. Both
  hooks delegate to `bin/verity-secret-scan`, which wraps the pinned `gitleaks`
  binary: findings are redacted, the reported fingerprint is what goes into
  `.gitleaksignore`. Wherever `gitleaks` is available the scan runs, in every
  repository. A repository's own gitleaks config only decides what a _missing_
  scanner means: fail closed where the repo declares scanning, stay silent in a
  container that was never provisioned for it. `git commit --no-verify` remains
  possible for a commit; the push scan catches it again, and the git wrapper
  refuses `git push --no-verify`.
  The push scan takes `.gitleaksignore` and the gitleaks config from the
  default branch (the review base ref), not from the pushed branch, so a branch
  cannot exempt its own secret. A branch that changes either file is held until
  a person approves that exact change and the agent records it with
  `verity-secret-scan confirm-allowlist <id>`; new inline allow comments are
  refused in favour of `.gitleaksignore` entries. Without a resolvable default
  branch, the branch's whole allowlist needs that approval. The pre-commit scan
  still reads the working tree as an early warning. This stops an agent from
  silently exempting its own finding; it is not an isolation boundary, since the
  sandbox can also change refs, environment and the approval record. A file
  the config extends (`[extend] path`) is read from the default branch too and
  is watched like the config: a branch change to it needs the same approval.
  The extended path must be a plain quoted path inside the repository, and
  chained extends are refused.

- `bin/verity-dev-server` manages dev servers that Verity runs for the agent.
  `add`, `update` and `remove` maintain a project-wide entry (name, command,
  subdirectory); `start`, `stop`, `restart`, `status` and `logs` act on the
  entry in the current session. The command receives its port in `$PORT` or
  through a `{port}` placeholder. The operator approves an entry's command once
  before it is published on the network. `announce --port <port> --name <name>`
  labels a server started outside Verity, and `scan` requests an immediate
  refresh for post-tool hooks.
