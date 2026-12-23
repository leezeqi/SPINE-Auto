from __future__ import annotations

import importlib
import math
import os
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image, ImageFilter


ROOT = Path(__file__).resolve().parent
MODELS = ROOT / "models"
LANCZOS = Image.Resampling.LANCZOS

RECOVERY_FLOOR = 0.055
CONFIDENCE_START = 0.035
CONFIDENCE_WIDTH = 0.16
RESIDUAL_STRENGTH = 0.78


class AdapterError(RuntimeError):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


def _resolve_ort_device(requested: str) -> tuple[list[str], str]:
    import onnxruntime as ort

    available = set(ort.get_available_providers())
    has_cuda = "CUDAExecutionProvider" in available
    if requested == "cuda" and not has_cuda:
        raise AdapterError("DEVICE_UNAVAILABLE", "请求了 CUDA，但当前 ONNX Runtime 没有 CUDAExecutionProvider。")
    providers = ["CUDAExecutionProvider", "CPUExecutionProvider"] if requested in {"auto", "cuda"} and has_cuda else ["CPUExecutionProvider"]
    return providers, "cuda" if providers[0] == "CUDAExecutionProvider" else "cpu"


def _resolve_torch_device(requested: str) -> str:
    import torch

    has_cuda = bool(torch.cuda.is_available())
    if requested == "cuda" and not has_cuda:
        raise AdapterError("DEVICE_UNAVAILABLE", "请求了 CUDA，但当前 PyTorch 无法使用 CUDA。")
    return "cuda" if requested in {"auto", "cuda"} and has_cuda else "cpu"


def _multiply_source_alpha(alpha: Image.Image, source: Image.Image) -> Image.Image:
    model_alpha = np.asarray(alpha.convert("L"), dtype=np.float32) / 255.0
    authored_alpha = np.asarray(source.convert("RGBA").getchannel("A"), dtype=np.float32) / 255.0
    combined = np.clip(model_alpha * authored_alpha, 0.0, 1.0)
    return Image.fromarray((combined * 255.0 + 0.5).astype(np.uint8), "L")


def _clear_transparent_rgb(image: Image.Image) -> Image.Image:
    rgba = np.array(image.convert("RGBA"), dtype=np.uint8, copy=True)
    rgba[rgba[..., 3] == 0, :3] = 0
    return Image.fromarray(rgba, "RGBA")


def _u2net_mask(source: Image.Image, requested_device: str) -> tuple[Image.Image, str]:
    import onnxruntime as ort

    providers, actual_device = _resolve_ort_device(requested_device)
    model_path = MODELS / "u2net" / "u2net.onnx"
    if not model_path.is_file():
        raise AdapterError("MODEL_NOT_INSTALLED", "U²-Net 权重未安装。")
    session = ort.InferenceSession(str(model_path), providers=providers)
    active = session.get_providers()
    if actual_device == "cuda" and "CUDAExecutionProvider" not in active:
        raise AdapterError("DEVICE_FALLBACK_REJECTED", "ONNX Runtime 未能在 CUDA 上创建会话；已拒绝静默转 CPU。")
    rgb = source.convert("RGB").resize((320, 320), LANCZOS)
    array = np.asarray(rgb, dtype=np.float32) / 255.0
    array = (array - np.array([0.485, 0.456, 0.406], dtype=np.float32)) / np.array([0.229, 0.224, 0.225], dtype=np.float32)
    tensor = np.transpose(array, (2, 0, 1))[None].astype(np.float32)
    input_name = session.get_inputs()[0].name
    prediction = np.asarray(session.run(None, {input_name: tensor})[0])[:, 0, :, :]
    minimum = float(np.min(prediction))
    maximum = float(np.max(prediction))
    if not math.isfinite(minimum) or not math.isfinite(maximum) or maximum - minimum <= 1e-8:
        raise AdapterError("MODEL_CONSTANT_OUTPUT", "U²-Net 返回恒定或非有限输出。")
    normalized = np.squeeze((prediction - minimum) / (maximum - minimum))
    mask = Image.fromarray((np.clip(normalized, 0.0, 1.0) * 255.0 + 0.5).astype(np.uint8), "L")
    return mask.resize(source.size, LANCZOS), actual_device


