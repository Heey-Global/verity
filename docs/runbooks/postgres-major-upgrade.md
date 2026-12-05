# PostgreSQL major upgrade: states and recovery

This guide is for the administrator of a self-hosted installation. It explains
what a guided PostgreSQL major upgrade does on the host, how to tell where an
upgrade stands, and how to settle one that stopped part-way. The design is in
[ADR 0008](../adr/0008-verity-server-self-update.md) (D14 amendments) and
[ADR 0025](../adr/0025-encrypted-backup-and-installer-recovery.md).

Most upgrades need none of this. The app starts the upgrade, shows its progress
and reports whether it was kept or put back. Use this guide when the app says
that the upgrade "stopped unfinished" or that the database needs settling, or
when other updates stay held after an upgrade.

## What happens during an upgrade

1. **Backup.** With backups set up, the Server takes an encrypted `pre-update`
   snapshot while Verity still serves normally. A failed snapshot stops here and
   nothing changes. The administrator can then go on without a backup, which is
   recorded.
2. **Download.** The Updater pulls the image of the new major while the old
   Server still serves.
3. **Transfer.** Verity goes offline. A staging server of the new major is
   created beside the old cluster, in the same data volume, and receives a full
   logical copy. The copy must match the original: tables with their row counts
   and the content of every row, columns, constraints, indexes, sequences, roles,
   settings, extensions and functions.
4. **Switch.** The copy becomes the new cluster and the database container is
   recreated on the new image.
5. **Release.** Once the Server runs against the new major, the old cluster is
   moved aside and kept. From here on the upgrade is kept.

Verity stays in maintenance from the transfer until the release: devices cannot
reach it, and the new Server is only being checked. Until the release, any
failure puts the old major back onto its untouched cluster. Nothing is lost,
because nothing has written to the new cluster yet.

## Where to look

All commands run as root on the Verity host. Compose names resources after its
project, usually `verity`, so a volume declared as `verity-db` is listed as
`verity_verity-db`. Use the names your installation shows.

```sh
# The database container, running or not, and the image it is configured with
docker ps -a --filter label=com.docker.compose.service=postgres \
  --format '{{.Names}}  {{.Status}}  {{.Image}}'
PG=<name from the list>
IMAGE=$(docker inspect -f '{{.Config.Image}}' "$PG")    # also a shell for the helpers below

# The Updater, whose image runs the record edits below
UPDATER=$(docker ps -a --filter label=com.docker.compose.service=verity-updater --format '{{.Names}}')
UPDATER_IMAGE=$(docker inspect -f '{{.Config.Image}}' "$UPDATER")

# The volumes this guide needs
docker volume ls --format '{{.Name}}' | grep -E 'verity-db|verity-managed-deployment'
DB_VOLUME=verity_verity-db                              # as listed above
STATE_VOLUME=verity_verity-managed-deployment           # as listed above
```

Exactly one Updater should be listed; with more than one, use the container of
the running Updater for `UPDATER`.

The image tag names the major the container runs, for example
`postgres:19-alpine@sha256:…` for PostgreSQL 19. Exactly one such container
should exist. If there is none, or more than one, stop here and restart the
Updater as described below; do not move any data directory while it is unclear
which cluster the database uses.

**The upgrade record.** The Updater keeps one record of the latest upgrade,
`postgres-upgrade.json`, in its state volume:

```sh
docker run --rm -v "$STATE_VOLUME":/state:ro --entrypoint cat "$IMAGE" \
  /state/postgres-upgrade.json
```

It names the `updateId`, `fromMajor`, `toMajor`, the `phase` and, after a
failure, the reason.

**The data volume.** Each major keeps its cluster in its own directory:

```sh
docker run --rm -v "$DB_VOLUME":/data:ro --entrypoint ls "$IMAGE" -A /data
```

| Entry                           | Meaning                                                           |
| ------------------------------- | ----------------------------------------------------------------- |
| `18`, `19`                      | A cluster of that major.                                          |
| `.verity-upgrade-<to>`          | A staging copy that was never switched in.                        |
| `.verity-previous-<from>-<id>`  | The old cluster, kept after a successful upgrade.                 |
| `.verity-failed-<to>-<id>`      | The new cluster, moved aside after the upgrade was put back.      |

