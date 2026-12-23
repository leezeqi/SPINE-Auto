from __future__ import annotations

import argparse
import hashlib
import importlib.metadata
import json
import os
import sys
import unicodedata
from pathlib import Path
from typing import Any

from PIL import Image, ImageChops
from psd_tools import PSDImage


class WorkerFailure(Exception):
    def __init__(self, code: str, message: str, exit_code: int = 12) -> None:
        super().__init__(message)
        self.code = code
        self.exit_code = exit_code


def file_sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def normalize_segment(value: str) -> str:
    return unicodedata.normalize("NFKC", value).strip()


def rgba_content_hash(image: Image.Image) -> str:
    rgba = image.convert("RGBA")
    digest = hashlib.sha256()
    digest.update(f"{rgba.width}x{rgba.height}:".encode("ascii"))
    digest.update(rgba.tobytes())
    return digest.hexdigest()


def safe_inside(root: Path, candidate: Path, label: str) -> Path:
    root_resolved = root.resolve(strict=True)
    candidate_resolved = candidate.resolve(strict=True)
    try:
        candidate_resolved.relative_to(root_resolved)
    except ValueError as exc:
        raise WorkerFailure("path-boundary-rejected", f"{label} escapes the configured root") from exc
    return candidate_resolved


def atomic_json(path: Path, value: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(f".{path.name}.tmp")
    payload = json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")) + "\n"
    temporary.write_text(payload, encoding="utf-8", newline="\n")
    os.replace(temporary, path)


def save_png(image: Image.Image, stage_root: Path, category: str, order: int) -> dict[str, Any]:
    directory = stage_root / category
    directory.mkdir(parents=True, exist_ok=True)
    temporary = directory / f".{order:03d}.tmp.png"
    image.save(temporary, format="PNG", optimize=False, compress_level=9)
    digest = file_sha256(temporary)
    final = directory / f"{order:03d}-{digest}.png"
    os.replace(temporary, final)
    return {
        "artifactRef": final.relative_to(stage_root).as_posix(),
        "sha256": digest,
        "mediaType": "image/png",
        "byteLength": final.stat().st_size,
    }


def layer_records(psd: PSDImage) -> list[dict[str, Any]]:
    records: list[dict[str, Any]] = []

    def visit(container: Any, human_parent: list[str], normalized_parent: list[str]) -> None:
        sibling_counts: dict[str, int] = {}
        for layer in container:
            name = str(layer.name or "unnamed")
            normalized = normalize_segment(name)
            ordinal = sibling_counts.get(normalized, 0)
            sibling_counts[normalized] = ordinal + 1
            human_path = [*human_parent, name]
            normalized_path = [*normalized_parent, f"{normalized}[{ordinal}]"]
            if layer.is_group():
                visit(layer, human_path, normalized_path)
                continue
            if layer.kind not in {"pixel", "smartobject"}:
                continue
            left, top, right, bottom = (int(value) for value in layer.bbox)
            if right <= left or bottom <= top:
                continue
            records.append(
                {
                    "layer": layer,
                    "traversalIndex": len(records) + 1,
                    "layerOrder": len(records),
                    "sourceLayerId": int(layer.layer_id) if layer.layer_id is not None else None,
                    "name": name,
                    "normalizedName": normalized,
                    "treePath": "/".join(part.replace("/", "%2F") for part in human_path),
                    "normalizedTreePath": "/".join(part.replace("/", "%2F") for part in normalized_path),
                    "siblingOrdinal": ordinal,
                    "kind": str(layer.kind),
                    "visible": bool(layer.is_visible()),
                    "bounds": {"x": left, "y": top, "width": right - left, "height": bottom - top},
                    "hasUserMask": bool(layer.has_mask()) if hasattr(layer, "has_mask") else False,
                    "hasVectorMask": bool(layer.has_vector_mask()) if hasattr(layer, "has_vector_mask") else False,
                }
            )

    visit(psd, [], [])
    return records


def compare_previews(reference: Image.Image, rebuilt: Image.Image) -> tuple[dict[str, Any], Image.Image]:
    white = Image.new("RGBA", reference.size, (255, 255, 255, 255))
    reference_display = Image.alpha_composite(white, reference.convert("RGBA"))
    rebuilt_display = Image.alpha_composite(white, rebuilt.convert("RGBA"))
    difference = ImageChops.difference(reference_display, rebuilt_display).convert("RGBA")
    data = difference.tobytes()
    total_pixels = reference.width * reference.height
    rgb_sum = 0
    max_delta = 0
    differing_pixels = 0
    visualized = bytearray(len(data))
    for offset in range(0, len(data), 4):
        red, green, blue = data[offset], data[offset + 1], data[offset + 2]
        local_max = max(red, green, blue)
        rgb_sum += red + green + blue
        max_delta = max(max_delta, local_max)
        if local_max > 0:
            differing_pixels += 1
        visualized[offset] = min(255, red * 32)
        visualized[offset + 1] = min(255, green * 32)
        visualized[offset + 2] = min(255, blue * 32)
        visualized[offset + 3] = 255
    mean_absolute_error = rgb_sum / (total_pixels * 3)
    differing_ratio = differing_pixels / total_pixels
    threshold = {"maxChannelDelta": 1, "meanAbsoluteError": 0.01, "differingPixelRatio": 0.001}
    within = max_delta <= 1 and mean_absolute_error <= 0.01 and differing_ratio <= 0.001
    return (
        {
            "comparisonSpace": "rgba-composited-on-opaque-white",
            "totalPixels": total_pixels,
            "differingPixels": differing_pixels,
            "differingPixelRatio": differing_ratio,
            "meanAbsoluteError": mean_absolute_error,
            "maxChannelDelta": max_delta,
            "threshold": threshold,
            "withinTolerance": within,
        },
        Image.frombytes("RGBA", reference.size, bytes(visualized)),
    )


def execute(request: dict[str, Any]) -> dict[str, Any]:
    required = {"schemaVersion", "templateKey", "templateRoot", "psdPath", "psdFileSha256", "stageRoot", "limits"}
    if set(request) != required or request.get("schemaVersion") != "psd-index-request-1":
        raise WorkerFailure("request-schema-invalid", "PSD index request schema is invalid")
    limits = request["limits"]
    if set(limits) != {"maxDecodedBytes"} or not isinstance(limits["maxDecodedBytes"], int) or limits["maxDecodedBytes"] < 1:
        raise WorkerFailure("request-limits-invalid", "PSD index allocation limit is invalid")
    template_root = Path(request["templateRoot"])
    psd_path = safe_inside(template_root, Path(request["psdPath"]), "PSD path")
    stage_root = Path(request["stageRoot"]).resolve()
    try:
        stage_root.relative_to(template_root.resolve(strict=True))
        raise WorkerFailure("output-inside-template-rejected", "Worker output cannot be inside the template root")
    except ValueError:
        pass
    if file_sha256(psd_path) != request["psdFileSha256"]:
        raise WorkerFailure("psd-hash-mismatch", "PSD input hash differs from the Node request")
    psd = PSDImage.open(psd_path)
    records = layer_records(psd)
    if not records:
        raise WorkerFailure("psd-has-no-pixel-layers", "PSD has no non-empty pixel layers")
    canvas_bytes = int(psd.width) * int(psd.height) * 4
    layer_bytes = sum(record["bounds"]["width"] * record["bounds"]["height"] * 5 for record in records)
    estimated_decoded_bytes = canvas_bytes * 5 + layer_bytes
    if estimated_decoded_bytes > limits["maxDecodedBytes"]:
        raise WorkerFailure("decoded-allocation-limit-exceeded", "PSD decoded allocation estimate exceeds the configured limit")

    stage_root.mkdir(parents=True, exist_ok=True)
    rebuilt = Image.new("RGBA", (int(psd.width), int(psd.height)), (0, 0, 0, 0))
    output_layers: list[dict[str, Any]] = []
    for record in records:
        layer = record.pop("layer")
        rgba = layer.composite().convert("RGBA")
        if rgba.size != (record["bounds"]["width"], record["bounds"]["height"]):
            raise WorkerFailure("layer-composite-size-mismatch", "Layer composite size differs from layer bounds")
        alpha = rgba.getchannel("A").convert("L")
        rgba_artifact = save_png(rgba, stage_root, "components", record["traversalIndex"])
        mask_artifact = save_png(alpha, stage_root, "masks", record["traversalIndex"])
        if record["visible"]:
            rebuilt.alpha_composite(rgba, (record["bounds"]["x"], record["bounds"]["y"]))
        output_layers.append(
            {
                **record,
                "width": rgba.width,
                "height": rgba.height,
                "rgba": rgba_artifact,
                "alphaMask": mask_artifact,
                "rgbaContentHash": rgba_content_hash(rgba),
                "diagnosticCodes": [],
            }
        )

    reference = psd.composite().convert("RGBA")
    comparison, difference_image = compare_previews(reference, rebuilt)
    diagnostics = [
        {
            "code": "transparent-rgb-excluded-from-preview-comparison",
            "severity": "info",
            "messageZh": "装配预览比较先合成到不透明白底，避免透明像素中的隐藏RGB制造虚假差异。",
        }
    ]
    if not comparison["withinTolerance"]:
        diagnostics.append(
            {
                "code": "reconstructed-preview-outside-tolerance",
                "severity": "warning",
                "messageZh": "逐层重建预览与PSD合成参考超出既定像素误差，差异已保留，未隐藏或伪造。",
            }
        )
    previews = {
        "psdComposite": save_png(reference, stage_root, "previews", 1),
        "reconstructed": save_png(rebuilt, stage_root, "previews", 2),
        "difference": save_png(difference_image, stage_root, "previews", 3),
    }
    comparison["referenceSha256"] = previews["psdComposite"]["sha256"]
    comparison["reconstructedSha256"] = previews["reconstructed"]["sha256"]
    return {
        "schemaVersion": "psd-worker-result-1",
        "status": "succeeded",
        "document": {
            "width": int(psd.width),
            "height": int(psd.height),
            "colorMode": str(psd.color_mode),
            "depth": int(psd.depth),
        },
        "layers": output_layers,
        "previews": previews,
        "comparison": comparison,
        "diagnostics": diagnostics,
        "stats": {"pixelLayerCount": len(output_layers), "estimatedDecodedBytes": estimated_decoded_bytes},
        "environment": {
            "python": sys.version.split()[0],
            "psdTools": importlib.metadata.version("psd-tools"),
            "pillow": importlib.metadata.version("Pillow"),
            "numpy": importlib.metadata.version("numpy"),
        },
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--request", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    exit_code = 0
    try:
        request = json.loads(args.request.read_text(encoding="utf-8"))
        result = execute(request)
    except WorkerFailure as exc:
        exit_code = exc.exit_code
        result = {"schemaVersion": "psd-worker-result-1", "status": "failed", "error": {"code": exc.code, "safeMessage": str(exc)}}
    except Exception:
        exit_code = 14
        result = {"schemaVersion": "psd-worker-result-1", "status": "failed", "error": {"code": "unexpected-worker-failure", "safeMessage": "PSD worker failed unexpectedly"}}
    atomic_json(args.output, result)
    raise SystemExit(exit_code)


if __name__ == "__main__":
    main()
