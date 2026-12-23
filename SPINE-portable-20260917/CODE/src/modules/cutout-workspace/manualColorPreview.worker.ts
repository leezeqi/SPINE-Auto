import { clearColor, type ColorClearOptions } from './manualColorClear'

type PreviewRequest = {
  id: number
  rgba: Uint8ClampedArray
  width: number
  height: number
  options: ColorClearOptions
  selection?: Uint8Array | null
}

type PreviewResponse =
  | { id: number; rgba: Uint8ClampedArray; changedPixels: number }
  | { id: number; error: string }

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<PreviewRequest>) => void) | null
  postMessage: (value: PreviewResponse, transfer?: Transferable[]) => void
}

scope.onmessage = (event): void => {
  const input = event.data
  try {
    // clearColor always copies this baseline, so parameter previews cannot
    // compound alpha loss by accidentally editing the request buffer in place.
    const rgba = clearColor(input.rgba, input.width, input.height, input.options, input.selection)
    let changedPixels = 0
    for (let offset = 3; offset < rgba.length; offset += 4) {
      if (rgba[offset] !== input.rgba[offset]) changedPixels += 1
    }
    scope.postMessage({ id: input.id, rgba, changedPixels }, [rgba.buffer])
  } catch (error) {
    scope.postMessage({ id: input?.id, error: error instanceof Error ? error.message : 'Color clear preview failed' })
  }
}