def _bilinear_rgb(source: Image.Image, size: int) -> np.ndarray:
    rgb = np.asarray(source.convert("RGB"), dtype=np.float32)
    height, width = rgb.shape[:2]
    sx = np.clip((np.arange(size, dtype=np.float32) + 0.5) * width / size - 0.5, 0, width - 1)
    sy = np.clip((np.arange(size, dtype=np.float32) + 0.5) * height / size - 0.5, 0, height - 1)
    x0, y0 = np.floor(sx).astype(np.int32), np.floor(sy).astype(np.int32)
    x1, y1 = np.minimum(width - 1, x0 + 1), np.minimum(height - 1, y0 + 1)
    fx, fy = (sx - x0)[None, :, None], (sy - y0)[:, None, None]
    top = rgb[y0[:, None], x0[None, :]] * (1.0 - fx) + rgb[y0[:, None], x1[None, :]] * fx
    bottom = rgb[y1[:, None], x0[None, :]] * (1.0 - fx) + rgb[y1[:, None], x1[None, :]] * fx
    return top * (1.0 - fy) + bottom * fy


def _bilinear_probability(values: np.ndarray, output_width: int, output_height: int) -> np.ndarray:
    height, width = values.shape
    sx = np.clip((np.arange(output_width, dtype=np.float32) + 0.5) * width / output_width - 0.5, 0, width - 1)
    sy = np.clip((np.arange(output_height, dtype=np.float32) + 0.5) * height / output_height - 0.5, 0, height - 1)
    x0, y0 = np.floor(sx).astype(np.int32), np.floor(sy).astype(np.int32)
    x1, y1 = np.minimum(width - 1, x0 + 1), np.minimum(height - 1, y0 + 1)
    fx, fy = (sx - x0)[None, :], (sy - y0)[:, None]
    top = values[y0[:, None], x0[None, :]] * (1.0 - fx) + values[y0[:, None], x1[None, :]] * fx
    bottom = values[y1[:, None], x0[None, :]] * (1.0 - fx) + values[y1[:, None], x1[None, :]] * fx
    return top * (1.0 - fy) + bottom * fy


def run_isnet_general(source: Image.Image, parameters: dict[str, Any]) -> tuple[Image.Image, dict[str, Any]]:
    import onnxruntime as ort

    providers, device = _resolve_ort_device(parameters["device"])
    model_path = MODELS / "isnet-general" / "isnet-general-quant8.onnx"
    if not model_path.is_file():
        raise AdapterError("MODEL_NOT_INSTALLED", "ISNet General quant8 权重未安装。")
    session = ort.InferenceSession(str(model_path), providers=providers)
    if device == "cuda" and "CUDAExecutionProvider" not in session.get_providers():
        raise AdapterError("DEVICE_FALLBACK_REJECTED", "ISNet 会话未能使用 CUDA；已拒绝静默转 CPU。")
    resized = _bilinear_rgb(source, 1024)
    tensor = np.transpose((resized - 128.0) / 256.0, (2, 0, 1))[None].astype(np.float32)
    inputs, outputs = session.get_inputs(), session.get_outputs()
    if len(inputs) != 1 or len(outputs) != 1:
        raise AdapterError("MODEL_IO_INVALID", "ISNet 输入输出契约不匹配。")
    prediction = np.asarray(session.run([outputs[0].name], {inputs[0].name: tensor})[0])
    if prediction.shape != (1, 1, 1024, 1024) or not np.all(np.isfinite(prediction)):
        raise AdapterError("MODEL_OUTPUT_INVALID", "ISNet 返回尺寸或数值无效。")
    probability = np.clip(_bilinear_probability(prediction[0, 0], source.width, source.height), 0.0, 1.0)
    alpha = Image.fromarray((probability * 255.0 + 0.5).astype(np.uint8), "L")
    output = source.convert("RGBA")
    output.putalpha(_multiply_source_alpha(alpha, source))
    return _clear_transparent_rgb(output), {"actualDevice": device, "stages": ["isnet-general-1024-network-retention", "bilinear-original-size", "source-alpha-composition", "straight-rgba"]}


