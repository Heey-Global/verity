# Backup scale baseline

From the repository root on Linux with Git, Python 3.9+, GNU du and the workspace
dependencies available, run `python3 scripts/backup-scale.py`. Use a disposable
workspace with at least 8 GiB and 1.1 million inodes free. This opt-in benchmark
creates a temporary directory under .cache and removes it on normal exit.
It does not read installation data or contact a code host.

250 local clones each have 4,000 small numbered files and a tracked ignore rule.
Each loses one file and gains an ignored fixture and an untracked file.
One tracked file per checkout changes before the first scan and one more before
the second. The production V1 walker must hit its tree limit. It counts Git
directories even though they are not emitted. This isolates one possible failure,
without identifying the limit reached by any particular server.

For each scan the harness copies Git metadata into staging and compares working
bytes with synthetic HEAD blob IDs. It measures the complete scan including
staging and disk accounting, excluding fixture creation and teardown. Paths
include checkout and Git directory entries. Git bytes are logical file sizes.
Staging allocation and inode counts are measured before teardown. Peak RSS is
reported separately for Python and its largest completed child, cumulative
within the process. The V1 walker reports its own time and peak RSS.

These are deliberately repetitive, small files. The scans measure filesystem
work, not V2 throughput, compression, incremental storage or restore correctness.
The comparator assumes a trusted generated fixture and does not model concurrent
writers, attributes or arbitrary filenames. Never use it to omit production files.

## Compact recovery acceptance

Run the opt-in test separately from the V1 baseline. Allow at least 8 GiB
and 1.1 million free inodes under the workspace cache. The test removes its
own temporary directory on normal exit.

```sh
mkdir -p .cache
VERITY_COMPACT_SCALE=1 node_modules/.bin/vitest run --maxWorkers=1 --disableConsoleIntercept packages/server/src/backup/compact-scale.test.ts
```

This fixture streams a million numbered direct file records into the real
encrypted compact store twice. It holds the header and record ordering stable
and changes the last file. The second pass reopens the store with its cache.
Growth measures logical repository bytes, including both signed roots and
excluding local state. The test deletes local state before reading the second
snapshot through the shared recovery selector. It reconstructs a private tree,
reads back all million files and checks their contents. Recovery timing ends
before the independent readback and cleanup.

This isolates storage reuse and reconstruction. A changed early record,
variable Git data or a different database export can shift page boundaries.
Do not extrapolate the result to live capture duration or storage growth.
The separate PostgreSQL tests in `capture.test.ts` and
`compact-installer.test.ts` exercise real capture, database import, identity
checks and V1 compatibility on smaller fixtures. Confirm they ran against
the repository's disposable PostgreSQL test cluster before counting them.
The server uses V2 by default. These checks do not exercise a fresh host.
