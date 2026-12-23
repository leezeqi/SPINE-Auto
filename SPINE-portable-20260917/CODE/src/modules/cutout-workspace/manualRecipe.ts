import { applyStroke, colorRegion, colorToAlpha, combineSelection, moveSelection, polygonSelection, strokeCoverage, type Point, type SelectionOperation, type Stroke } from './manualPixels'
import { clearColor, type ColorClearOptions } from './manualColorClear'
export type SelectionShape = { points: Point[]; operation: SelectionOperation }
export type ManualCommand =
  | { kind: 'stroke'; stroke: Stroke; selection: SelectionShape[] }
  | { kind: 'color-alpha'; color: number[]; selection: SelectionShape[] }
  | { kind: 'color-erase'; point: Point; tolerance: number; connected: boolean; selection: SelectionShape[] }
  | { kind: 'clear-color'; options: ColorClearOptions; selection: SelectionShape[] }
  | { kind: 'move'; dx: number; dy: number; selection: SelectionShape[] }
export function selectionMask(width: number, height: number, shapes: SelectionShape[]): Uint8Array | null {
  let mask: Uint8Array | null = null
  for (const shape of shapes) mask = combineSelection(mask, polygonSelection(width, height, shape.points), shape.operation)
  return mask
}
export function applyManualCommand(rgba: Uint8ClampedArray, original: Uint8ClampedArray, width: number, height: number, command: ManualCommand): Uint8ClampedArray {
  const mask = selectionMask(width, height, command.selection)
  if (command.kind === 'stroke') return applyStroke(rgba, original, strokeCoverage(width, height, command.stroke), command.stroke, mask)
  if (command.kind === 'color-alpha') return colorToAlpha(rgba, command.color, mask)
  if (command.kind === 'clear-color') return clearColor(rgba, width, height, command.options, mask)
  if (command.kind === 'move') { if (!mask) throw new Error('请先创建选区'); return moveSelection(rgba, width, height, mask, command.dx, command.dy).rgba }
  const region = colorRegion(rgba, width, height, command.point, command.tolerance, command.connected, mask), result = rgba.slice()
  for (let p = 0; p < region.length; p++) result[p * 4 + 3] = Math.round(result[p * 4 + 3] * (1 - region[p] / 255))
  return result
}
export function replayManual(rgba: Uint8ClampedArray, original: Uint8ClampedArray, width: number, height: number, commands: ManualCommand[]): Uint8ClampedArray {
  return commands.reduce((result, command) => applyManualCommand(result, original, width, height, command), rgba)
}