`<id>` is the first eight characters of the `updateId`.

The Server's own record of the backup step is `postgres-upgrade-preparation.json`
in Verity's data directory. It says whether the upgrade was backed (`captured`),
deliberately not backed (`skipped`) or ran while backups were off (`unavailable`).

## Recognise the state

| `phase`                | What it means                                                      | Database in use     |
| ---------------------- | ------------------------------------------------------------------ | ------------------- |
| `requested`            | Accepted; the copy has not started.                                | old major           |
| `staging`, `staged`    | The copy is being made or checked.                                 | old major           |
| `switching`            | The copy is being switched in.                                     | old or new major    |
| `switched`             | The new major serves; the old cluster is still in place.           | new major           |
| `releasing`            | The old cluster is being moved aside.                              | new major           |
| `released`             | Done. The upgrade is kept.                                         | new major           |
| `reverting`            | The old major is being put back.                                   | old or new major    |
| `reverted`             | Put back. The old major serves its unchanged data.                 | old major           |

`staging` through `reverting` are **unsettled**: the volume may hold two
clusters, and the Updater holds every other update until the record is settled.

## Settle an upgrade that stopped

**First, let the Updater finish.** As long as the update operation that carries
the upgrade has not ended, restarting the Updater resumes it from the recorded
phase:

```sh
docker compose -f deploy/docker-compose.yml -f deploy/docker-compose.managed.yml \
  --profile managed restart verity-updater
```

Use the same Compose files and overlays as the installation. Wait until the app
shows the outcome. Settle by hand only when the operation has ended and the
record is still unsettled, which the app reports as "stopped unfinished".

**Before changing anything by hand**, stop the Updater so that nothing reads or
writes the record meanwhile. Then take the majors and the id from the record, and
find out which major the database container runs:

```sh
docker compose -f deploy/docker-compose.yml -f deploy/docker-compose.managed.yml \
  --profile managed stop verity-updater
# FROM, TO and ID (the first eight characters of updateId), read from the record.
# Stop here if this prints an error instead of the upgrade.
unset FROM TO ID
values=$(docker run --rm -v "$STATE_VOLUME":/state:ro --entrypoint node "$UPDATER_IMAGE" -e '
  const r = JSON.parse(require("node:fs").readFileSync("/state/postgres-upgrade.json", "utf8"));
  const id = String(r.updateId).slice(0, 8);
  if (!Number.isInteger(r.fromMajor) || !Number.isInteger(r.toMajor) || !/^[0-9a-f]{8}$/.test(id)) {
    console.error("the record does not name the upgrade; stop");
    process.exit(1);
  }
  console.log(`FROM=${r.fromMajor} TO=${r.toMajor} ID=${id}`);') \
  && eval "$values" && echo "$FROM -> $TO ($ID)"
docker inspect -f '{{.Config.Image}}' "$PG"             # postgres:<major>-alpine@…
docker exec "$PG" psql -U verity -d verity -tAc 'show server_version'   # if it runs
```

Settle by the major the container runs, whatever the phase says. Never move or
delete the directory of that major.

The commands below change the phase only when the directories were moved; if
one of them stops with a message, the record stays as it was. A target that
exists already while its source is gone is a cleanup that finished earlier, and
is not an error.

To change the phase, use this helper. It edits the record with the Updater's own
runtime, so the file's formatting does not matter, and prints the result:

```sh
set_phase() {
  docker run --rm -u 0:0 -v "$STATE_VOLUME":/state --entrypoint node "$UPDATER_IMAGE" -e '
    const fs = require("node:fs");
    const file = "/state/postgres-upgrade.json";
    const record = JSON.parse(fs.readFileSync(file, "utf8"));
    record.phase = process.argv[1];
    record.updatedAt = new Date().toISOString();
    const { uid, gid, mode } = fs.statSync(file);
    fs.rmSync(file + ".tmp", { force: true });
    fs.writeFileSync(file + ".tmp", JSON.stringify(record, null, 2) + "\n", { mode: mode & 0o777 });
    fs.chownSync(file + ".tmp", uid, gid);
    fs.renameSync(file + ".tmp", file);
    console.log(fs.readFileSync(file, "utf8"));' "$1"
}
```