def run_rembg_subject(model_id: str, source: Image.Image, parameters: dict[str, Any]) -> tuple[Image.Image, dict[str, Any]]:
    """Port the fixed rembg DisSession/U2netpSession contract without runtime imports."""
    import onnxruntime as ort

    providers, device = _resolve_ort_device(parameters["device"])
    model_path = MODELS / model_id / f"{model_id}.onnx"
    if not model_path.is_file():
        raise AdapterError("MODEL_NOT_INSTALLED", f"{model_id} 权重未安装。")
    session = ort.InferenceSession(str(model_path), providers=providers)
    if device == "cuda" and "CUDAExecutionProvider" not in session.get_providers():
        raise AdapterError("DEVICE_FALLBACK_REJECTED", "ONNX 会话没有使用所请求 CUDA；已拒绝静默转 CPU。")
    size = 1024 if model_id == "isnet-anime" else 320
    std = (1.0, 1.0, 1.0) if model_id == "isnet-anime" else (0.229, 0.224, 0.225)
    pixels = np.asarray(source.convert("RGB").resize((size, size), LANCZOS))
    normalized = pixels / max(float(np.max(pixels)), 1e-6)
    normalized = (normalized - np.asarray((0.485, 0.456, 0.406))) / np.asarray(std)
    tensor = np.expand_dims(normalized.transpose((2, 0, 1)), 0).astype(np.float32)
    prediction = np.asarray(session.run(None, {session.get_inputs()[0].name: tensor})[0])[:, 0, :, :]
    minimum, maximum = float(np.min(prediction)), float(np.max(prediction))
    if not np.all(np.isfinite(prediction)) or maximum - minimum <= 1e-8:
        raise AdapterError("MODEL_CONSTANT_OUTPUT", f"{model_id} 返回恒定或非有限输出。")
    mask = Image.fromarray((np.squeeze((prediction - minimum) / (maximum - minimum)) * 255).astype(np.uint8), "L").resize(source.size, LANCZOS)
    stages = [f"{model_id}-{size}-network-mask", "rembg-minmax-lanczos-original-size"]
    if model_id == "u2netp" and parameters["alphaMatting"]:
        output = _alpha_matting(source, mask, parameters["foregroundThreshold"], parameters["backgroundThreshold"], parameters["trimapErodeRadius"])
        stages += ["closed-form-alpha-matting", "foreground-rgb-reconstruction", "source-alpha-composition"]
    else:
        output = source.convert("RGBA")
        output.putalpha(_multiply_source_alpha(mask, source))
        output = _clear_transparent_rgb(output)
        stages += ["source-alpha-composition", "straight-rgba"]
    return output, {"actualDevice": device, "stages": stages}


def _alpha_matting(source: Image.Image, mask: Image.Image, foreground_threshold: int, background_threshold: int, erode_radius: int) -> Image.Image:
    from pymatting import estimate_alpha_cf, estimate_foreground_ml
    from pymatting.util.util import stack_images
    from scipy.ndimage import binary_erosion

    rgb = np.asarray(source.convert("RGB"), dtype=np.float64) / 255.0
    mask_array = np.asarray(mask.convert("L"), dtype=np.uint8)
    foreground = mask_array > foreground_threshold
    background = mask_array < background_threshold
    structure = np.ones((erode_radius, erode_radius), dtype=np.uint8) if erode_radius > 0 else None
    foreground = binary_erosion(foreground, structure=structure)
    background = binary_erosion(background, structure=structure, border_value=1)
    trimap = np.full(mask_array.shape, 0.5, dtype=np.float64)
    trimap[foreground] = 1.0
    trimap[background] = 0.0
    try:
        alpha = np.clip(estimate_alpha_cf(rgb, trimap), 0.0, 1.0)
        recovered = estimate_foreground_ml(rgb, alpha)
    except Exception as error:
        raise AdapterError("ALPHA_MATTING_FAILED", f"Alpha matting 失败：{type(error).__name__}") from error
    combined_alpha = np.asarray(_multiply_source_alpha(Image.fromarray((alpha * 255.0 + 0.5).astype(np.uint8), "L"), source), dtype=np.float64) / 255.0
    rgba = np.clip(stack_images(recovered, combined_alpha) * 255.0, 0.0, 255.0).astype(np.uint8)
    return _clear_transparent_rgb(Image.fromarray(rgba, "RGBA"))


