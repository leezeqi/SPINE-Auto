from __future__ import annotations

import argparse
import json
import os
from pathlib import Path

from PIL import Image


def atomic_json(path: Path, value: dict[str, object]) -> None:
    temporary = path.with_name(f".{path.name}.tmp")
    temporary.write_text(json.dumps(value, ensure_ascii=False, sort_keys=True) + "\n", encoding="utf-8")
    os.replace(temporary, path)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--manifest", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    manifest = json.loads(args.manifest.read_text(encoding="utf-8"))
    root = args.manifest.parent.resolve()
    component_count = 0
    mask_count = 0
    for layer in manifest["layers"]:
        component = (root / layer["rgba"]["artifactRef"]).resolve()
        mask = (root / layer["alphaMask"]["artifactRef"]).resolve()
        component.relative_to(root)
        mask.relative_to(root)
        with Image.open(component) as image:
            image.load()
            assert image.mode == "RGBA"
            assert image.size == (layer["width"], layer["height"])
            component_count += 1
        with Image.open(mask) as image:
            image.load()
            assert image.mode == "L"
            assert image.size == (layer["width"], layer["height"])
            mask_count += 1
    preview_modes: dict[str, str] = {}
    for name, pointer in manifest["previews"].items():
        preview = (root / pointer["artifactRef"]).resolve()
        preview.relative_to(root)
        with Image.open(preview) as image:
            image.load()
            assert image.mode == "RGBA"
            assert image.size == (manifest["document"]["width"], manifest["document"]["height"])
            preview_modes[name] = image.mode
    atomic_json(args.output, {"schemaVersion": "psd-index-artifact-verification-1", "componentCount": component_count, "maskCount": mask_count, "previewModes": preview_modes})


if __name__ == "__main__":
    main()