### The container runs the old major

Two rules decide here:

- Phase `requested`, `staging`, `staged`, `switching`, `switched` or
  `reverting`, and the old major runs: the upgrade did not take. Put it back as
  below.
- Phase `releasing`: never put it back. The upgrade is kept from this point on
  and may hold new writes. Run nothing from this section. While the operation
  has not ended, restarting the Updater finishes the release. Once it has
  ended, leave the volume as it is and ask for help in the project's issue
  tracker, with the record and the directory listing.

For the first rule only: move a new cluster aside, remove a leftover staging
copy, and mark the record as put back:

```sh
docker run --rm -u 0:0 -v "$DB_VOLUME":/data --entrypoint sh "$IMAGE" -c "
  set -e
  cd /data
  [ -s $FROM/docker/PG_VERSION ] || { echo 'no PostgreSQL $FROM cluster at $FROM; stop and look'; exit 1; }
  if [ -d $TO ]; then
    [ ! -e .verity-failed-$TO-$ID ] || { echo '.verity-failed-$TO-$ID exists already; stop and look'; exit 1; }
    mv $TO .verity-failed-$TO-$ID
  fi
  rm -rf .verity-upgrade-$TO
  ls -A" && set_phase reverted
```

### The container runs the new major

With phase `switching`, `switched` or `releasing`, and the Server working
against the new major, keep it. Move the old cluster aside, remove a leftover
staging copy, and mark the record as released. With phase `reverting` the
Updater had already rejected the new major: do not keep it by hand, and follow
the paragraph after this one.

```sh
docker run --rm -u 0:0 -v "$DB_VOLUME":/data --entrypoint sh "$IMAGE" -c "
  set -e
  cd /data
  [ -s $TO/docker/PG_VERSION ] || { echo 'no PostgreSQL $TO cluster at $TO; stop and look'; exit 1; }
  if [ -d $FROM ]; then
    [ ! -e .verity-previous-$FROM-$ID ] || { echo '.verity-previous-$FROM-$ID exists already; stop and look'; exit 1; }
    mv $FROM .verity-previous-$FROM-$ID
  fi
  rm -rf .verity-upgrade-$TO
  ls -A" && set_phase released
```

Once the operation has ended, Verity serves again against whichever major runs,
so the new major may already hold changes; going back to the old cluster would
lose them. To go back anyway, restore the pre-update
backup instead (below).

If the new major runs and the phase is `reverting`, or the Server does **not**
work against it in `switching` or `switched`, do not move anything. The old
cluster is untouched. While the operation lasts, Verity stays in maintenance and
nothing writes to the new cluster; restarting the Updater lets its rollback put
the old major back. Once the operation has ended, Verity would write to the new
cluster, and a later switch back would lose those changes. Only in that case,
stop the Server and keep it stopped while you leave the volume as it is and ask for
help in the project's issue tracker. The Updater is stopped already; also take
away the Server's own restart policy, then check that no Server runs:

```sh
# The Server is verity-managed-server or verity-managed-server-g<N>, running or not
docker ps -a --filter name=verity-managed-server --format '{{.Names}}  {{.Status}}'
SERVER=<the Server's name from the list>
docker update --restart=no "$SERVER" && docker stop "$SERVER"
docker ps --filter name=verity-managed-server --format '{{.Names}}'   # no Server may be left
```

In this case, restore the backup only when the old cluster can no longer be used.

With phase `releasing` the upgrade is kept whether the Server works or not:
never put it back, and ask for help if the Server does not work.

### The record cannot be read

The app then reports the upgrade status as unavailable, and every other update
is held. If the data volume holds exactly one cluster directory and that major
serves, the record no longer describes anything on disk. Move it aside:

```sh
docker run --rm -u 0:0 -v "$STATE_VOLUME":/state --entrypoint sh "$IMAGE" -c \
  'mv /state/postgres-upgrade.json /state/postgres-upgrade.json.damaged'
```

