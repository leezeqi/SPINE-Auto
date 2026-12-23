from __future__ import annotations

import argparse
import json
import os
import shutil
import tempfile
import zipfile
from pathlib import Path, PurePosixPath


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--archive", required=True)
    parser.add_argument("--destination", required=True)
    parser.add_argument("--strip-components", type=int, required=True)
    parser.add_argument("--include-json", default="[]")
    parser.add_argument("--staging-root")
    args = parser.parse_args()
    includes = json.loads(args.include_json)
    if not isinstance(includes, list) or any(not isinstance(item, str) or not item or item.startswith(("/", "\\")) or ".." in PurePosixPath(item).parts for item in includes):
        raise ValueError("invalid archive include list")
    archive = Path(args.archive).resolve()
    destination = Path(args.destination).resolve()
    destination.parent.mkdir(parents=True, exist_ok=True)
    staging_root = Path(args.staging_root).resolve() if args.staging_root else destination.parent
    if not staging_root.is_dir():
        raise ValueError("archive staging root does not exist")
    staging = Path(tempfile.mkdtemp(prefix=f".{destination.name}-", dir=str(staging_root)))
    try:
        with zipfile.ZipFile(archive) as bundle:
            for info in bundle.infolist():
                name = PurePosixPath(info.filename.replace("\\", "/"))
                parts = name.parts[args.strip_components:]
                if not parts or any(part in {"", ".", ".."} for part in parts):
                    continue
                relative = PurePosixPath(*parts).as_posix()
                if includes and not any(relative == item or relative.startswith(f"{item.rstrip('/')}/") for item in includes):
                    continue
                target = (staging / Path(*parts)).resolve()
                if staging not in target.parents:
                    raise ValueError("zip entry escapes extraction directory")
                if info.is_dir():
                    target.mkdir(parents=True, exist_ok=True)
                    continue
                target.parent.mkdir(parents=True, exist_ok=True)
                with bundle.open(info) as source, target.open("wb") as output:
                    shutil.copyfileobj(source, output)
        prior = destination.with_name(f".{destination.name}.prior")
        if prior.exists():
            shutil.rmtree(prior)
        if destination.exists():
            os.replace(destination, prior)
        os.replace(staging, destination)
        if prior.exists():
            shutil.rmtree(prior)
    finally:
        if staging.exists():
            shutil.rmtree(staging)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