def run_u2net(source: Image.Image, parameters: dict[str, Any]) -> tuple[Image.Image, dict[str, Any]]:
    mask, device = _u2net_mask(source, parameters["device"])
    if parameters["alphaMatting"]:
        output = _alpha_matting(source, mask, parameters["foregroundThreshold"], parameters["backgroundThreshold"], parameters["trimapErodeRadius"])
        stages = ["u2net-network-mask", "closed-form-alpha-matting", "foreground-rgb-reconstruction", "source-alpha-composition"]
    else:
        alpha = _multiply_source_alpha(mask, source)
        output = source.convert("RGBA")
        output.putalpha(alpha)
        output = _clear_transparent_rgb(output)
        stages = ["u2net-network-mask", "source-alpha-composition", "straight-rgba"]
    return output, {"actualDevice": device, "stages": stages}


def _birefnet_mask(source: Image.Image, parameters: dict[str, Any]) -> tuple[Image.Image, str, int]:
    import torch
    from torchvision import transforms
    from transformers import AutoModelForImageSegmentation

    model_dir = MODELS / "birefnet-hr"
    if not (model_dir / "model.safetensors").is_file():
        raise AdapterError("MODEL_NOT_INSTALLED", "BiRefNet HR-matting 权重未安装。")
    device = _resolve_torch_device(parameters["device"])
    raw_size = parameters["inferenceSize"]
    if raw_size == "auto":
        longest = max(source.size)
        size = min(2560, max(256, int(round(longest / 32)) * 32))
    else:
        size = int(raw_size)
    model = AutoModelForImageSegmentation.from_pretrained(str(model_dir), trust_remote_code=True, local_files_only=True)
    model.to(device)
    model.eval()
    transform = transforms.Compose([transforms.ToTensor(), transforms.Normalize([0.485, 0.456, 0.406], [0.229, 0.224, 0.225])])
    tensor = transform(source.convert("RGB").resize((size, size), LANCZOS)).unsqueeze(0).to(device)
    with torch.no_grad():
        prediction = model(tensor)[-1].sigmoid().to("cpu")
    array = prediction[0].squeeze().numpy()
    if not np.all(np.isfinite(array)) or float(np.max(array) - np.min(array)) <= 1e-8:
        raise AdapterError("MODEL_CONSTANT_OUTPUT", "BiRefNet 返回恒定或非有限输出；未使用色键算法替代。")
    mask = Image.fromarray((np.clip(array, 0.0, 1.0) * 255.0 + 0.5).astype(np.uint8), "L").resize(source.size, LANCZOS)
    return mask, device, size


def _srgb_to_linear(values: np.ndarray) -> np.ndarray:
    values = np.clip(values, 0.0, 1.0)
    return np.where(values <= 0.04045, values / 12.92, np.power((values + 0.055) / 1.055, 2.4))


def _linear_to_srgb(values: np.ndarray) -> np.ndarray:
    values = np.clip(values, 0.0, 1.0)
    return np.where(values <= 0.0031308, values * 12.92, 1.055 * np.power(values, 1.0 / 2.4) - 0.055)


