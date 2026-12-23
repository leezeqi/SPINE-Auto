from __future__ import annotations

import argparse
import hashlib
import importlib.metadata
import io
import json
import os
import platform
import sys
import traceback
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from PIL import Image, ImageDraw

from adapters import AdapterError, ROOT, run_model


MANIFEST_PATH = ROOT / "model-manifest.json"
RECEIPT_ROOT = ROOT / "verification"
MAX_PIXELS = 16_000_000
MODEL_IDS = {"isnet-general", "isnet-anime", "u2netp", "frameronin-u2net", "svl-birefnet-hr", "svl-corridor-key", "svl-esr-smoothing"}


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        while block := stream.read(1024 * 1024):
            digest.update(block)
    return digest.hexdigest()


def load_manifest() -> dict[str, Any]:
    manifest = json.loads(MANIFEST_PATH.read_text("utf-8"))
    if manifest.get("schemaVersion") != "spine-local-inference-model-manifest-1":
        raise AdapterError("MANIFEST_INVALID", "本地模型清单版本无效。")
    return manifest


def package_versions() -> dict[str, str]:
    versions: dict[str, str] = {}
    for line in (ROOT / "requirements.lock").read_text("utf-8").splitlines():
        if "==" not in line:
            continue
        name, expected = line.split("==", 1)
        try:
            actual = importlib.metadata.version(name)
        except importlib.metadata.PackageNotFoundError:
            actual = ""
        versions[name] = actual
        versions[f"expected:{name}"] = expected
    return versions


def model_definition(manifest: dict[str, Any], model_id: str) -> dict[str, Any]:
    if model_id not in MODEL_IDS:
        raise AdapterError("MODEL_NOT_ALLOWED", "模型 ID 不在白名单中。")
    match = next((entry for entry in manifest["models"] if entry["id"] == model_id), None)
    if not match:
        raise AdapterError("MANIFEST_INVALID", "模型没有清单定义。")
    return match


def asset_checks(manifest: dict[str, Any], definition: dict[str, Any]) -> tuple[list[dict[str, Any]], bool, int]:
    checks: list[dict[str, Any]] = []
    valid = True
    total = 0
    for asset_id in definition["assets"]:
        asset = manifest["assets"][asset_id]
        path = (ROOT / asset["path"]).resolve()
        if ROOT.resolve() not in path.parents:
            raise AdapterError("MANIFEST_INVALID", "模型资源路径越出本地推理目录。")
        expected_length = int(asset["bytes"])
        expected_hash = asset["sha256"]
        if not path.is_file():
            checks.append({"id": asset_id, "kind": "model-file" if asset["kind"] in {"file", "local-copy"} else "source-file", "state": "missing", "expectedSha256": expected_hash, "actualSha256": None, "byteLength": 0})
            valid = False
            continue
        actual_length = path.stat().st_size
        total += actual_length
        actual_hash = sha256_file(path)
        passed = actual_length == expected_length and actual_hash == expected_hash
        checks.append({"id": asset_id, "kind": "model-file" if asset["kind"] in {"file", "local-copy"} else "source-file", "state": "passed" if passed else "mismatch", "expectedSha256": expected_hash, "actualSha256": actual_hash, "byteLength": actual_length})
        valid = valid and passed
        if asset["kind"] == "zip" and passed:
            extract_root = (ROOT / asset["extractTo"]).resolve()
            for relative in asset["requiredAfterExtract"]:
                extracted = (extract_root / relative).resolve()
                expected_extracted_hash = asset.get("extractedSha256", {}).get(relative)
                exists = extract_root in extracted.parents and extracted.is_file()
                extracted_hash = sha256_file(extracted) if exists and expected_extracted_hash else None
                extracted_ok = exists and (expected_extracted_hash is None or extracted_hash == expected_extracted_hash)
                checks.append({"id": f"{asset_id}:{relative}", "kind": "executable" if relative.endswith(".exe") else "source-file", "state": "passed" if extracted_ok else ("mismatch" if exists else "missing"), "expectedSha256": expected_extracted_hash, "actualSha256": extracted_hash, "byteLength": extracted.stat().st_size if exists else 0})
                valid = valid and extracted_ok
    return checks, valid, total


