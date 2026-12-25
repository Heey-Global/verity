"""Linux-only synthetic checkout benchmark. Run from repository root with Python 3."""
import hashlib
import json
import os
from pathlib import Path
import resource
import shutil
import subprocess
import sys
import tempfile
import time

CHECKOUTS = 250
FILES = 4000


def git(root, *args):
    return subprocess.check_output(
        ["git", "-c", "pack.threads=1", "-c", "checkout.workers=1", *args], cwd=root,
        env={"PATH": os.environ["PATH"], "HOME": str(root.parent),
             "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": "/dev/null"},
    )


def populate(base):
    seed = base / "seed"
    seed.mkdir()
    git(seed, "init", "--object-format=sha1", "-q", "--template=")
    (seed / ".gitignore").write_bytes(b".env\n")
    for number in range(FILES):
        (seed / str(number)).write_bytes(f"fixture {number}\n".encode())
    git(seed, "add", ".")
    git(seed, "-c", "user.name=Fixture", "-c", "user.email=test@example.com",
        "commit", "-qm", "seed")
    git(seed, "repack", "-ad")
    git(seed, "prune-packed")
    tree = base / "tree"
    tree.mkdir()
    for number in range(CHECKOUTS):
        target = tree / str(number)
        git(base, "clone", "-q", "--no-hardlinks", "--template=", str(seed), str(target))
        (target / "0").write_bytes(b"edited")
        (target / "1").unlink()
        (target / ".env").write_bytes(b"ignored fixture")
        (target / "local").write_bytes(b"untracked")
        if number % 25 == 24:
            print("Checkouts", number + 1, flush=True)
    return tree


def report(start, **metrics):
    print(json.dumps(dict(metrics, seconds=round(time.monotonic() - start, 3),
                          python_peak_kib=resource.getrusage(resource.RUSAGE_SELF).ru_maxrss,
                          child_peak_kib=resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss)),
          flush=True)


def baseline(tree):
    runner = tree.parent / "walk.mjs"
    subprocess.run(["node_modules/.bin/esbuild", "scripts/backup-scale-walk.ts",
                    "--platform=node", "--format=esm", "--bundle", f"--outfile={runner}"],
                   check=True)
    subprocess.run(["node", runner, tree], check=True)


def measure(tree, run):
    start = time.monotonic()
    stage = tree.parent / "stage"
    stage.mkdir()
    paths = files = changed = deleted = ignored = added = git_bytes = 0
    for checkout in tree.iterdir():
        frozen = stage / checkout.name
        shutil.copytree(checkout / ".git", frozen)
        git_bytes += sum(p.stat().st_size for p in frozen.rglob("*") if p.is_file())
        # Only synthetic repositories with known filenames and no project config.
        entries = git(frozen, "ls-tree", "-r", "HEAD").splitlines()
        tracked = {line.split()[3].decode(): line.split()[2] for line in entries}
        paths += 2  # checkout directory and .git
        for path in checkout.iterdir():
            if path.name == ".git":
                continue
            paths += 1
            files += 1
            data = path.read_bytes()
            expected = tracked.pop(path.name, None)
            if expected is None:
                if path.name == ".env":
                    ignored += 1
                else:
                    added += 1
            else:
                blob = b"blob %d\0" % len(data) + data
                changed += hashlib.sha1(blob, usedforsecurity=False).hexdigest().encode() != expected
        deleted += len(tracked)
        if files % ((FILES + 2) * 25) == 0:
            print("Scanned", files, flush=True)
    allocated = int(subprocess.check_output(["du", "-sB1", stage]).split()[0])
    inodes = int(subprocess.check_output(["du", "--inodes", "-s", stage]).split()[0])
    report(start, run=run, paths=paths, files=files, modified=changed, deleted=deleted,
           ignored=ignored, untracked=added, git_bytes=git_bytes,
           staging_allocated_bytes=allocated, staging_inodes=inodes)
    shutil.rmtree(stage)
    if (files, changed, deleted, ignored, added) != (
            CHECKOUTS * (FILES + 2), CHECKOUTS * run, CHECKOUTS, CHECKOUTS, CHECKOUTS):
        raise RuntimeError("Unexpected fixture counts")


def benchmark(tree):
    baseline(tree)
    measure(tree, 1)
    for checkout in tree.iterdir():
        (checkout / "2").write_bytes(b"second edit")
    measure(tree, 2)


if __name__ == "__main__":
    if sys.version_info < (3, 9):
        raise SystemExit("Python 3.9 or later is required")
    Path(".cache").mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=".cache") as directory:
        root = Path(directory).resolve()
        capacity = os.statvfs(root)
        if capacity.f_bavail * capacity.f_frsize < 8 * 1024**3 or capacity.f_favail < 1100000:
            raise RuntimeError("Need 8 GiB and 1.1 million free inodes")
        benchmark(populate(root))