def _linear_foreground_reconstruction(source: Image.Image, alpha: Image.Image, background_rgb: list[int] | tuple[int, int, int]) -> Image.Image:
    rgba_source = np.asarray(source.convert("RGBA"), dtype=np.uint8)
    observed = _srgb_to_linear(rgba_source[..., :3].astype(np.float32) / 255.0)
    model_alpha = np.asarray(alpha.convert("L"), dtype=np.float32) / 255.0
    authored_alpha = rgba_source[..., 3].astype(np.float32) / 255.0
    output_alpha = np.clip(model_alpha * authored_alpha, 0.0, 1.0)
    background = _srgb_to_linear(np.asarray(background_rgb, dtype=np.float32) / 255.0)
    key_channels = np.asarray(background_rgb, dtype=np.float32)
    spill_channel = int(np.argmax(key_channels))
    sorted_key_channels = np.sort(key_channels)[::-1]
    has_dominant_screen_channel = bool(sorted_key_channels[0] - sorted_key_channels[1] >= 24.0)
    safe_alpha = np.maximum(model_alpha[..., None], RECOVERY_FLOOR)
    recovered = np.clip((observed - ((1.0 - model_alpha[..., None]) * background)) / safe_alpha, 0.0, 1.0)
    confidence = np.clip((model_alpha - CONFIDENCE_START) / CONFIDENCE_WIDTH, 0.0, 1.0)[..., None]
    if has_dominant_screen_channel:
        source_rgb = rgba_source[..., :3].astype(np.float32)
        other_source = np.max(np.delete(source_rgb, spill_channel, axis=-1), axis=-1)
        source_spill = source_rgb[..., spill_channel] - other_source
        confidence *= np.clip((source_spill + 8.0) / 24.0, 0.0, 1.0)[..., None]
    mixed = observed * (1.0 - confidence) + recovered * confidence
    cleaned_srgb = _linear_to_srgb(mixed)
    if has_dominant_screen_channel:
        cleaned_bytes = cleaned_srgb * 255.0
        other_cleaned = np.max(np.delete(cleaned_bytes, spill_channel, axis=-1), axis=-1)
        spill = np.maximum(0.0, cleaned_bytes[..., spill_channel] - other_cleaned)
        reduction = np.rint(spill * np.power(1.0 - model_alpha, 0.60) * RESIDUAL_STRENGTH)
        cleaned_bytes[..., spill_channel] = np.maximum(0.0, cleaned_bytes[..., spill_channel] - reduction)
        cleaned_srgb = cleaned_bytes / 255.0
    cleaned_srgb[model_alpha >= (254.0 / 255.0)] = rgba_source[..., :3][model_alpha >= (254.0 / 255.0)] / 255.0
    result = np.zeros((*model_alpha.shape, 4), dtype=np.uint8)
    result[..., :3] = (np.clip(cleaned_srgb, 0.0, 1.0) * 255.0 + 0.5).astype(np.uint8)
    result[..., 3] = (output_alpha * 255.0 + 0.5).astype(np.uint8)
    result[result[..., 3] == 0, :3] = 0
    return Image.fromarray(result, "RGBA")


def run_birefnet(source: Image.Image, parameters: dict[str, Any]) -> tuple[Image.Image, dict[str, Any]]:
    mask, device, size = _birefnet_mask(source, parameters)
    shrink = parameters["shrinkRadius"]
    if shrink > 0:
        mask = mask.filter(ImageFilter.MinFilter((shrink * 2) + 1))
    output = _linear_foreground_reconstruction(source, mask, parameters["backgroundRgb"])
    return output, {"actualDevice": device, "inferenceSize": size, "stages": ["birefnet-network-alpha", "optional-alpha-min-shrink", "linear-foreground-rgb-reconstruction", "source-alpha-composition"]}


def _chroma_mask(source: Image.Image, key_rgb: list[int], threshold: int, softness: int) -> Image.Image:
    rgb = np.asarray(source.convert("RGB"), dtype=np.float32)
    key = np.asarray(key_rgb, dtype=np.float32)
    distance = np.sqrt(np.sum(np.square(rgb - key), axis=-1))
    soft = max(1, softness)
    alpha = np.clip((distance - threshold) / soft, 0.0, 1.0)
    return Image.fromarray((alpha * 255.0 + 0.5).astype(np.uint8), "L")


