"""Measure file payloads in the Docker export without extracting image files."""

import argparse
from collections import Counter, defaultdict
import json
from pathlib import Path, PurePosixPath
import tarfile


def measure(archive_path, architecture):
    versions = defaultdict(list)
    with tarfile.open(archive_path) as archive:
        (image,) = json.load(archive.extractfile("manifest.json"))
        for index, name in enumerate(image["Layers"], start=1):
            blob = archive.getmember(name)
            with tarfile.open(fileobj=archive.extractfile(blob), mode="r|*") as layer:
                for entry in layer:
                    if entry.isfile() and entry.size:
                        path = str(PurePosixPath(entry.name)).lstrip("/")
                        versions[path].append((index, entry.size))
            print(f"Layer {index:02} archive bytes: {blob.size}")

    candidates = Counter()
    duplicates = []
    for path, copies in versions.items():
        earlier_bytes = sum(size for _, size in copies[:-1])
        if len(copies) > 1:
            duplicates.append((earlier_bytes, path, copies))
        parts = path.split("/")
        if parts[:3] in (["root", ".npm", "_cacache"], ["root", ".npm", "_logs"]):
            candidates["npm cache and logs"] += sum(size for _, size in copies)
        elif parts[0] == "tmp" or parts[:2] in (["var", "tmp"], ["var", "cache"]):
            candidates["temporary and cache paths"] += sum(size for _, size in copies)
        elif (
            len(parts) > 5
            and parts[:4] == ["opt", "verity-features", "verity-sandbox-toolkit", "prebuilt"]
            and parts[4].startswith("linux-")
            and parts[4] != f"linux-{architecture}"
        ):
            candidates["other-architecture toolkit binaries"] += sum(size for _, size in copies)
        elif earlier_bytes:
            if path.startswith("opt/verity-install/egress-release/"):
                category = "earlier Egress release files"
            elif "claude-agent-acp" in parts:
                category = "earlier Claude ACP files"
            else:
                category = "other earlier file versions"
            candidates[category] += earlier_bytes

    print(f"Archive bytes: {Path(archive_path).stat().st_size}")
    print("Candidate file payload bytes (uncompressed, before checking removability):")
    for category, size in candidates.most_common():
        print(f"{size:>12}  {category}")
    print(f"{candidates.total():>12}  total candidate file payload bytes")
    return sorted(duplicates, reverse=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive")
    parser.add_argument("architecture")
    parser.add_argument("report", type=Path)
    args = parser.parse_args()
    rows = measure(args.archive, args.architecture)
    with args.report.open("w") as report:
        print("earlier_bytes\tpath\tversions_as_layer:bytes", file=report)
        for earlier_bytes, path, copies in rows:
            layers = ",".join(f"{layer}:{size}" for layer, size in copies)
            print(f"{earlier_bytes}\t{json.dumps(path)}\t{layers}", file=report)
    print(f"File paths with multiple nonempty regular entries: {len(rows)}")
