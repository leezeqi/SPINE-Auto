from __future__ import annotations

import json
import math

from PIL import Image

from adapters import (
    CONFIDENCE_START,
    CONFIDENCE_WIDTH,
    RECOVERY_FLOOR,
    RESIDUAL_STRENGTH,
    _linear_foreground_reconstruction,
)


def srgb_to_linear(value: int) -> float:
    normalized = value / 255.0
    return normalized / 12.92 if normalized <= 0.04045 else ((normalized + 0.055) / 1.055) ** 2.4


def linear_to_srgb_byte(value: float) -> int:
    normalized = max(0.0, min(1.0, value))
    srgb = normalized * 12.92 if normalized <= 0.0031308 else (1.055 * normalized ** (1.0 / 2.4)) - 0.055
    return max(0, min(255, round(srgb * 255.0)))


def reference_pixel(source: tuple[int, int, int, int], model_alpha: int, key_rgb: tuple[int, int, int]) -> tuple[int, int, int, int]:
    source_alpha = source[3]
    output_alpha = round(model_alpha * source_alpha / 255.0)
    if output_alpha <= 0 or model_alpha <= 0:
        return 0, 0, 0, 0
    if model_alpha >= 254:
        return source[0], source[1], source[2], output_alpha
    alpha = model_alpha / 255.0
    safe_alpha = max(alpha, RECOVERY_FLOOR)
    observed = tuple(srgb_to_linear(value) for value in source[:3])
    key_linear = tuple(srgb_to_linear(value) for value in key_rgb)
    recovered = tuple(max(0.0, min(1.0, (observed[index] - (1.0 - alpha) * key_linear[index]) / safe_alpha)) for index in range(3))
    confidence = max(0.0, min(1.0, (alpha - CONFIDENCE_START) / CONFIDENCE_WIDTH))
    spill_channel = max(range(3), key=lambda index: key_rgb[index])
    sorted_key = sorted(key_rgb, reverse=True)
    dominant = sorted_key[0] - sorted_key[1] >= 24
    if dominant:
        source_spill = source[spill_channel] - max(value for index, value in enumerate(source[:3]) if index != spill_channel)
        confidence *= max(0.0, min(1.0, (source_spill + 8.0) / 24.0))
    cleaned = [linear_to_srgb_byte(observed[index] * (1.0 - confidence) + recovered[index] * confidence) for index in range(3)]
    if dominant:
        spill = max(0, cleaned[spill_channel] - max(value for index, value in enumerate(cleaned) if index != spill_channel))
        reduction = round(spill * ((1.0 - alpha) ** 0.60) * RESIDUAL_STRENGTH)
        cleaned[spill_channel] = max(0, cleaned[spill_channel] - reduction)
    return cleaned[0], cleaned[1], cleaned[2], output_alpha


def main() -> None:
    cases = [
        ((20, 230, 30, 255), 64, (0, 255, 0)),
        ((100, 110, 90, 128), 128, (0, 255, 0)),
        ((240, 240, 240, 255), 128, (255, 255, 255)),
        ((10, 20, 30, 180), 254, (0, 255, 0)),
        ((200, 250, 190, 0), 180, (0, 255, 0)),
    ]
    actual: list[tuple[int, int, int, int]] = []
    expected: list[tuple[int, int, int, int]] = []
    for source_pixel, alpha, key in cases:
        source = Image.new("RGBA", (1, 1), source_pixel)
        matte = Image.new("L", (1, 1), alpha)
        actual.append(_linear_foreground_reconstruction(source, matte, key).getpixel((0, 0)))
        expected.append(reference_pixel(source_pixel, alpha, key))
    max_rgb_delta = max(abs(actual[index][channel] - expected[index][channel]) for index in range(len(cases)) for channel in range(3))
    alpha_exact = all(actual[index][3] == expected[index][3] for index in range(len(cases)))
    if max_rgb_delta > 1 or not alpha_exact:
        raise AssertionError({"actual": actual, "expected": expected, "maxRgbDelta": max_rgb_delta, "alphaExact": alpha_exact})
    print(json.dumps({"schemaVersion": "alpha-aware-contract-smoke-1", "passed": True, "maxRgbDelta": max_rgb_delta, "alphaComposedOnce": alpha_exact, "actual": actual, "expected": expected}))


if __name__ == "__main__":
    main()