def _corridor_engine(parameters: dict[str, Any]):
    import torch

    source_root = MODELS / "corridor-key" / "source"
    module_root = source_root / "CorridorKeyModule"
    if not (module_root / "inference_engine.py").is_file():
        raise AdapterError("MODEL_NOT_INSTALLED", "EZ-CorridorKey 固定源码未安装。")
    if str(source_root) not in sys.path:
        sys.path.insert(0, str(source_root))
    os.environ.setdefault("OPENCV_IO_ENABLE_OPENEXR", "1")
    os.environ.setdefault("CORRIDORKEY_SKIP_COMPILE", "1")
    backend = importlib.import_module("CorridorKeyModule.backend")
    checkpoint = "CorridorKey_v1.0.pth" if parameters["screen"] == "green" else "CorridorKeyBlue_1.0.pth"
    checkpoint_path = module_root / "checkpoints" / checkpoint
    if not checkpoint_path.is_file():
        raise AdapterError("MODEL_NOT_INSTALLED", f"EZ-CorridorKey {parameters['screen']} 权重未安装。")
    backend.CHECKPOINT_DIR = str(checkpoint_path.parent)
    device = _resolve_torch_device(parameters["device"])
    engine = backend.create_engine(backend="torch", device=device, img_size=2048, screen_color=parameters["screen"])
    return engine, device


def _corridor_to_rgba(processed: np.ndarray) -> Image.Image:
    alpha = np.clip(processed[..., 3:4], 0.0, 1.0)
    premultiplied = np.clip(processed[..., :3], 0.0, None)
    straight_linear = np.zeros_like(premultiplied)
    np.divide(premultiplied, np.maximum(alpha, 1e-6), out=straight_linear, where=alpha > 1e-6)
    rgba = np.concatenate([_linear_to_srgb(straight_linear), alpha], axis=-1)
    return Image.fromarray((np.clip(rgba, 0.0, 1.0) * 255.0 + 0.5).astype(np.uint8), "RGBA")


def _restore_corridor_interior(source: Image.Image, refined: Image.Image) -> Image.Image:
    alpha = refined.getchannel("A")
    interior = alpha.point(lambda value: 255 if value >= 250 else 0)
    scale = max(refined.size) / 1920.0
    interior = interior.filter(ImageFilter.MinFilter((max(1, round(4 * scale)) * 2) + 1))
    interior = interior.filter(ImageFilter.GaussianBlur(radius=max(1, round(2 * scale))))
    preserved_rgb = Image.composite(source.convert("RGB"), refined.convert("RGB"), interior)
    preserved = preserved_rgb.convert("RGBA")
    preserved.putalpha(_multiply_source_alpha(alpha, source))
    return _clear_transparent_rgb(preserved)


def run_corridor_key(source: Image.Image, parameters: dict[str, Any]) -> tuple[Image.Image, dict[str, Any]]:
    if parameters["coarseMask"] == "birefnet":
        coarse, coarse_device, size = _birefnet_mask(source, {"device": parameters["device"], "inferenceSize": parameters["inferenceSize"]})
        coarse_stage = f"birefnet-network-alpha-{size}"
    else:
        coarse = _chroma_mask(source, parameters["backgroundRgb"], parameters["coarseThreshold"], parameters["coarseSoftness"])
        coarse_device = None
        coarse_stage = "chroma-coarse-alpha"
    engine, device = _corridor_engine(parameters)
    result = engine.process_frame(
        np.array(source.convert("RGB"), dtype=np.uint8, copy=True),
        np.array(coarse.convert("L"), dtype=np.uint8, copy=True),
        refiner_scale=parameters["refinerScale"],
        input_is_linear=parameters["colorSpace"] == "linear",
        fg_is_straight=True,
        despill_strength=parameters["despillStrength"],
        auto_despeckle=parameters["despeckleEnabled"],
        despeckle_size=parameters["despeckleSize"],
        screen_color=parameters["screen"],
        garbage_matte_px=parameters["garbageMattePixels"] if parameters["garbageMatteEnabled"] else 0,
    )
    if "processed" not in result:
        raise AdapterError("MODEL_OUTPUT_INVALID", "EZ-CorridorKey 未返回 processed RGBA。")
    processed = np.asarray(result["processed"])
    if processed.shape != (source.height, source.width, 4) or not np.all(np.isfinite(processed)):
        raise AdapterError("MODEL_OUTPUT_INVALID", "EZ-CorridorKey 返回非有限值或非原尺寸 RGBA；未使用其他算法替代。")
    refined = _corridor_to_rgba(processed)
    output = _restore_corridor_interior(source, refined)
    stages = [coarse_stage, "corridor-key-alpha-and-color-refinement", "premultiplied-linear-to-straight-srgb", "opaque-interior-source-rgb-restore", "source-alpha-composition"]
    if coarse_device:
        stages.insert(1, f"coarse-device-{coarse_device}")
    return output, {"actualDevice": device, "stages": stages}