def dependency_checks(manifest: dict[str, Any], definition: dict[str, Any], versions: dict[str, str]) -> tuple[list[dict[str, Any]], bool]:
    lock = ROOT / manifest["dependencyLock"]["path"]
    expected_lock_hash = manifest["dependencyLock"]["sha256"]
    actual_lock_hash = sha256_file(lock) if lock.is_file() else None
    checks: list[dict[str, Any]] = [{"id": "requirements.lock", "kind": "dependency-lock", "state": "passed" if actual_lock_hash == expected_lock_hash else "mismatch", "expectedSha256": expected_lock_hash, "actualSha256": actual_lock_hash}]
    valid = actual_lock_hash == expected_lock_hash
    for package in definition["packages"]:
        expected = versions.get(f"expected:{package}")
        actual = versions.get(package)
        passed = bool(expected and actual == expected)
        checks.append({"id": package, "kind": "python-package", "state": "passed" if passed else ("mismatch" if actual else "missing"), "expectedVersion": expected, "actualVersion": actual or None})
        valid = valid and passed
    return checks, valid


def fixed_source_checks(manifest: dict[str, Any], definition: dict[str, Any]) -> tuple[list[dict[str, Any]], bool]:
    entries = dict(manifest.get("runtimeSources", {}))
    probe_id = definition.get("probeInput")
    if probe_id:
        probe = manifest.get("probeInputs", {}).get(probe_id)
        if not probe:
            raise AdapterError("MANIFEST_INVALID", "模型固定探针输入没有清单定义。")
        entries[f"probe:{probe_id}"] = probe
    checks: list[dict[str, Any]] = []
    valid = True
    for source_id, entry in entries.items():
        path = (ROOT / entry["path"]).resolve()
        if ROOT.resolve() not in path.parents:
            raise AdapterError("MANIFEST_INVALID", "固定运行源码或探针路径越出本地推理目录。")
        exists = path.is_file()
        actual_length = path.stat().st_size if exists else 0
        actual_hash = sha256_file(path) if exists else None
        passed = exists and actual_length == int(entry["bytes"]) and actual_hash == entry["sha256"]
        checks.append({"id": source_id, "kind": "source-file", "state": "passed" if passed else ("mismatch" if exists else "missing"), "expectedSha256": entry["sha256"], "actualSha256": actual_hash, "byteLength": actual_length})
        valid = valid and passed
    return checks, valid


