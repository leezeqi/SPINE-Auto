/** Minimum feasible alpha for a known solid background, with straight RGB reconstruction.
 * Shared by manual Color-to-Alpha and the explicitly selected boundary-only stage. */
export function colorToAlpha(rgba: Uint8ClampedArray, color: readonly number[], selection?: Uint8Array | null): Uint8ClampedArray {
  const result = rgba.slice()
  for (let i = 0; i < result.length; i += 4) {
    if (!rgba[i + 3] || (selection && !selection[i / 4])) continue
    let factor = 0
    for (let c = 0; c < 3; c++) {
      const bg = color[c], v = rgba[i + c]
      factor = Math.max(factor, v < bg ? (bg - v) / Math.max(1, bg) : (v - bg) / Math.max(1, 255 - bg))
    }
    const blend = selection ? selection[i / 4] / 255 : 1, outA = 1 - blend + blend * factor
    for (let c = 0; c < 3; c++) result[i + c] = outA ? Math.round((rgba[i + c] * (1 - blend) + (rgba[i + c] - color[c] * (1 - factor)) * blend) / outA) : 0
    result[i + 3] = Math.round(rgba[i + 3] * outA)
  }
  return result
}
