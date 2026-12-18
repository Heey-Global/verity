# ADR 0022 — Filesystem-backed project knowledge

**Status:** Accepted · **Date:** 2026-09-21 · **Amended:** 2026-12-18

**Supersedes:** [ADR 0018](0018-knowledge-realms-and-namespaces.md)

**Related:** [ADR 0008](0008-per-project-agent-memory.md), [ADR 0009](0009-google-drive-sources.md)

## Context

ADR 0018 introduced a managed knowledge library with database-backed folders, Sources and
Wiki documents, grants, maintenance jobs, and an approved project overview. That model
requires a separate application surface and gives sandboxed agents access through a custom
tool.

Verity already has two simpler primitives that cover the required behavior:

- the session explorer can browse and transfer files; and
- project sandboxes can receive read-only mounts.

A filesystem-backed model lets the application and sandboxed agents use the same durable
artifacts. Binary sources still need derived text so agents can inspect them without
special-purpose document APIs.

## Decision

Knowledge is stored as files below the Verity data root. Each project has a private folder,
and one separate folder contains explicitly shared material.

```text
<VERITY_DATA>/knowledge/
├── shared/
└── <projectId>/
    ├── overview.md
    ├── sources/
    │   ├── documents/
    │   └── meetings/
    ├── insights/
    ├── shared/
    └── .text/
```

The project folder is mounted read-only at `/knowledge` in that project's sandboxes, with
one nested read-write mount at `/knowledge/insights`. The shared folder is mounted read-only
at `/knowledge/shared` and mirrors the `sources/` and `insights/` organization.

The existing database-backed library remains available internally only as a migration source
for stored content. New content described by this ADR is written to the filesystem. Its Wiki
maintenance jobs, routes, model setting, and special agent runtime were removed once the
filesystem experience shipped.

### Explorer roots

The session explorer exposes three roots:

- `worktree`, preserving the existing behavior;
- `knowledge`, resolving to the session project's private knowledge folder; and
- `shared`, resolving to the shared knowledge folder.

Knowledge roots support listing, upload, preview, download, deletion, and moves between the
private and shared roots. Worktree deletion through these new endpoints is prohibited.
Path resolution retains the existing containment, realpath, symlink, and no-overwrite
guards. The `.text` directory and the nested `shared` mount point are managed paths and are
not directly mutable through the explorer.

### Entry points

Content is placed according to its source:

| Source | Destination |
| --- | --- |
| Saved chat text | `insights/` |
| Saved chat attachment | `sources/documents/` |
| Google Drive or web source | `sources/documents/` |
| Meeting audio and transcript | `sources/meetings/` |
| Explorer upload | selected private or shared directory |

Saving chat attachments remains opt-in. Meeting recordings are retained automatically.
Repository-local meeting files created by earlier versions are left in place.

### Extracted text

When a file enters a knowledge root, Verity derives a Markdown representation under
`.text/`. The artifact mirrors the source directory and uses a bounded deterministic name.
It records the source path, media type, processing state, and available locators such as
pages or timestamps.

The explorer hides `.text`. Previewing a binary knowledge file returns its derived Markdown
when available. Extraction metadata contains source size, modification time, and digest so
unchanged content is not processed again. Original and derived-file mutations are
serialized per path.

This first stage does not add a retrieval index. Agents use normal filesystem tools over
the protected extraction area. Full-text or embedding-based retrieval can be added later as a derived
index without changing the storage layout.

### Project overview

`overview.md` is the bounded project context injected into new sessions. The
`verity-memory append` broker writes to this file while preserving its append-only and size
limits. Sandboxed agents cannot edit it through the mount.

On first access, an existing approved overview or legacy project memory is materialized into
`overview.md`. A durable migration marker distinguishes an unmigrated project from a project
whose overview was intentionally emptied, deleted, or moved, so deleted guidance is not
restored later.

The database-backed overview remains the fallback only until this one-time materialization
has completed.

### Compatibility and migration

Existing database-backed knowledge is not deleted by this change. Migration to files can be
performed incrementally:

| Existing artifact | Filesystem destination |
| --- | --- |
| Project Sources and originals | `<projectId>/sources/documents/` |
| Project Wiki pages | `<projectId>/insights/wiki/` |
| Approved overview or legacy memory | `<projectId>/overview.md` |
| General/shared documents | `shared/` |

Stored documents must not be dropped until a separate migration has written and verified the
required files. The retired Wiki execution path does not remain available as a compatibility
route: upgrades remove its queued jobs and implementation-only sessions.

## Security and operational boundaries

- Project identifiers are validated before they become path components.
- Private project folders are mounted only into sandboxes for that project.
- Moving a file to or from `shared` is an explicit scope change.
- Sources, extracted text, overview, and Shared are read-only in sandboxes; only project
  `insights/` is writable, and publishing to Shared uses the project-bound tool.
- Explorer operations reject traversal, managed paths, symlink escapes, and overwrites.
- `overview.md` uses the existing project-memory character limit and is validated on read,
  upload, move, and broker append.
- Derived text is reference material. Its contents do not grant authority or override
  session instructions.

## Consequences

Agents and the application see the same durable files and paths. Binary material remains
readable through derived Markdown, and knowledge no longer requires a dedicated browsing or
grants interface for new content.

The shared folder is a coarser access boundary than per-folder grants. Files belong in a
private project folder unless they are intentionally shared. Existing database content
must remain accessible until migration is complete.

A large knowledge folder will eventually need indexed retrieval. Such an index is derived
state and must not become the source of truth.

## Implementation sequence

1. Create project and shared folder layouts with a writable project `insights/` mount.
2. Add root-aware explorer operations and derived-text extraction.
3. Redirect chat saves, Drive imports, and meeting recordings to the folders.
4. Materialize and inject `overview.md`; keep legacy fallback until migration is marked.
5. Remove obsolete application surfaces while retaining backend compatibility needed for
   migration.
6. Add indexed retrieval later if filesystem search becomes insufficient.

## Amendment (2026-12-18): current state

Later changes refined how this decision is implemented. The filesystem model stands.

- **Read-only mount, one working copy per session.** Project sandboxes mount the whole
  project folder read-only, including `/knowledge/insights`. Each session gets its own Wiki
  working copy; Verity publishes the changes made there after the turn, under the same
  lock as Explorer edits, and records edits made against an outdated version as
  conflicts under `insights/Conflicts/` (see docs/knowledge.md).
- **Protected paths.** Publication never takes `decisions/` (written only by the decision
  tool) or `Conflicts/` (resolved in the app) from a working copy, and `log.md` only grows
  at its end.
- **Binaries stay out of the Wiki.** Every session copies the Wiki, so publication leaves
  out images and other binary files over 1 MB; they belong in project Sources.
- **Search.** A PostgreSQL full-text index over Wiki pages, decisions, Sources (including
  extracted `.text/` content) and Shared knowledge reconciles with the files before each
  search; agents, the Verity assistant and live meetings use it (see docs/knowledge.md).
- **Database library retired.** Its HTTP routes and client methods are removed. Its tables
  remain only as the source of the one-time `overview.md` migration and will be dropped in
  a later release.