With two cluster directories, find out which major the container runs and move
the directories as described for that case, leaving out `set_phase`, which needs
a readable record. Without a record, take `FROM` and `TO` from the two major
directories in the listing, and set `ID` to the first eight characters of the
`updateId` if the damaged file still shows it, or else to today's date
(`ID=$(date +%Y%m%d)`). Then move the damaged record aside.

### Afterwards, once the database is settled

Skip this while you wait for help with the Server stopped: the Updater would
start the Server again. Otherwise start the Updater again and check that the
app shows the database version you expect and that other updates are offered
again:

```sh
docker compose -f deploy/docker-compose.yml -f deploy/docker-compose.managed.yml \
  --profile managed start verity-updater
```

## When the old data may be deleted

- `.verity-failed-<to>-<id>` holds a copy that never served. It may be deleted
  at any time after the put-back.
- `.verity-previous-<from>-<id>` is the old cluster after a kept upgrade.
  Delete it only when the new major has been running without problems, and a
  backup taken after the upgrade has been committed and verified with a restore
  probe (Settings → Backup). Until then it is the fastest way back.
- `.verity-upgrade-<to>` is an unfinished staging copy. The next attempt removes
  it; it may also be deleted by hand while no upgrade runs.

```sh
# The exact name from the directory listing, for example .verity-previous-18-0b6f1d6e
NAME='<name from the listing>'
case "$NAME" in
  */*) echo "$NAME is not a name from the listing; nothing deleted" ;;
  .verity-previous-*|.verity-failed-*|.verity-upgrade-*)
    docker run --rm -u 0:0 -v "$DB_VOLUME":/data --entrypoint rm "$IMAGE" -rf "/data/$NAME" ;;
  *) echo "$NAME is not a retained cluster; nothing deleted" ;;
esac
```

## Restore the pre-update backup

When the upgrade was kept and the installation must go back to the state before
it, restore the `pre-update` snapshot with the installer, as described in
[Installer recovery](../INSTALLER_RECOVERY.md):

```sh
verity-install --restore <backup directory> \
  --restore-repository <installation-id>-r<n> \
  --restore-snapshot <sequence> --restore-kind pre-update
```

The snapshot's release, including its PostgreSQL major, is restored into staging
volumes first; the existing installation stays intact until the restored one is
accepted. Everything written after the snapshot is lost, which is why this is
the last resort, not the first.

## Verify a release on a test server

Run this checklist on a test installation before relying on a release that
offers a new major upgrade. Use real data in more than one project.

1. **Prepare.** Set up backups and confirm the recovery key (Settings → Backup).
   Note the PostgreSQL version shown under Settings → Updates → Database and the
   number of projects, sessions and knowledge pages.
2. **Backed upgrade.** Start the upgrade. The app shows "Creating backup" while
   Verity stays usable, then Download, Transfer data and Restart. Afterwards the
   card shows the new major, and the counts from step 1 are unchanged. A new
   `pre-update` snapshot appears in Settings → Backup. The data volume holds the
   new major and `.verity-previous-<from>-<id>`.
3. **Leave during the backup.** Start an upgrade on a fresh test installation,
   choose "Back to Verity" while the backup runs, keep working, and confirm that
   the maintenance screen returns once the transfer begins.
4. **Failed backup.** Make the backup directory unwritable, then start the
   upgrade. The app shows "Backup failed"; nothing changes and the old major
   keeps serving. "Upgrade without backup" then runs the upgrade, and
   `postgres-upgrade-preparation.json` records it as `skipped`.
5. **Backups off.** Pause backups and start the upgrade. The confirmation says
   that no backup will be created.
6. **Put back.** On a test installation, stop the Updater while the record is
   `switched` (the app shows Restart), then start it again. The upgrade either
   completes or is put back; in both cases the app reports the outcome and the
   data is intact.
7. **Settle by hand.** Leave a test record at `reverting` with the old major
   serving and follow "Settle an upgrade that stopped". Other updates are
   offered again afterwards.
8. **Restore.** Restore the `pre-update` snapshot from step 2 on a spare host
   with the installer and confirm the old major and data come back.

Record the release, the majors, the database size and the duration of each step.
