import { applyCutoutStages, processCutout } from '../cutout-processing'
import type { CutoutRecipe, CutoutStage, Raster, RGB } from '../cutout-processing/types'
import { replayManual, type ManualCommand } from './manualRecipe'
type Request = { id: number; source: Raster; algorithmSource?: Raster; base?: Raster; secondary?: Raster; algorithm: CutoutRecipe | null; stages: CutoutStage[]; backgroundColors?: RGB[]; keepMask?: Uint8Array; removeMask?: Uint8Array; roiMask?: Uint8Array; commands: ManualCommand[] }
const scope = self as unknown as { onmessage: ((event: MessageEvent<Request>) => void) | null; postMessage: (value: unknown, transfer?: Transferable[]) => void }
scope.onmessage = event => {
  const input = event.data
  try {
    const masks = { keepMask: input.keepMask, removeMask: input.removeMask, roiMask: input.roiMask }
    const processed = input.algorithm
      ? processCutout({ source: input.algorithmSource ?? input.source, secondary: input.secondary, recipe: input.algorithm, ...masks })
      : applyCutoutStages({ source: input.base ?? input.algorithmSource ?? input.source, stages: input.stages, backgroundColors: input.backgroundColors, ...masks })
    for (let p = 0; p < input.source.width * input.source.height; p++) {
      if (input.keepMask?.[p]) processed.rgba.set(input.source.rgba.subarray(p * 4, p * 4 + 4), p * 4)
    }
    const rgba = replayManual(processed.rgba, input.source.rgba, input.source.width, input.source.height, input.commands)
    scope.postMessage({ id: input.id, rgba }, [rgba.buffer])
  } catch (error) { scope.postMessage({ id: input.id, error: error instanceof Error ? error.message : '精修计算失败' }) }
}