def model_fingerprint(definition: dict[str, Any], checks: list[dict[str, Any]]) -> str:
    material = {
        "modelId": definition["id"],
        "modelVersion": definition["modelVersion"],
        "adapterVersion": definition["adapterVersion"],
        "checks": [{"id": check["id"], "sha256": check.get("actualSha256"), "version": check.get("actualVersion")} for check in checks if check["kind"] != "probe"],
        "python": platform.python_version(),
    }
    return hashlib.sha256(json.dumps(material, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")).hexdigest()


def read_receipt(model_id: str) -> dict[str, Any] | None:
    path = RECEIPT_ROOT / f"{model_id}.json"
    if not path.is_file():
        return None
    try:
        receipt = json.loads(path.read_text("utf-8"))
        return receipt if receipt.get("schemaVersion") == "spine-model-probe-receipt-1" else None
    except Exception:
        return None


def model_status(manifest: dict[str, Any], definition: dict[str, Any], versions: dict[str, str]) -> dict[str, Any]:
    dependency, dependencies_valid = dependency_checks(manifest, definition, versions)
    fixed_sources, fixed_sources_valid = fixed_source_checks(manifest, definition)
    assets, assets_valid, installed_bytes = asset_checks(manifest, definition)
    checks = dependency + fixed_sources + assets
    fingerprint = model_fingerprint(definition, checks)
    receipt = read_receipt(definition["id"])
    probe_valid = bool(receipt and receipt.get("fingerprint") == fingerprint and receipt.get("passed") is True)
    checks.append({"id": "fixed-small-image-inference", "kind": "probe", "state": "passed" if probe_valid else "not-run", "detail": receipt.get("summary") if probe_valid else "当前资源组合尚未通过固定小图真实推理。"})
    missing_assets = any(check["state"] == "missing" and check["kind"] in {"model-file", "source-file", "executable"} for check in checks)
    mismatched = any(check["state"] == "mismatch" for check in checks)
    if missing_assets:
        state, message = "not-installed", "模型资源未完整安装。"
    elif mismatched:
        state, message = "verification-failed", "依赖锁、版本或资源哈希不匹配。"
    elif not dependencies_valid:
        state, message = "runtime-unavailable", "SPINE 私有 Python 运行时依赖不完整。"
    elif not assets_valid or not fixed_sources_valid:
        state, message = "verification-failed", "模型资源校验失败。"
    elif not probe_valid:
        state, message = "awaiting-inference-verification", "资源哈希已通过，等待固定小图真实推理。"
    else:
        state, message = "ready", "依赖、资源哈希与固定小图真实推理均已通过。"
    return {
        "schemaVersion": "cutout-model-status-1",
        "modelId": definition["id"],
        "displayName": definition["displayName"],
        "modelName": definition["modelName"],
        "modelVersion": definition["modelVersion"],
        "adapterVersion": definition["adapterVersion"],
        "state": state,
        "actualDevice": receipt.get("actualDevice") if probe_valid else None,
        "supportedDevices": definition["supportedDevices"],
        "installedBytes": installed_bytes,
        "expectedBytes": sum(int(manifest["assets"][asset_id]["bytes"]) for asset_id in definition["assets"]),
        "checks": checks,
        "message": message,
        "lastVerifiedAt": receipt.get("verifiedAt") if probe_valid else None,
        "_fingerprint": fingerprint,
    }


def status_payload() -> dict[str, Any]:
    manifest = load_manifest()
    versions = package_versions()
    models = []
    for definition in manifest["models"]:
        status = model_status(manifest, definition, versions)
        status.pop("_fingerprint", None)
        models.append(status)
    return {"schemaVersion": "cutout-model-list-1", "models": models, "singleTask": True, "implicitDownloads": False, "implicitFallbacks": False}


def probe_source(model_id: str, manifest: dict[str, Any], definition: dict[str, Any]) -> Image.Image:
    probe_id = definition.get("probeInput")
    if probe_id:
        probe = manifest["probeInputs"][probe_id]
        with Image.open(ROOT / probe["path"]) as opened:
            opened.load()
            return opened.convert("RGBA")
    size = 128
    background = (0, 255, 0, 255) if model_id == "svl-corridor-key" else (245, 245, 245, 255)
    image = Image.new("RGBA", (size, size), background)
    draw = ImageDraw.Draw(image)
    draw.ellipse((24, 14, 104, 118), fill=(180, 35, 45, 255), outline=(12, 12, 12, 255), width=4)
    draw.rectangle((57, 4, 70, 116), fill=(30, 40, 165, 180))
    return image


def probe_parameters(model_id: str, device: str) -> dict[str, Any]:
    if model_id in {"isnet-general", "isnet-anime"}:
        return {"device": device}
    if model_id == "u2netp":
        return {"device": device, "alphaMatting": False, "foregroundThreshold": 240, "backgroundThreshold": 10, "trimapErodeRadius": 10}
    if model_id == "frameronin-u2net":
        return {"device": device, "alphaMatting": True, "foregroundThreshold": 240, "backgroundThreshold": 10, "trimapErodeRadius": 10}
    if model_id == "svl-birefnet-hr":
        return {"device": device, "inferenceSize": 256, "backgroundRgb": [245, 245, 245], "shrinkRadius": 0}
    if model_id == "svl-corridor-key":
        return {"device": device, "screen": "green", "coarseMask": "chroma", "backgroundRgb": [0, 255, 0], "coarseThreshold": 42, "coarseSoftness": 8, "inferenceSize": 256, "colorSpace": "srgb", "despillStrength": 0.5, "refinerScale": 1.0, "despeckleEnabled": True, "despeckleSize": 400, "garbageMatteEnabled": False, "garbageMattePixels": 20}
    return {"device": "auto"}


def run_probe(model_id: str, device: str) -> dict[str, Any]:
    manifest = load_manifest()
    definition = model_definition(manifest, model_id)
    versions = package_versions()
    status = model_status(manifest, definition, versions)
    blocking = [check for check in status["checks"] if check["kind"] != "probe" and check["state"] != "passed"]
    if blocking:
        raise AdapterError("MODEL_NOT_VERIFIABLE", "模型依赖或资源校验未通过，不能执行探针。")
    source = probe_source(model_id, manifest, definition)
    output, execution = run_model(model_id, source, probe_parameters(model_id, device))
    if output.mode != "RGBA" or output.size != source.size:
        raise AdapterError("PROBE_OUTPUT_INVALID", "固定小图推理没有返回原尺寸 RGBA。")
    alpha = output.getchannel("A")
    alpha_extrema = alpha.getextrema()
    if model_id != "svl-esr-smoothing" and alpha_extrema[0] == alpha_extrema[1]:
        raise AdapterError("PROBE_CONSTANT_ALPHA", "固定小图推理返回恒定 alpha。")
    buffer = io.BytesIO()
    output.save(buffer, "PNG")
    receipt = {
        "schemaVersion": "spine-model-probe-receipt-1",
        "modelId": model_id,
        "fingerprint": status["_fingerprint"],
        "passed": True,
        "actualDevice": execution["actualDevice"],
        "verifiedAt": datetime.now(timezone.utc).isoformat(),
        "outputSha256": hashlib.sha256(buffer.getvalue()).hexdigest(),
        "summary": f"{output.width}x{output.height} RGBA；alpha {alpha_extrema[0]}..{alpha_extrema[1]}；{execution['durationMs']} ms",
    }
    RECEIPT_ROOT.mkdir(parents=True, exist_ok=True)
    target = RECEIPT_ROOT / f"{model_id}.json"
    temporary = target.with_suffix(".tmp")
    temporary.write_text(json.dumps(receipt, ensure_ascii=False, indent=2), "utf-8")
    os.replace(temporary, target)
    return status_payload()


def validate_temp_path(raw: str, temp_root: Path) -> Path:
    path = Path(raw).resolve()
    root = temp_root.resolve()
    if root not in path.parents:
        raise AdapterError("PATH_OUTSIDE_TEMP_ROOT", "推理文件路径越出 SPINE 专属临时目录。")
    return path


def run_inference(request: dict[str, Any]) -> dict[str, Any]:
    manifest = load_manifest()
    model_id = request.get("modelId")
    definition = model_definition(manifest, model_id)
    status = model_status(manifest, definition, package_versions())
    if status["state"] != "ready":
        raise AdapterError("MODEL_NOT_READY", status["message"])
    temp_root = (ROOT / "temp").resolve()
    input_path = validate_temp_path(request["inputPath"], temp_root)
    output_path = validate_temp_path(request["outputPath"], temp_root)
    Image.MAX_IMAGE_PIXELS = MAX_PIXELS
    with Image.open(input_path) as opened:
        opened.load()
        if opened.format != "PNG":
            raise AdapterError("INPUT_MEDIA_TYPE_INVALID", "本地模型只接受已验证的 PNG 工作图。")
        if opened.width * opened.height > MAX_PIXELS:
            raise AdapterError("INPUT_PIXEL_LIMIT_EXCEEDED", "输入超过 16,000,000 像素。")
        source = opened.convert("RGBA")
    output, execution = run_model(model_id, source, request["parameters"])
    output.save(output_path, "PNG", optimize=False)
    with Image.open(output_path) as verified:
        verified.load()
        if verified.format != "PNG" or verified.mode != "RGBA" or verified.size != source.size:
            raise AdapterError("OUTPUT_CONTRACT_INVALID", "落盘结果没有保持原尺寸 RGBA PNG。")
    return {
        "modelName": definition["modelName"],
        "modelVersion": definition["modelVersion"],
        "adapterVersion": definition["adapterVersion"],
        **execution,
        "width": source.width,
        "height": source.height,
    }


def process(request: dict[str, Any]) -> dict[str, Any]:
    action = request.get("action")
    if action == "status":
        return status_payload()
    if action == "probe":
        return run_probe(request.get("modelId"), request.get("device", "auto"))
    if action == "infer":
        return run_inference(request)
    raise AdapterError("ACTION_NOT_ALLOWED", "本地推理动作不在白名单中。")


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--request", required=True)
    parser.add_argument("--response", required=True)
    args = parser.parse_args()
    request_path = Path(args.request).resolve()
    response_path = Path(args.response).resolve()
    if ROOT / "temp" not in request_path.parents or ROOT / "temp" not in response_path.parents:
        print("request/response outside local inference temp root", file=sys.stderr)
        return 2
    try:
        request = json.loads(request_path.read_text("utf-8"))
        response = {"ok": True, "result": process(request)}
    except AdapterError as error:
        response = {"ok": False, "error": {"code": error.code, "message": str(error)}}
    except Exception as error:
        traceback.print_exc(file=sys.stderr)
        response = {"ok": False, "error": {"code": "LOCAL_INFERENCE_FAILED", "message": f"本地推理失败：{type(error).__name__}"}}
    temporary = response_path.with_suffix(".tmp")
    temporary.write_text(json.dumps(response, ensure_ascii=False), "utf-8")
    os.replace(temporary, response_path)
    # A written protocol error is a successful worker exchange. The Host reads
    # the structured code instead of reducing it to a process exit code.
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