def run_esr_smoothing(source: Image.Image, _parameters: dict[str, Any]) -> tuple[Image.Image, dict[str, Any]]:
    root = MODELS / "realesrgan" / "runtime"
    executable = root / "realesrgan-ncnn-vulkan.exe"
    model_dir = root / "models"
    if not executable.is_file() or not (model_dir / "realesrgan-x4plus-anime.bin").is_file():
        raise AdapterError("MODEL_NOT_INSTALLED", "Real-ESRGAN Vulkan 运行时未安装。")
    with tempfile.TemporaryDirectory(prefix="spine-esr-", dir=str(ROOT / "temp")) as temp_text:
        temp = Path(temp_text)
        input_path = temp / "input.png"
        upscaled_path = temp / "upscaled.png"
        source.convert("RGB").save(input_path, "PNG")
        completed = subprocess.run(
            [str(executable), "-i", str(input_path), "-o", str(upscaled_path), "-n", "realesrgan-x4plus-anime", "-s", "4", "-f", "png", "-m", str(model_dir)],
            cwd=str(root), capture_output=True, timeout=180, check=False, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        if completed.returncode != 0 or not upscaled_path.is_file():
            raise AdapterError("MODEL_EXECUTION_FAILED", f"Real-ESRGAN 执行失败，退出码 {completed.returncode}。")
        smoothed = Image.open(upscaled_path).convert("RGB").resize(source.size, LANCZOS).convert("RGBA")
        smoothed.putalpha(source.convert("RGBA").getchannel("A"))
        return _clear_transparent_rgb(smoothed), {"actualDevice": "vulkan", "stages": ["realesrgan-x4plus-anime-4x", "lanczos-original-size", "source-alpha-restore"]}


def run_model(model_id: str, source: Image.Image, parameters: dict[str, Any]) -> tuple[Image.Image, dict[str, Any]]:
    started = time.perf_counter()
    if model_id == "svl-corridor-key" and (parameters["device"] == "cpu" or _resolve_torch_device(parameters["device"]) != "cuda"):
        raise AdapterError("CORRIDOR_CUDA_REQUIRED", "绿蓝幕精细抠图的 CPU 路线未通过限时验证。请在计算设备中选择自动检测或 CUDA 后继续；未自动更换已保存的 CPU 配方。")
    if model_id == "isnet-general":
        output, execution = run_isnet_general(source, parameters)
    elif model_id in {"isnet-anime", "u2netp"}:
        output, execution = run_rembg_subject(model_id, source, parameters)
    elif model_id == "frameronin-u2net":
        output, execution = run_u2net(source, parameters)
    elif model_id == "svl-birefnet-hr":
        output, execution = run_birefnet(source, parameters)
    elif model_id == "svl-corridor-key":
        output, execution = run_corridor_key(source, parameters)
    elif model_id == "svl-esr-smoothing":
        output, execution = run_esr_smoothing(source, parameters)
    else:
        raise AdapterError("MODEL_NOT_ALLOWED", "模型 ID 不在白名单中。")
    if output.mode != "RGBA" or output.size != source.size:
        raise AdapterError("MODEL_OUTPUT_INVALID", "适配器必须返回原尺寸 RGBA。")
    execution["durationMs"] = round((time.perf_counter() - started) * 1000)
    return output, execution
